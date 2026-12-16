import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildHtml, extractHtmlParts, parseArgs } from '../bin/gstack-annotate.ts'
import {
  detectToolError,
  digestTranscript,
  discoverLatestTranscript,
  listTranscripts,
} from '../bin/gstack-digest.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const EXPECTED_SKILLS = [
  'gstack-github',
  'gstack-improve',
  'gstack-plan',
  'gstack-review',
  'gstack-setup',
  'gstack-ui',
  'gstack-ux',
]

// 1x1 transparent PNG fixture
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
)

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === '.git' || name === 'node_modules') continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      walkFiles(full, out)
    } else {
      out.push(full)
    }
  }
  return out
}

test('plugin manifest and repository hygiene contain zero hardcoded home paths', () => {
  const plugin = JSON.parse(readFileSync(join(ROOT, 'plugin.json'), 'utf8')) as {
    name: string
    description: string
    version: string
  }
  assert.equal(plugin.name, 'gstack')
  assert.ok(plugin.description.length > 10)
  assert.match(plugin.version, /^\d+\.\d+\.\d+$/)

  const homePathRegex = /\/(?:Users|home)\/[A-Za-z0-9._-]+/
  for (const file of walkFiles(ROOT)) {
    const content = readFileSync(file, 'utf8')
    assert.equal(homePathRegex.test(content), false, `Found hardcoded user home path in ${file}`)
  }
})

test('rules/AGENTS.md stays compact and skills contain zero hardcoded model/provider IDs', () => {
  const agents = readFileSync(join(ROOT, 'rules/AGENTS.md'), 'utf8')
  const lineCount = agents.trim().split('\n').length
  assert.ok(lineCount <= 100, `Expected AGENTS.md <= 100 lines, got ${lineCount}`)

  const skillDirs = readdirSync(join(ROOT, 'skills')).sort()
  assert.deepEqual(skillDirs, EXPECTED_SKILLS)

  const modelLeakRe = /(?:gpt-6|gemini-|claude-|codex_cliproxy|antigravity\/|\bAstra\b|\bNeon\b|\bSol\b|\bOpus\b)/i
  assert.equal(modelLeakRe.test(agents), false, 'Hardcoded model/provider leak found in rules/AGENTS.md')

  for (const skill of skillDirs) {
    const text = readFileSync(join(ROOT, 'skills', skill, 'SKILL.md'), 'utf8')
    const fmMatch = /^---\n([\s\S]*?)\n---/.exec(text)
    assert.ok(fmMatch, `Missing frontmatter in ${skill}/SKILL.md`)
    assert.match(fmMatch[1], new RegExp(`^name:\\s*${skill}$`, 'm'))
    assert.match(fmMatch[1], /^description:\s*".+"$/m)
    assert.equal(modelLeakRe.test(text), false, `Hardcoded model/provider leak found in skills/${skill}/SKILL.md`)
  }
})

test('templates/models.json defines valid role schema with zero legacy models.md', () => {
  interface RoleEntry {
    providerInstanceId: string
    model: string
    options: Record<string, unknown>
  }
  const modelsPath = join(ROOT, 'templates/models.json')
  const config = JSON.parse(readFileSync(modelsPath, 'utf8')) as {
    version: number
    roles: Record<string, RoleEntry | RoleEntry[]>
  }
  assert.equal(config.version, 1)
  assert.ok(config.roles && typeof config.roles === 'object')

  const assertEntry = (entry: RoleEntry, roleName: string): void => {
    assert.ok(entry && typeof entry === 'object', `Invalid entry for ${roleName}`)
    assert.equal(typeof entry.providerInstanceId, 'string', `Missing providerInstanceId for ${roleName}`)
    assert.ok(entry.providerInstanceId.length > 0, `Empty providerInstanceId for ${roleName}`)
    assert.equal(typeof entry.model, 'string', `Missing model for ${roleName}`)
    assert.ok(entry.model.length > 0, `Empty model for ${roleName}`)
    assert.ok(entry.options && typeof entry.options === 'object' && !Array.isArray(entry.options), `Expected options object for ${roleName}`)
    if (entry.providerInstanceId === 'antigravity') {
      assert.equal('reasoningEffort' in entry.options, false, `Unexpected reasoningEffort option on antigravity role ${roleName}; use thought_level`)
    }
  }

  for (const singleRole of ['lead', 'investigator', 'uiArchitect', 'builder', 'visualCritic', 'auditor']) {
    assertEntry(config.roles[singleRole] as RoleEntry, singleRole)
  }
  const reviewer = config.roles.reviewer
  assert.ok(Array.isArray(reviewer) && reviewer.length >= 1, 'Expected non-empty reviewer fallback array')
  reviewer.forEach((entry, i) => assertEntry(entry, `reviewer[${i}]`))

  let hasLegacyMd = true
  try {
    statSync(join(ROOT, 'templates/models.md'))
  } catch {
    hasLegacyMd = false
  }
  assert.equal(hasLegacyMd, false, 'Legacy templates/models.md should be removed')
})

