#!/usr/bin/env node
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface ToolCount {
  name: string
  count: number
}

export interface ErrorStep {
  step: number
  snippet: string
}

export interface TranscriptCandidate {
  id: string
  path: string
  mtimeMs: number
  active: boolean
}

export interface DiscoverOptions {
  includeActive?: boolean
  exclude?: readonly string[]
  activeWindowMs?: number
  nowMs?: number
}

export interface TranscriptDigest {
  path: string
  steps: number
  plannerTurns: number
  compactions: number
  toolCalls: number
  toolErrors: number
  delegateCalls: number
  threadSendCalls: number
  maxContextTokens: number
  totalOutputTokens: number
  malformedLines: number
  topTools: ToolCount[]
  errorSteps: ErrorStep[]
  frictionTriggered: boolean
  frictionReasons: string[]
}

interface RawToolCall {
  name?: unknown
  args?: unknown
}

interface RawTranscriptEntry {
  type?: unknown
  status?: unknown
  error?: unknown
  exit_code?: unknown
  content?: unknown
  step_index?: unknown
  input_tokens?: unknown
  cache_read_tokens?: unknown
  output_tokens?: unknown
  tool_calls?: unknown
}

function printHelp(): void {
  console.log(`Usage: gstack-digest [transcript.jsonl] [options]

Compute zero-LLM telemetry counts over a T3 Code / Antigravity transcript.jsonl
file (steps, compactions, tool errors, delegate calls, token counts, and friction flags).

Options:
  --list             List the 10 most recent transcripts as JSON and exit
  --exclude <id>     Exclude transcripts matching conversation ID or path (repeatable)
  --include-active   Include currently active in-progress sessions during discovery
  --json             Emit JSON output (default)
  -h, --help         Show this help message

If no path is passed, discovers the newest completed transcript (skipping active
sessions within 15s of modification unless only active sessions exist) under:
  $HOME/.t3/userdata/providers/antigravity/*/antigravity-acp/brain/*/
  $HOME/.gemini/antigravity/brain/*/
  $HOME/.gemini/antigravity-cli/brain/*/`)
}

function isRunningSelfToolCall(filePath: string): boolean {
  let fd: number | null = null
  try {
    const size = statSync(filePath).size
    if (size === 0) return false
    const bytes = Math.min(size, 4096)
    const buf = Buffer.alloc(bytes)
    fd = openSync(filePath, 'r')
    readSync(fd, buf, 0, bytes, size - bytes)
    const tail = buf.toString('utf8').trimEnd()
    const lastNl = tail.lastIndexOf('\n')
    const lastLine = lastNl >= 0 ? tail.slice(lastNl + 1).trim() : tail.trim()
    if (!lastLine.startsWith('{')) return false
    const parsed = JSON.parse(lastLine) as RawTranscriptEntry
    return (
      parsed.type === 'PLANNER_RESPONSE' &&
      Array.isArray(parsed.tool_calls) &&
      JSON.stringify(parsed.tool_calls).includes('gstack-digest')
    )
  } catch {
    return false
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {}
    }
  }
}

export function listTranscripts(homeDir: string = homedir(), opts: DiscoverOptions = {}): TranscriptCandidate[] {
  const roots = [
    join(homeDir, '.t3/userdata/providers/antigravity'),
    join(homeDir, '.gemini/antigravity/brain'),
    join(homeDir, '.gemini/antigravity-cli/brain'),
  ]
  const raw: Array<{ id: string; path: string; mtimeMs: number }> = []

  for (const root of roots) {
    if (!existsSync(root)) continue
    if (root.endsWith('/antigravity')) {
      for (const entry of safeReadDir(root)) {
        const brainDir = join(root, entry, 'antigravity-acp/brain')
        collectBrainTranscripts(brainDir, raw)
      }
    } else {
      collectBrainTranscripts(root, raw)
    }
  }

  raw.sort((a, b) => b.mtimeMs - a.mtimeMs)
  const excludeList = (opts.exclude ?? []).filter(Boolean)
  const nowMs = opts.nowMs ?? Date.now()
  const activeWindowMs = opts.activeWindowMs ?? 15_000

  const out: TranscriptCandidate[] = []
  for (const item of raw) {
    if (excludeList.some((ex) => item.id === ex || item.path.includes(ex))) {
      continue
    }
    const active = nowMs - item.mtimeMs <= activeWindowMs || isRunningSelfToolCall(item.path)
    out.push({ id: item.id, path: item.path, mtimeMs: item.mtimeMs, active })
  }
  return out
}

export function discoverLatestTranscript(homeDir: string = homedir(), opts: DiscoverOptions = {}): string | null {
  const candidates = listTranscripts(homeDir, opts)
  if (candidates.length === 0) return null
  if (opts.includeActive) return candidates[0].path
  const completed = candidates.find((c) => !c.active)
  return completed ? completed.path : candidates[0].path
}

function safeReadDir(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

function collectBrainTranscripts(
  brainDir: string,
  out: Array<{ id: string; path: string; mtimeMs: number }>,
): void {
  for (const conv of safeReadDir(brainDir)) {
    const file = join(brainDir, conv, '.system_generated/logs/transcript.jsonl')
    try {
      const st = statSync(file)
      if (st.isFile()) out.push({ id: conv, path: file, mtimeMs: st.mtimeMs })
    } catch {}
  }
}

function unwrapToolCallName(tc: RawToolCall): string {
  const rawName = String(tc?.name || '')
  if (rawName === 'mcp_t3-code_tool_call') {
    let args = tc?.args
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args) as unknown
      } catch {}
    }
    if (args && typeof args === 'object' && 'name' in args && (args as { name?: unknown }).name) {
      return String((args as { name: unknown }).name).replace(/^"|"$/g, '')
    }
  }
  return rawName.replace(/^mcp_t3-code_/, '')
}

