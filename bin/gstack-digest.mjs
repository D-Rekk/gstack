#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

function printHelp() {
  console.log(`Usage: gstack-digest [transcript.jsonl] [--json] [-h|--help]

Compute zero-LLM telemetry counts over a T3 Code / Antigravity transcript.jsonl
file (steps, compactions, tool errors, delegate calls, token counts, and friction flags).

If no path is passed, discovers the newest transcript.jsonl under:
  $HOME/.t3/userdata/providers/antigravity/*/antigravity-acp/brain/*/
  $HOME/.gemini/antigravity/brain/*/
  $HOME/.gemini/antigravity-cli/brain/*/`)
}

export function discoverLatestTranscript(homeDir = homedir()) {
  const roots = [
    join(homeDir, '.t3/userdata/providers/antigravity'),
    join(homeDir, '.gemini/antigravity/brain'),
    join(homeDir, '.gemini/antigravity-cli/brain'),
  ]
  const candidates = []

  for (const root of roots) {
    if (!existsSync(root)) continue
    if (root.endsWith('/antigravity')) {
      for (const entry of safeReadDir(root)) {
        const brainDir = join(root, entry, 'antigravity-acp/brain')
        collectBrainTranscripts(brainDir, candidates)
      }
    } else {
      collectBrainTranscripts(root, candidates)
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return candidates[0]?.path ?? null
}

function safeReadDir(dir) {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

function collectBrainTranscripts(brainDir, out) {
  for (const conv of safeReadDir(brainDir)) {
    const file = join(brainDir, conv, '.system_generated/logs/transcript.jsonl')
    try {
      const st = statSync(file)
      if (st.isFile()) out.push({ path: file, mtimeMs: st.mtimeMs })
    } catch {}
  }
}

function unwrapToolCallName(tc) {
  const rawName = String(tc?.name || '')
  if (rawName === 'mcp_t3-code_tool_call') {
    let args = tc?.args
    if (typeof args === 'string') {
      try { args = JSON.parse(args) } catch {}
    }
    if (args && typeof args === 'object' && args.name) {
      return String(args.name).replace(/^"|"$/g, '')
    }
  }
  return rawName.replace(/^mcp_t3-code_/, '')
}

function detectToolError(content) {
  if (!content) return null
  const exitMatch = content.match(/Command exited with code ([1-9]\d*)/)
  if (exitMatch) return `Command exited with code ${exitMatch[1]}`
  const toolErr = content.match(/Encountered error in tool execution:\s*([^\n]+)/)
  if (toolErr) return toolErr[1].trim()
  const genericErr = content.match(/(?:^|\n)(Error:\s*[^\n]+)/)
  if (genericErr) return genericErr[1].trim()
  return null
}

export function digestTranscript(filePath) {
  const absPath = resolve(filePath)
  const raw = readFileSync(absPath, 'utf8')
  const toolCounts = new Map()
  const errorSteps = []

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
    let obj
    try {
      obj = JSON.parse(trimmed)
    } catch {
      malformedLines += 1
      continue
    }

    steps += 1
    const type = obj.type
    if (type === 'CHECKPOINT') {
      compactions += 1
    }
    if (type === 'PLANNER_RESPONSE') {
      plannerTurns += 1
      const inTok = (Number(obj.input_tokens) || 0) + (Number(obj.cache_read_tokens) || 0)
      if (inTok > maxContextTokens) maxContextTokens = inTok
      totalOutputTokens += Number(obj.output_tokens) || 0

      if (Array.isArray(obj.tool_calls)) {
        for (const tc of obj.tool_calls) {
          toolCalls += 1
          const name = unwrapToolCallName(tc)
          toolCounts.set(name, (toolCounts.get(name) || 0) + 1)
          if (name === 'delegate_task') delegateCalls += 1
          if (name === 't3_thread_send') threadSendCalls += 1
        }
      }
    }
    if (type === 'GENERIC') {
      const errSnippet = detectToolError(obj.content)
      if (errSnippet) {
        toolErrors += 1
        if (errorSteps.length < 10) {
          errorSteps.push({ step: obj.step_index ?? steps, snippet: errSnippet.slice(0, 180) })
        }
      }
    }
  }

  const topTools = [...toolCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([name, count]) => ({ name, count }))

  const frictionReasons = []
  if (compactions >= 1) frictionReasons.push(`compactions=${compactions}`)
  if (toolErrors >= 3) frictionReasons.push(`toolErrors=${toolErrors}`)
  if (delegateCalls >= 4) frictionReasons.push(`delegateCalls=${delegateCalls}`)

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

function isMainModule(metaUrl) {
  if (!process.argv[1]) return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(metaUrl))
  } catch {
    return false
  }
}

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2)
  if (argv.includes('-h') || argv.includes('--help')) {
    printHelp()
    process.exit(0)
  }
  const positional = argv.filter((a) => !a.startsWith('-'))
  const target = positional[0] ? resolve(positional[0]) : discoverLatestTranscript()
  if (!target) {
    console.error('No transcript.jsonl found. Pass a file path explicitly.')
    process.exit(1)
  }
  try {
    console.log(JSON.stringify(digestTranscript(target), null, 2))
  } catch (err) {
    console.error(err.message)
    process.exit(1)
  }
}