test('gstack-annotate CLI help is generic and extractHtmlParts preserves hyphenated body classes/vars', () => {
  const help = execFileSync(process.execPath, [join(ROOT, 'bin/gstack-annotate.ts'), '--help'], {
    encoding: 'utf8',
  })
  assert.equal(/\b(Astra|YourTube)\b/i.test(help), false, 'Found stale codename in --help output')

  const parts = extractHtmlParts(
    '<style>html,body{margin:0}body{min-height:100vh}.card-body{--body-bg:#111;color:red}</style><div class="card-body">Hi</div>',
  )
  assert.match(parts.scopedCss, /:host\{margin:0\}/)
  assert.match(parts.scopedCss, /:host\{min-height:475px\}/)
  assert.match(parts.scopedCss, /\.card-body\{--body-bg:#111;color:red\}/)
  assert.equal(parts.scopedCss.includes(':host-bg'), false)
  assert.equal(parts.scopedCss.includes('.card-:host'), false)
})

test('gstack-annotate --demo emits valid zero-vh T3C HTML with tokens and pan/zoom', () => {
  const html = buildHtml(parseArgs(['--demo']))
  assert.match(html, /<!doctype html>/i)
  assert.match(html, /var\(--border,var\(--_line\)\)/)
  assert.match(html, /class="zoom-hud"/)
  assert.match(html, /<select aria-label="Frame" id="frame">/)
  assert.equal(/\b\d+(?:\.\d+)?[sld]?v(?:h|b|max)\b/i.test(html), false)
  assert.equal((html.match(/<\/script>/gi) || []).length, 1)
})

test('gstack-annotate handles 1-frame PNG without select, 2-frame paired dark|light, and --inline', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gstack-ann-'))
  try {
    const darkPng = join(dir, 'watch-dark.png')
    const lightPng = join(dir, 'watch-light.png')
    const htmlFrame = join(dir, 'panel.html')
    writeFileSync(darkPng, TINY_PNG)
    writeFileSync(lightPng, TINY_PNG)
    writeFileSync(htmlFrame, '<style>body{min-height:100vh}</style><div data-label="Row">Hello</div>')

    const single = buildHtml(parseArgs(['--frame', `Single=${darkPng}`]))
    assert.match(single, /<span class="frame-label">Single<\/span>/)
    assert.equal(/<select\b/.test(single), false)
    assert.match(single, /id="appearance"[^>]*hidden/)
    assert.equal(single.includes(darkPng), true)

    const multi = buildHtml(
      parseArgs(['--inline', '--frame', `Popup=${darkPng}|${lightPng}`, '--frame', `Card=${htmlFrame}`]),
    )
    assert.match(multi, /<select aria-label="Frame" id="frame">/)
    assert.match(multi, /data:image\/png;base64,/)
    assert.equal(/\b100vh\b/i.test(multi), false)
    assert.match(multi, /<button id="appearance"[^>]*title="Switch to light theme">/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('gstack-annotate --compare supports demo, images, pairs, html, custom labels, and validation', () => {
  const demoCmp = buildHtml(parseArgs(['--demo', '--compare']))
  assert.match(demoCmp, /<button id="split" aria-pressed="true"/)
  assert.match(demoCmp, /id="wipe" role="slider"/)
  assert.match(demoCmp, /id="pins-before"/)
  assert.match(demoCmp, /id="pins-after"/)
  assert.match(demoCmp, /Before · main/)
  assert.match(demoCmp, /After · HEAD/)
  assert.equal(/\b\d+(?:\.\d+)?[sld]?v(?:h|b|max)\b/i.test(demoCmp), false)
  assert.equal((demoCmp.match(/<\/script>/gi) || []).length, 1)

  const dir = mkdtempSync(join(tmpdir(), 'gstack-cmp-'))
  try {
    const beforePng = join(dir, 'before.png')
    const afterPng = join(dir, 'after.png')
    const beforeDark = join(dir, 'before-dark.png')
    const beforeLight = join(dir, 'before-light.png')
    const afterDark = join(dir, 'after-dark.png')
    const afterLight = join(dir, 'after-light.png')
    const beforeHtml = join(dir, 'before.html')
    const afterHtml = join(dir, 'after.html')
    for (const p of [beforePng, afterPng, beforeDark, beforeLight, afterDark, afterLight]) {
      writeFileSync(p, TINY_PNG)
    }
    writeFileSync(beforeHtml, '<style>body{min-height:100vh}</style><div data-label="Old">Old</div>')
    writeFileSync(afterHtml, '<style>[data-theme="dark"]{color:#fff}</style><div data-label="New">New</div>')

    const imgCmp = buildHtml(
      parseArgs(['--compare', `Popup=${beforePng}`, afterPng, '--before-label', 'main', '--after-label', 'PR #9']),
    )
    assert.match(imgCmp, /<span class="frame-label">Popup<\/span>/)
    assert.equal(/<select\b/.test(imgCmp), false)
    assert.match(imgCmp, /id="appearance"[^>]*hidden/)
    assert.match(imgCmp, /<button id="split" aria-pressed="true"/)
    assert.match(imgCmp, /"beforeLabel":"main","afterLabel":"PR #9"/)

    const pairCmp = buildHtml(
      parseArgs(['--inline', '--compare', `Diff=${beforeDark}|${beforeLight}`, `${afterDark}|${afterLight}`]),
    )
    assert.match(pairCmp, /<button id="appearance"[^>]*title="Switch to light theme">/)
    assert.match(pairCmp, /data-side="before"/)
    assert.match(pairCmp, /data-side="after"/)
    assert.match(pairCmp, /data:image\/png;base64,/)

    const htmlCmp = buildHtml(parseArgs(['--compare', `View=${beforeHtml}`, afterHtml]))
    assert.equal(/\b\d+(?:\.\d+)?[sld]?v(?:h|b|max)\b/i.test(htmlCmp), false)
    assert.match(htmlCmp, /class="frame-html-tpl" data-frame-id="0" data-side="after"/)
    assert.match(htmlCmp, /class="frame-html-tpl" data-frame-id="0" data-side="before"/)

    assert.throws(() => parseArgs(['--compare']), /--compare requires <before> <after>/)
    assert.throws(() => parseArgs(['--compare', beforePng]), /Missing second path for --compare/)
    assert.throws(() => parseArgs(['--compare', beforePng, afterHtml]), /Incompatible --compare inputs/)
    assert.throws(() => parseArgs(['--compare', beforePng, `${afterDark}|${afterLight}`]), /Incompatible --compare inputs/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('gstack-digest detects structured ERROR / exit_code and avoids clean-delegate false positives', () => {
  assert.equal(
    detectToolError({ type: 'GENERIC', status: 'ERROR', error: 'The page uses a viewport height unit (100vh).' }),
    'The page uses a viewport height unit (100vh).',
  )
  assert.equal(
    detectToolError({ type: 'GENERIC', exit_code: 2, content: 'fail' }),
    'Command exited with code 2',
  )

  const dir = mkdtempSync(join(tmpdir(), 'gstack-dig-'))
  try {
    // 5 clean delegate calls with zero compactions/errors/retries must NOT trigger friction
    const cleanPath = join(dir, 'clean.jsonl')
    const cleanLines = [
      JSON.stringify({ type: 'USER_INPUT', step_index: 1, content: 'go' }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        step_index: 2,
        input_tokens: 500,
        cache_read_tokens: 1000,
        output_tokens: 100,
        tool_calls: Array.from({ length: 5 }, () => ({ name: 'mcp_t3-code_delegate_task', args: '{}' })),
      }),
    ]
    writeFileSync(cleanPath, cleanLines.join('\n') + '\n')
    const cleanDigest = digestTranscript(cleanPath)
    assert.equal(cleanDigest.delegateCalls, 5)
    assert.equal(cleanDigest.frictionTriggered, false)

    // Structured ERROR + COMPACTION + retry loops trigger accurately
    const frictionPath = join(dir, 'friction.jsonl')
    const frictionLines = [
      JSON.stringify({ type: 'GENERIC', step_index: 1, status: 'ERROR', error: 'Already exists\ndetail' }),
      JSON.stringify({ type: 'GENERIC', step_index: 2, exit_code: 2, content: 'boom' }),
      JSON.stringify({ type: 'GENERIC', step_index: 3, content: 'Encountered error in step execution: bad input' }),
      JSON.stringify({ type: 'CHECKPOINT', step_index: 4, content: 'compacted' }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        step_index: 5,
        input_tokens: 200,
        cache_read_tokens: 2000,
        output_tokens: 80,
        tool_calls: Array.from({ length: 4 }, () => ({ name: 'mcp_t3-code_tool_call', args: { name: '"t3_thread_send"' } })),
      }),
    ]
    writeFileSync(frictionPath, frictionLines.join('\n') + '\n')
    const digest = digestTranscript(frictionPath)
    assert.equal(digest.toolErrors, 3)
    assert.equal(digest.compactions, 1)
    assert.equal(digest.threadSendCalls, 4)
    assert.equal(digest.frictionTriggered, true)
    assert.deepEqual(digest.frictionReasons, ['compactions=1', 'toolErrors=3', 'threadRetries=4'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('gstack-digest discovers latest completed session while skipping active, with --include-active and --exclude', () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'gstack-discover-'))
  try {
    const base = join(fakeHome, '.t3/userdata/providers/antigravity/profile1/antigravity-acp/brain')
    const activeDir = join(base, 'conv-active/.system_generated/logs')
    const completedDir = join(base, 'conv-completed/.system_generated/logs')
    mkdirSync(activeDir, { recursive: true })
    mkdirSync(completedDir, { recursive: true })

    const activePath = join(activeDir, 'transcript.jsonl')
    const completedPath = join(completedDir, 'transcript.jsonl')
    writeFileSync(
      activePath,
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        step_index: 1,
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'gstack-digest --json' } }],
      }) + '\n',
    )
    writeFileSync(
      completedPath,
      JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 1, content: 'Done with gstack-digest.' }) + '\n',
    )

    const nowMs = Date.now()
    const oldDate = new Date(nowMs - 120_000)
    const freshDate = new Date(nowMs - 2_000)
    utimesSync(completedPath, oldDate, oldDate)
    utimesSync(activePath, freshDate, freshDate)

    const listed = listTranscripts(fakeHome, { nowMs })
    assert.equal(listed.length, 2)
    assert.equal(listed[0]?.id, 'conv-active')
    assert.equal(listed[0]?.active, true)
    assert.equal(listed[1]?.id, 'conv-completed')
    assert.equal(listed[1]?.active, false)

    assert.equal(discoverLatestTranscript(fakeHome, { nowMs }), completedPath)
    assert.equal(discoverLatestTranscript(fakeHome, { includeActive: true, nowMs }), activePath)
    assert.equal(discoverLatestTranscript(fakeHome, { exclude: ['conv-completed'], nowMs }), activePath)
    assert.equal(discoverLatestTranscript(fakeHome, { exclude: ['conv-active', 'conv-completed'], nowMs }), null)
  } finally {
    rmSync(fakeHome, { recursive: true, force: true })
  }
})