function firstLine(text: string): string {
  return text.split(/\r?\n/, 1)[0]?.trim() || text.trim()
}

export function detectToolError(obj: RawTranscriptEntry): string | null {
  if (obj.type === 'USER_INPUT' || obj.type === 'PLANNER_RESPONSE') return null

  const content = typeof obj.content === 'string' ? obj.content : ''
  if (typeof obj.error === 'string' && obj.error.trim().length > 0) {
    return firstLine(obj.error)
  }
  if (typeof obj.exit_code === 'number' && obj.exit_code !== 0) {
    return `Command exited with code ${obj.exit_code}`
  }

  if (content) {
    const exitMatch = content.match(/Command exited with code ([1-9]\d*)/)
    if (exitMatch) return `Command exited with code ${exitMatch[1]}`
    const toolErr = content.match(/Encountered error in (?:step|tool) execution:\s*([^\n]+)/)
    if (toolErr) return toolErr[1].trim()
    const genericErr = content.match(/(?:^|\n)(Error:\s*[^\n]+)/)
    if (genericErr) return genericErr[1].trim()
  }

  if (obj.status === 'ERROR') {
    return content ? firstLine(content) : 'Step error'
  }
  return null
}

export function digestTranscript(filePath: string): TranscriptDigest {
  const absPath = resolve(filePath)
  const raw = readFileSync(absPath, 'utf8')
  const toolCounts = new Map<string, number>()
  const errorSteps: ErrorStep[] = []

  let steps = 0
  let plannerTurns = 0
  let compactions = 0
  let toolCalls = 0
  let toolErrors = 0
  let delegateCalls = 0
  let threadSendCalls = 0
  let maxContextTokens = 0
  let totalOutputTokens = 0
  let malformedLines = 0

  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let obj: RawTranscriptEntry
    try {
      obj = JSON.parse(trimmed) as RawTranscriptEntry
    } catch {
      malformedLines += 1
      continue
    }

    steps += 1
    const type = obj.type
    if (type === 'CHECKPOINT') {
      compactions += 1
    } else if (type === 'PLANNER_RESPONSE') {
      plannerTurns += 1
      const inTok = (Number(obj.input_tokens) || 0) + (Number(obj.cache_read_tokens) || 0)
      if (inTok > maxContextTokens) maxContextTokens = inTok
      totalOutputTokens += Number(obj.output_tokens) || 0

      if (Array.isArray(obj.tool_calls)) {
        for (const rawTc of obj.tool_calls) {
          toolCalls += 1
          const name = unwrapToolCallName((rawTc ?? {}) as RawToolCall)
          toolCounts.set(name, (toolCounts.get(name) || 0) + 1)
          if (name === 'delegate_task') delegateCalls += 1
          if (name === 't3_thread_send') threadSendCalls += 1
        }
      }
    }

    const errSnippet = detectToolError(obj)
    if (errSnippet) {
      toolErrors += 1
      if (errorSteps.length < 10) {
        const stepNum = typeof obj.step_index === 'number' ? obj.step_index : steps
        errorSteps.push({ step: stepNum, snippet: errSnippet.slice(0, 180) })
      }
    }
  }

  const topTools = [...toolCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([name, count]) => ({ name, count }))

  const frictionReasons: string[] = []
  if (compactions >= 1) frictionReasons.push(`compactions=${compactions}`)
  if (toolErrors >= 3) frictionReasons.push(`toolErrors=${toolErrors}`)
  if (threadSendCalls >= 4) frictionReasons.push(`threadRetries=${threadSendCalls}`)

  return {
    path: absPath,
    steps,
    plannerTurns,
    compactions,
    toolCalls,
    toolErrors,
    delegateCalls,
    threadSendCalls,
    maxContextTokens,
    totalOutputTokens,
    malformedLines,
    topTools,
    errorSteps,
    frictionTriggered: frictionReasons.length > 0,
    frictionReasons,
  }
}

function isMainModule(metaUrl: string): boolean {
  if (!process.argv[1]) return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(metaUrl))
  } catch {
    return false
  }
}

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2)
  let listOnly = false
  let includeActive = false
  const exclude: string[] = []
  let targetArg: string | null = null

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      printHelp()
      process.exit(0)
    } else if (arg === '--json') {
      continue
    } else if (arg === '--list') {
      listOnly = true
    } else if (arg === '--include-active') {
      includeActive = true
    } else if (arg === '--exclude') {
      const next = argv[i + 1]
      if (!next || next.startsWith('-')) {
        console.error('Missing value for --exclude')
        process.exit(1)
      }
      exclude.push(next)
      i += 1
    } else if (arg.startsWith('-')) {
      console.error(`Unknown option: ${arg}`)
      process.exit(1)
    } else {
      targetArg = arg
    }
  }

  if (listOnly) {
    const items = listTranscripts(homedir(), { includeActive: true, exclude })
      .slice(0, 10)
      .map((c) => ({
        id: c.id,
        mtime: new Date(c.mtimeMs).toISOString(),
        active: c.active,
        path: c.path,
      }))
    console.log(JSON.stringify(items, null, 2))
    process.exit(0)
  }

  const target = targetArg ? resolve(targetArg) : discoverLatestTranscript(homedir(), { includeActive, exclude })
  if (!target) {
    console.error('No transcript.jsonl found. Pass a file path explicitly.')
    process.exit(1)
  }
  try {
    console.log(JSON.stringify(digestTranscript(target), null, 2))
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
}
