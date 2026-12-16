import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { digestTranscript } from '../bin/gstack-digest.mjs'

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

// 1×1 transparent PNG fixture
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
)

function walkFiles(dir, out = []) {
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
  const plugin = JSON.parse(readFileSync(join(ROOT, 'plugin.json'), 'utf8'))
  assert.equal(plugin.name, 'gstack')
  assert.ok(plugin.description.length > 10)
  assert.match(plugin.version, /^\d+\.\d+\.\d+$/)

  const homePathRegex = /\/(?:Users|home)\/[A-Za-z0-9._-]+/
  for (const file of walkFiles(ROOT)) {
    const content = readFileSync(file, 'utf8')
    assert.equal(homePathRegex.test(content), false, `Found hardcoded user home path in ${file}`)
  }
})

test('rules/AGENTS.md stays compact and all 7 skills have valid YAML frontmatter', () => {
  const agents = readFileSync(join(ROOT, 'rules/AGENTS.md'), 'utf8')
  const lineCount = agents.trim().split('\n').length
  assert.ok(lineCount <= 100, `Expected AGENTS.md <= 100 lines, got ${lineCount}`)

  const skillDirs = readdirSync(join(ROOT, 'skills')).sort()
  assert.deepEqual(skillDirs, EXPECTED_SKILLS)

  for (const skill of skillDirs) {
    const text = readFileSync(join(ROOT, 'skills', skill, 'SKILL.md'), 'utf8')
    const fmMatch = /^---\n([\s\S]*?)\n---/.exec(text)
    assert.ok(fmMatch, `Missing frontmatter in ${skill}/SKILL.md`)
    assert.match(fmMatch[1], new RegExp(`^name:\\s*${skill}$`, 'm'))
    assert.match(fmMatch[1], /^description:\s*".+"$/m)
  }

  // Zero hardcoded provider/model IDs or codenames anywhere in rules/ or skills/
  const modelLeakRe = /(?:gpt-6|gemini-|claude-|codex_cliproxy|antigravity\/)/i
  assert.equal(modelLeakRe.test(agents), false, 'Hardcoded model/provider ID found in rules/AGENTS.md')
  for (const skill of skillDirs) {
    const text = readFileSync(join(ROOT, 'skills', skill, 'SKILL.md'), 'utf8')
    assert.equal(modelLeakRe.test(text), false, `Hardcoded model/provider ID found in skills/${skill}/SKILL.md`)
  }
})

test('templates/models.json defines valid role schema with zero legacy models.md', () => {
  const modelsPath = join(ROOT, 'templates/models.json')
  const config = JSON.parse(readFileSync(modelsPath, 'utf8'))
  assert.equal(config.version, 1)
  assert.ok(config.roles && typeof config.roles === 'object')

  const assertEntry = (entry, roleName) => {
    assert.ok(entry && typeof entry === 'object', `Invalid entry for ${roleName}`)
    assert.equal(typeof entry.providerInstanceId, 'string', `Missing providerInstanceId for ${roleName}`)
    assert.ok(entry.providerInstanceId.length > 0, `Empty providerInstanceId for ${roleName}`)
    assert.equal(typeof entry.model, 'string', `Missing model for ${roleName}`)
    assert.ok(entry.model.length > 0, `Empty model for ${roleName}`)
    assert.ok(entry.options && typeof entry.options === 'object' && !Array.isArray(entry.options), `Expected options object for ${roleName}`)
  }

  for (const singleRole of ['lead', 'investigator', 'uiArchitect', 'builder', 'visualCritic', 'auditor']) {
    assertEntry(config.roles[singleRole], singleRole)
  }
  assert.ok(Array.isArray(config.roles.reviewer) && config.roles.reviewer.length >= 1, 'Expected non-empty reviewer fallback array')
  config.roles.reviewer.forEach((entry, i) => assertEntry(entry, `reviewer[${i}]`))

  let hasLegacyMd = true
  try {
    statSync(join(ROOT, 'templates/models.md'))
  } catch {
    hasLegacyMd = false
  }
  assert.equal(hasLegacyMd, false, 'Legacy templates/models.md should be removed')
})

test('gstack-annotate --demo emits valid zero-vh T3C HTML with Astra tokens and pan/zoom', () => {
  const html = execFileSync(process.execPath, [join(ROOT, 'bin/gstack-annotate.mjs'), '--demo'], {
    encoding: 'utf8',
  })
  assert.match(html, /<!doctype html>/i)
  assert.match(html, /var\(--border,var\(--_line\)\)/)
  assert.match(html, /class="zoom-hud"/)
  assert.match(html, /<select aria-label="Frame" id="frame">/)
  // Zero viewport height units allowed by T3 Code html_render
  assert.equal(/\b\d+(?:\.\d+)?[sld]?v(?:h|b|max)\b/i.test(html), false)
  // Guard against stray inline </script> injection inside JSON blobs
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

    const single = execFileSync(process.execPath, [join(ROOT, 'bin/gstack-annotate.mjs'), '--frame', `Single=${darkPng}`], {
      encoding: 'utf8',
    })
    assert.match(single, /<span class="frame-label">Single<\/span>/)
    assert.equal(/<select\b/.test(single), false)
    assert.match(single, /id="appearance"[^>]*hidden/)
    assert.equal(single.includes(darkPng), true)

    const multi = execFileSync(
      process.execPath,
      [
        join(ROOT, 'bin/gstack-annotate.mjs'),
        '--inline',
        '--frame',
        `Popup=${darkPng}|${lightPng}`,
        '--frame',
        `Card=${htmlFrame}`,
      ],
      { encoding: 'utf8' },
    )
    assert.match(multi, /<select aria-label="Frame" id="frame">/)
    assert.match(multi, /data:image\/png;base64,/)
    assert.equal(/\b100vh\b/i.test(multi), false)
    assert.match(multi, /<button id="appearance"[^>]*title="Switch to light theme">/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('gstack-digest summarizes synthetic T3C transcript and detects friction accurately', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gstack-dig-'))
  try {
    const logPath = join(dir, 'transcript.jsonl')
    const lines = [
      JSON.stringify({ type: 'USER_INPUT', step_index: 1, content: 'hi' }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        step_index: 2,
        input_tokens: 1000,
        cache_read_tokens: 500,
        output_tokens: 120,
        tool_calls: [{ name: 'mcp_t3-code_delegate_task', args: '{}' }],
      }),
      JSON.stringify({ type: 'GENERIC', step_index: 3, content: 'Command exited with code 1\nboom' }),
      JSON.stringify({ type: 'CHECKPOINT', step_index: 4, content: 'compacted' }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        step_index: 5,
        input_tokens: 200,
        cache_read_tokens: 2000,
        output_tokens: 80,
        tool_calls: [{ name: 'mcp_t3-code_tool_call', args: { name: '"t3_thread_send"' } }],
      }),
    ]
    writeFileSync(logPath, lines.join('\n') + '\n')
    const digest = digestTranscript(logPath)
    assert.equal(digest.steps, 5)
    assert.equal(digest.plannerTurns, 2)
    assert.equal(digest.compactions, 1)
    assert.equal(digest.toolCalls, 2)
    assert.equal(digest.toolErrors, 1)
    assert.equal(digest.delegateCalls, 1)
    assert.equal(digest.threadSendCalls, 1)
    assert.equal(digest.maxContextTokens, 2200)
    assert.equal(digest.totalOutputTokens, 200)
    assert.equal(digest.frictionTriggered, true)
    assert.deepEqual(digest.frictionReasons, ['compactions=1'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
