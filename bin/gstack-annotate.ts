#!/usr/bin/env node
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, extname, resolve } from 'node:path'
import { stdin } from 'node:process'
import { fileURLToPath } from 'node:url'

export type ImageMimeMap = Readonly<Record<string, string>>

export type FrameInput =
  | { kind: 'image'; name: string; path: string }
  | { kind: 'image-pair'; name: string; darkPath: string; lightPath: string }
  | { kind: 'html'; name: string; path: string }
  | { kind: 'image-compare'; name: string; beforePath: string; afterPath: string }
  | {
      kind: 'image-pair-compare'
      name: string
      beforeDarkPath: string
      beforeLightPath: string
      afterDarkPath: string
      afterLightPath: string
    }
  | { kind: 'html-compare'; name: string; beforePath: string; afterPath: string }

export interface AnnotateOptions {
  frames: FrameInput[]
  title: string
  out: string | null
  inline: boolean
  demo: boolean
  compare: boolean
  beforeLabel: string | null
  afterLabel: string | null
  help: boolean
}

export interface FrameMeta {
  id: number
  kind:
    | 'demo'
    | 'demo-compare'
    | 'image'
    | 'image-pair'
    | 'html'
    | 'image-compare'
    | 'image-pair-compare'
    | 'html-compare'
  compare: boolean
  name: string
  beforeLabel?: string
  afterLabel?: string
  supportsTheme: boolean
  width: number | null
  height: number | null
}

export interface SeedNote {
  side?: 'before' | 'after'
  selector: string
  label: string
  x: number
  y: number
  text: string
  x2?: number
  y2?: number
}

export interface ExtractedHtmlParts {
  scopedCss: string
  markup: string
  supportsTheme: boolean
}

interface ImageInfo {
  src: string
  width: number | null
  height: number | null
}

interface LoadedStage {
  isDemo: boolean
  frames: FrameMeta[]
  afterImageMedia: string
  beforeImageMedia: string
  templateMedia: string
  seedNotes: Record<number, SeedNote[]>
}

const IMAGE_MIME: ImageMimeMap = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
}

function printHelp(): void {
  console.log(`Usage: gstack-annotate [options] [path...]

Wrap screenshots (PNG/JPG/WebP/SVG), standalone HTML mockups, or Before/After
pairs in a minimal, T3C-token-compatible pan/zoom annotation viewer.

Options:
  --frame <spec>           Add frame: "Name=/abs/path.png", "Name=/abs/dark.png|/abs/light.png",
                           "Name=/abs/mockup.html", or a file path directly (repeatable)
  --compare <b a>          Add Before/After wipe frame (single images, dark|light pairs, or HTML;
                           also pairs with --demo for an interactive compare demo)
  --before-label <text>    Before badge & Markdown label (default: "Before")
  --after-label <text>     After badge & Markdown label (default: "After")
  --title <text>           Document title (default: "gstack Annotator")
  --out <file>             Write HTML output to file instead of stdout
  --inline                 Base64-inline local images as data: URIs (for GitHub PR Artifacts / standalone use)
  --demo                   Render the built-in interactive demo stage
  -h, --help               Show this help message`)
}

function escapeHtml(text: string): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function safeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

function requireValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1]
  if (value === undefined || value === '' || value.startsWith('--')) {
    throw new Error(`Missing value for ${flag}`)
  }
  return value
}

export function parseArgs(argv: readonly string[]): AnnotateOptions {
  const opts: AnnotateOptions = {
    frames: [],
    title: 'gstack Annotator',
    out: null,
    inline: false,
    demo: false,
    compare: false,
    beforeLabel: null,
    afterLabel: null,
    help: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      opts.help = true
    } else if (arg === '--inline') {
      opts.inline = true
    } else if (arg === '--demo') {
      opts.demo = true
    } else if (arg === '--title') {
      opts.title = requireValue(argv, i++, arg)
    } else if (arg === '--out') {
      opts.out = resolve(requireValue(argv, i++, arg))
    } else if (arg === '--before-label') {
      opts.beforeLabel = requireValue(argv, i++, arg)
    } else if (arg === '--after-label') {
      opts.afterLabel = requireValue(argv, i++, arg)
    } else if (arg === '--compare') {
      opts.compare = true
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith('-')) {
        const after = argv[i + 2]
        if (after === undefined || after.startsWith('-')) {
          throw new Error('Missing second path for --compare. Usage: --compare <before> <after>')
        }
        i += 2
        opts.frames.push(parseCompareSpec(next, after, opts.frames.length + 1))
      }
    } else if (arg === '--frame') {
      opts.frames.push(parseFrameSpec(requireValue(argv, i++, arg), opts.frames.length + 1))
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`)
    } else {
      opts.frames.push(parseFrameSpec(arg, opts.frames.length + 1))
    }
  }
  if (opts.compare && !opts.demo && !opts.help && opts.frames.every((f) => !f.kind.endsWith('-compare'))) {
    throw new Error('--compare requires <before> <after> paths (or combine with --demo).')
  }
  return opts
}

function stemName(filePath: string, fallbackIndex: number): string {
  const base = basename(filePath, extname(filePath))
  return base || `Frame ${fallbackIndex}`
}

interface ParsedSide {
  kind: 'image' | 'image-pair' | 'html'
  name: string | null
  primary: string
  secondary: string | null
}

function parseSingleSide(spec: string): ParsedSide {
  const eq = spec.indexOf('=')
  const name = eq > 0 ? spec.slice(0, eq).trim() : null
  const rhs = eq > 0 ? spec.slice(eq + 1).trim() : spec.trim()
  const parts = rhs.split('|').map((p) => p.trim()).filter(Boolean)
  if (parts.length === 0 || parts.length > 2) {
    throw new Error(`Invalid frame spec "${spec}". Expected path or dark|light pair.`)
  }
  const primary = resolve(parts[0])
  const secondary = parts[1] ? resolve(parts[1]) : null
  const ext = extname(primary).toLowerCase()
  if (ext === '.html' || ext === '.htm') {
    if (secondary) throw new Error(`HTML frame "${spec}" does not accept a second "|" variant.`)
    return { kind: 'html', name, primary, secondary: null }
  }
  if (!(ext in IMAGE_MIME)) {
    throw new Error(`Unsupported file extension "${ext}" in frame spec "${spec}". Expected image or .html.`)
  }
  if (secondary) {
    const secExt = extname(secondary).toLowerCase()
    if (!(secExt in IMAGE_MIME)) {
      throw new Error(`Unsupported file extension "${secExt}" in frame spec "${spec}".`)
    }
    return { kind: 'image-pair', name, primary, secondary }
  }
  return { kind: 'image', name, primary, secondary: null }
}

function parseFrameSpec(spec: string, index: number): FrameInput {
  const parsed = parseSingleSide(spec)
  const name = parsed.name || stemName(parsed.primary, index)
  if (parsed.kind === 'html') return { kind: 'html', name, path: parsed.primary }
  if (parsed.kind === 'image-pair') {
    return { kind: 'image-pair', name, darkPath: parsed.primary, lightPath: parsed.secondary! }
  }
  return { kind: 'image', name, path: parsed.primary }
}

function parseCompareSpec(beforeSpec: string, afterSpec: string, index: number): FrameInput {
  const before = parseSingleSide(beforeSpec)
  const after = parseSingleSide(afterSpec)
  if (before.kind !== after.kind) {
    throw new Error(`Incompatible --compare inputs: before is ${before.kind}, after is ${after.kind}.`)
  }
  const name = before.name || after.name || stemName(after.primary, index)
  if (after.kind === 'html') {
    return { kind: 'html-compare', name, beforePath: before.primary, afterPath: after.primary }
  }
  if (after.kind === 'image-pair') {
    return {
      kind: 'image-pair-compare',
      name,
      beforeDarkPath: before.primary,
      beforeLightPath: before.secondary!,
      afterDarkPath: after.primary,
      afterLightPath: after.secondary!,
    }
  }
  return { kind: 'image-compare', name, beforePath: before.primary, afterPath: after.primary }
}

function readPngDims(buf: Buffer): { width: number; height: number } | null {
  if (buf.length >= 24 && buf.toString('ascii', 1, 4) === 'PNG') {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
  }
  return null
}

function readImageInfo(filePath: string, inline: boolean): ImageInfo {
  const buf = readFileSync(filePath)
  const ext = extname(filePath).toLowerCase()
  const dims = ext === '.png' ? readPngDims(buf) : null
  const src = inline
    ? `data:${IMAGE_MIME[ext]};base64,${buf.toString('base64')}`
    : filePath
  return { src, width: dims?.width ?? null, height: dims?.height ?? null }
}

export function extractHtmlParts(rawHtml: string): ExtractedHtmlParts {
  let clean = rawHtml.replace(/<!doctype[^>]*>/gi, '')
  const styles: string[] = []
  clean = clean.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_, css: string) => {
    styles.push(css)
    return ''
  })
  clean = clean
    .replace(/<\/?(?:html|head|meta|title)\b[^>]*>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<\/?body\b[^>]*>/gi, '')
    .trim()

  const vhSingleRe = new RegExp(String.raw`\b(\d+(?:\.\d+)?)[sld]?v[hb]\b`, 'gi')
  const vhAnyRe = new RegExp(String.raw`\b(\d+(?:\.\d+)?)[sld]?v(?:h|b|max)\b`, 'gi')
  const normalizeCss = (css: string): string =>
    css
      .replace(/:\s*root\b/g, ':host')
      .replace(/(?<![.#-])\bhtml\s*,\s*(?<![.#-])\bbody\b(?![-])/g, ':host')
      .replace(/(?<![.#-])\bbody\b(?![-])/g, ':host')
      .replace(/\b100[sld]?v[hb]\b/gi, '475px')
      .replace(vhSingleRe, (_, n: string) => `${Math.round(Number(n) * 4.75)}px`)

  const scopedCss = styles.map(normalizeCss).join('\n')
  const supportsTheme = /\[data-theme\s*=\s*["']?(?:dark|light)/i.test(scopedCss + clean)
  const sanitizedMarkup = clean.replace(vhAnyRe, '100%')
  return { scopedCss, markup: sanitizedMarkup, supportsTheme }
}

function maxDim(...vals: Array<number | null>): number | null {
  const nums = vals.filter((v): v is number => typeof v === 'number' && v > 0)
  return nums.length ? Math.max(...nums) : null
}

function loadFrames(opts: AnnotateOptions): LoadedStage {
  const beforeLabel = opts.beforeLabel ?? (opts.demo ? 'Before · main' : 'Before')
  const afterLabel = opts.afterLabel ?? (opts.demo ? 'After · HEAD' : 'After')

  if (opts.demo) {
    if (opts.compare) {
      return {
        isDemo: true,
        frames: [
          {
            id: 0,
            kind: 'demo-compare',
            compare: true,
            name: 'Home',
            beforeLabel,
            afterLabel,
            supportsTheme: true,
            width: 380,
            height: 380,
          },
          { id: 1, kind: 'demo', compare: false, name: 'About', supportsTheme: true, width: 380, height: 380 },
        ],
        afterImageMedia: '',
        beforeImageMedia: '',
        templateMedia: '',
        seedNotes: {
          0: [
            {
              side: 'before',
              selector: '.yt-row',
              label: 'Appearance',
              x: 152,
              y: 162,
              text: 'Restore the subtle row subtitle copy ("Match device") from the previous design.',
            },
            {
              side: 'after',
              selector: '.yt-row',
              label: 'Appearance',
              x: 245,
              y: 162,
              text: 'Tighten vertical padding by 4px so rows match target density.',
            },
          ],
        },
      }
    }
    return {
      isDemo: true,
      frames: [
        { id: 0, kind: 'demo', compare: false, name: 'Home', supportsTheme: true, width: 380, height: 380 },
        { id: 1, kind: 'demo', compare: false, name: 'About', supportsTheme: true, width: 380, height: 380 },
      ],
      afterImageMedia: '',
      beforeImageMedia: '',
      templateMedia: '',
      seedNotes: {
        0: [
          {
            selector: '.yt-row',
            label: 'Theme setting row',
            x: 192,
            y: 162,
            text: 'Tighten vertical padding by 4px so rows match target density.',
          },
        ],
      },
    }
  }

  const frames: FrameMeta[] = []
  const afterImageBlocks: string[] = []
  const beforeImageBlocks: string[] = []
  const templateBlocks: string[] = []

  const emitImage = (
    id: number,
    name: string,
    side: 'after' | 'before' | null,
    variant: 'single' | 'dark' | 'light',
    info: ImageInfo,
  ): string => {
    const suffix = [side, variant === 'single' ? null : variant].filter(Boolean).join(' ')
    const sideAttr = side ? ` data-side="${side}"` : ''
    return `<img class="frame-media" data-frame-id="${id}"${sideAttr} data-variant="${variant}" src="${escapeHtml(info.src)}" alt="${escapeHtml(name)}${suffix ? ` (${escapeHtml(suffix)})` : ''}" draggable="false"${info.width ? ` width="${info.width}" height="${info.height}"` : ''} hidden>`
  }

  const emitHtmlTpl = (id: number, side: 'after' | 'before' | null, parts: ExtractedHtmlParts): string => {
    const cssTag = parts.scopedCss ? `<style>${parts.scopedCss}</style>` : ''
    const sideAttr = side ? ` data-side="${side}"` : ''
    return `<template class="frame-html-tpl" data-frame-id="${id}"${sideAttr}>${cssTag}<div class="gstack-html-root" data-theme="dark">${parts.markup}</div></template>`
  }

  opts.frames.forEach((f, id) => {
    if (f.kind === 'image') {
      const info = readImageInfo(f.path, opts.inline)
      frames.push({
        id,
        kind: 'image',
        compare: false,
        name: f.name,
        supportsTheme: false,
        width: info.width,
        height: info.height,
      })
      afterImageBlocks.push(emitImage(id, f.name, null, 'single', info))
    } else if (f.kind === 'image-pair') {
      const dark = readImageInfo(f.darkPath, opts.inline)
      const light = readImageInfo(f.lightPath, opts.inline)
      frames.push({
        id,
        kind: 'image-pair',
        compare: false,
        name: f.name,
        supportsTheme: true,
        width: maxDim(dark.width, light.width),
        height: maxDim(dark.height, light.height),
      })
      afterImageBlocks.push(
        emitImage(id, f.name, null, 'dark', dark),
        emitImage(id, f.name, null, 'light', light),
      )
    } else if (f.kind === 'html') {
      const parts = extractHtmlParts(readFileSync(f.path, 'utf8'))
      frames.push({
        id,
        kind: 'html',
        compare: false,
        name: f.name,
        supportsTheme: parts.supportsTheme,
        width: null,
        height: null,
      })
      templateBlocks.push(emitHtmlTpl(id, null, parts))
    } else if (f.kind === 'image-compare') {
      const before = readImageInfo(f.beforePath, opts.inline)
      const after = readImageInfo(f.afterPath, opts.inline)
      frames.push({
        id,
        kind: 'image-compare',
        compare: true,
        name: f.name,
        beforeLabel,
        afterLabel,
        supportsTheme: false,
        width: maxDim(before.width, after.width),
        height: maxDim(before.height, after.height),
      })
      afterImageBlocks.push(emitImage(id, f.name, 'after', 'single', after))
      beforeImageBlocks.push(emitImage(id, f.name, 'before', 'single', before))
    } else if (f.kind === 'image-pair-compare') {
      const beforeDark = readImageInfo(f.beforeDarkPath, opts.inline)
      const beforeLight = readImageInfo(f.beforeLightPath, opts.inline)
      const afterDark = readImageInfo(f.afterDarkPath, opts.inline)
      const afterLight = readImageInfo(f.afterLightPath, opts.inline)
      frames.push({
        id,
        kind: 'image-pair-compare',
        compare: true,
        name: f.name,
        beforeLabel,
        afterLabel,
        supportsTheme: true,
        width: maxDim(beforeDark.width, beforeLight.width, afterDark.width, afterLight.width),
        height: maxDim(beforeDark.height, beforeLight.height, afterDark.height, afterLight.height),
      })
      afterImageBlocks.push(
        emitImage(id, f.name, 'after', 'dark', afterDark),
        emitImage(id, f.name, 'after', 'light', afterLight),
      )
      beforeImageBlocks.push(
        emitImage(id, f.name, 'before', 'dark', beforeDark),
        emitImage(id, f.name, 'before', 'light', beforeLight),
      )
    } else {
      const beforeParts = extractHtmlParts(readFileSync(f.beforePath, 'utf8'))
      const afterParts = extractHtmlParts(readFileSync(f.afterPath, 'utf8'))
      frames.push({
        id,
        kind: 'html-compare',
        compare: true,
        name: f.name,
        beforeLabel,
        afterLabel,
        supportsTheme: beforeParts.supportsTheme || afterParts.supportsTheme,
        width: null,
        height: null,
      })
      templateBlocks.push(emitHtmlTpl(id, 'after', afterParts), emitHtmlTpl(id, 'before', beforeParts))
    }
  })

  return {
    isDemo: false,
    frames,
    afterImageMedia: afterImageBlocks.join('\n'),
    beforeImageMedia: beforeImageBlocks.join('\n'),
    templateMedia: templateBlocks.join('\n'),
    seedNotes: {},
  }
}

const DEMO_STAGE_INNER_HTML = `<div class="brand" data-label="Header"><i class="logo"></i><b>App</b><span>Settings</span></div>
<section data-label="GENERAL"><h2>GENERAL</h2><div class="yt-row" data-label="Layout"><svg viewBox="0 0 24 24"><path d="M3 4h18v16H3z M10 9l5 3-5 3z"/></svg>Layout<span></span><svg viewBox="0 0 24 24"><path d="m10 7 5 5-5 5"/></svg></div><div class="yt-row" data-label="Appearance"><svg viewBox="0 0 24 24"><path d="M21 13A9 9 0 1 1 11 3a8 8 0 0 0 10 10Z"/></svg>Appearance<span>Auto</span><svg viewBox="0 0 24 24"><path d="m10 7 5 5-5 5"/></svg></div></section><section data-label="PREFERENCES"><h2>PREFERENCES</h2><div class="yt-row" data-label="Surface theme"><svg viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 0 18c5 0-2-6 4-6s6-12-4-12Z M7 11h.5M11 7h.5M16 9h.5"/></svg>Surface theme<span id="theme">Dark</span><svg viewBox="0 0 24 24"><path d="m10 7 5 5-5 5"/></svg></div><div class="yt-row" data-label="About"><svg viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 .01 0M12 11v5M12 8v.3"/></svg>About<span></span><svg viewBox="0 0 24 24"><path d="m10 7 5 5-5 5"/></svg></div></section>
<footer data-label="Storage">Local storage only · 380×580</footer>`

const DEMO_BEFORE_INNER_HTML = `<div class="brand" data-label="Header"><i class="logo"></i><b>App</b><span>Settings</span></div>
<section data-label="GENERAL"><h2>GENERAL</h2><div class="yt-row" data-label="Layout"><svg viewBox="0 0 24 24"><path d="M3 4h18v16H3z M10 9l5 3-5 3z"/></svg><div>Layout<small>Player and controls</small></div><span></span><svg viewBox="0 0 24 24"><path d="m10 7 5 5-5 5"/></svg></div><div class="yt-row" data-label="Appearance"><svg viewBox="0 0 24 24"><path d="M21 13A9 9 0 1 1 11 3a8 8 0 0 0 10 10Z"/></svg><div>Appearance<small>Match device</small></div><span>Auto</span><svg viewBox="0 0 24 24"><path d="m10 7 5 5-5 5"/></svg></div></section><section data-label="PREFERENCES"><h2>PREFERENCES</h2><div class="yt-row" data-label="Surface theme"><svg viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 0 18c5 0-2-6 4-6s6-12-4-12Z M7 11h.5M11 7h.5M16 9h.5"/></svg><div>Surface theme<small>Interface palette</small></div><span id="oldTheme">Dark</span><svg viewBox="0 0 24 24"><path d="m10 7 5 5-5 5"/></svg></div><div class="yt-row" data-label="About"><svg viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 .01 0M12 11v5M12 8v.3"/></svg><div>About<small>Version and privacy</small></div><span></span><svg viewBox="0 0 24 24"><path d="m10 7 5 5-5 5"/></svg></div></section>
<footer data-label="Storage">Local storage only · 380×580</footer>`

export function buildHtml(opts: AnnotateOptions): string {
  const { isDemo, frames, afterImageMedia, beforeImageMedia, templateMedia, seedNotes } = loadFrames(opts)
  if (frames.length === 0) {
    throw new Error('Pass at least one --frame / path, or run with --demo.')
  }

  const multi = frames.length > 1
  const headerLeft = multi
    ? `<label><select aria-label="Frame" id="frame">${frames
        .map((f) => `<option value="${f.id}">${escapeHtml(f.name)}</option>`)
        .join('')}</select><svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg></label>`
    : `<span class="frame-label">${escapeHtml(frames[0].name)}</span>`

  const initialCompare = Boolean(frames[0]?.compare)
  const initialSupportsTheme = Boolean(frames[0]?.supportsTheme)
  const afterInner = isDemo
    ? DEMO_STAGE_INNER_HTML
    : `<div id="stage-after-media">${afterImageMedia}</div><div id="stage-content" hidden></div>`
  const beforeInner = isDemo
    ? (opts.compare ? DEMO_BEFORE_INNER_HTML : '')
    : `<div id="stage-before-media">${beforeImageMedia}</div><div id="stage-before-content" hidden></div>`

  const stageMarkup = `<article id="stage-surface" class="${initialCompare ? 'compare' : ''}" data-theme="dark" data-label="${isDemo ? 'Settings' : 'Canvas'}"><div id="stage-after" class="stage-layer stage-after">${afterInner}</div><div id="stage-before" class="stage-layer stage-before"${initialCompare ? '' : ' hidden'}>${beforeInner}</div><div id="badge-before" class="badge badge-before"${initialCompare ? '' : ' hidden'}><span class="badge-dot"></span><span class="badge-text"></span><span class="badge-count"></span></div><div id="badge-after" class="badge badge-after"${initialCompare ? '' : ' hidden'}><span class="badge-dot"></span><span class="badge-text"></span><span class="badge-count"></span></div><div id="pins-after" class="pin-layer pin-layer-after"></div><div id="pins-before" class="pin-layer pin-layer-before"${initialCompare ? '' : ' hidden'}></div><div id="wipe" role="slider" tabindex="0" aria-label="Comparison split" aria-valuemin="0" aria-valuemax="100" aria-valuenow="50"${initialCompare ? '' : ' hidden'}><div class="grip"><svg viewBox="0 0 20 20"><path d="M7 6l-4 4 4 4m6-8 4 4-4 4"/></svg></div></div></article>${templateMedia ? `\n${templateMedia}` : ''}`

  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(opts.title)}</title>
<style>
:root{--_bg:#fcfcfc;--_fg:#27272a;--_card:#fff;--_mut:#fafafa;--_sub:#71717b;--_line:#e4e4e7;--_in:#d4d4d8;--_blue:#1b4ed8;--_hover:#f4f4f5;--_ink:#18181b;--_red:#fb2c36;--_err:#c10007;--_white:#fff;--_sans:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;--_mono:"SF Mono","SFMono-Regular",Menlo,Consolas,"Liberation Mono",monospace;--_r:.625rem}
@media(prefers-color-scheme:dark){:root{--_bg:#0a0a0a;--_fg:#f5f5f5;--_card:#111;--_mut:#111;--_sub:#818181;--_line:#191919;--_in:#1e1e1e;--_blue:#346bf1;--_hover:#141414;--_ink:#f5f5f5;--_red:#fb414a;--_err:#ff6467}}
*{box-sizing:border-box}
html,body{background:transparent;margin:0}
body{--line:var(--border,var(--_line));--blue:var(--accent,var(--_blue));--sub:var(--muted-foreground,var(--_sub));--r:var(--radius,var(--_r));--mono:11px var(--font-mono,var(--_mono));--before:#b45309;--before-fg:#fff;--before-text:light-dark(#9a3412,#fbbf24);font:13px var(--font-sans,var(--_sans));font-variant-numeric:tabular-nums;color:var(--foreground,var(--_fg))}
.window{border:1px solid var(--line);border-radius:var(--r);overflow:hidden;background:var(--background,var(--_bg))}
header,button,label,.yt-row,.brand,nav{display:flex;align-items:center;gap:8px}
header{height:43px;padding:0 12px;background:var(--background,var(--_bg));border-bottom:1px solid var(--line)}
header button{flex-shrink:0;white-space:nowrap}
.frame-label{margin-right:auto;padding:0 4px;font-weight:500;font-size:12.5px;color:var(--foreground,var(--_fg));white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
button,select,textarea{font:inherit;color:inherit;background:transparent;border:0;border-radius:calc(var(--r)*.65);cursor:pointer}
button,select{height:29px;padding:0 9px;font-weight:500;font-size:12.5px}
button:hover,select:hover{background:var(--accent-surface,var(--_hover));color:var(--accent-surface-foreground,var(--_ink))}
button:disabled{opacity:.45;cursor:default}
select{appearance:none;padding-right:25px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
option{background:var(--card,var(--_card));color:var(--card-foreground,var(--_fg))}
label{margin-right:auto;position:relative;min-width:0;max-width:45%}
label svg{position:absolute;right:6px;pointer-events:none}
svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
kbd{font:var(--mono);border:1px solid var(--line);border-radius:4px;padding:1px 4px;color:var(--sub)}
#split[aria-pressed=true]{background:var(--secondary,var(--_hover));color:var(--secondary-foreground,var(--_ink));box-shadow:inset 0 0 0 1px var(--line)}
#appearance{width:29px;height:29px;padding:0;justify-content:center}
#appearance svg{width:17px;height:17px}
#copy{border:1px solid var(--line);min-width:84px;justify-content:center}
#comment[aria-pressed=true]{color:var(--blue);background:color-mix(in srgb,var(--blue) 10%,transparent)}
main{height:475px;background:var(--muted,var(--_mut));position:relative;overflow:hidden;cursor:grab;user-select:none}
main.on{cursor:crosshair}
main.space,main.space article{cursor:grab}
main.panning,main.panning article{cursor:grabbing}
.canvas{--z:1;--tx:0px;--ty:0px;position:absolute;left:50%;top:50%;transform:translate(calc(-50% + var(--tx)),calc(-50% + var(--ty))) scale(var(--z));touch-action:none}
:root{--_night:#18181b;--_day:#fafafa;--_shade:#62626c;--_silver:#aaaab4;--_pale:#e4e4e7;--_darkline:#333338}
article{--paper:light-dark(var(--_white),var(--_night));--text:light-dark(var(--_night),var(--_day));--dim:light-dark(var(--_shade),var(--_silver));--edge:light-dark(var(--_pale),var(--_darkline));--surface:color-mix(in srgb,var(--paper) 94%,var(--card,var(--_card)));--split:50%;color-scheme:dark;position:relative;background:var(--surface);color:color-mix(in srgb,var(--text) 95%,var(--card-foreground,var(--_fg)));border-radius:calc(var(--r)*1.2);outline:1px solid var(--line)}
.stage-layer{position:relative;width:100%;height:100%;border-radius:inherit;overflow:hidden;background:var(--surface)}
.stage-before{position:absolute;inset:0;z-index:1}
article.compare:not(.solo) .stage-after{clip-path:inset(0 0 0 var(--split,50%))}
article.compare:not(.solo) .stage-before{clip-path:inset(0 calc(100% - var(--split,50%)) 0 0)}
.badge{position:absolute;bottom:calc(100% + 8px / var(--z,1));display:flex;align-items:center;gap:5px;padding:3px 8px;border-radius:20px;font:10.5px var(--font-mono,var(--_mono));white-space:nowrap;pointer-events:none;color:var(--muted-foreground,var(--_sub));background:color-mix(in srgb,var(--popover,var(--_card)) 88%,transparent);border:1px solid var(--line);transform:scale(calc(1 / var(--z,1)));z-index:2;transition:opacity .12s}
.badge-before{left:0;transform-origin:bottom left}
.badge-after{right:0;transform-origin:bottom right}
.badge.dimmed{opacity:.38}
.badge-dot{width:6px;height:6px;border-radius:50%;flex:none}
.badge-before .badge-dot{background:var(--before)}
.badge-after .badge-dot{background:var(--primary,var(--_blue))}
.badge-count{color:var(--foreground,var(--_fg));font-weight:600}
.pin-layer{position:absolute;inset:0;pointer-events:none;z-index:3}
.pin-layer .pin,.pin-layer .box{pointer-events:auto}
article.compare:not(.solo) .pin-layer-after{clip-path:inset(-24px -24px -24px var(--split,50%))}
article.compare:not(.solo) .pin-layer-before{clip-path:inset(-24px calc(100% - var(--split,50%)) -24px -24px)}
#wipe{position:absolute;top:0;bottom:0;left:var(--split,50%);width:16px;transform:translateX(-50%) scaleX(calc(1 / var(--z,1)));cursor:ew-resize;touch-action:none;z-index:4;outline:none}
#wipe:before{content:"";position:absolute;left:50%;width:1px;height:100%;background:rgba(255,255,255,.86);box-shadow:0 0 0 .5px rgba(0,0,0,.38)}
.grip{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%) scaleY(calc(1 / var(--z,1)));width:26px;height:34px;border-radius:16px;background:var(--popover,var(--_card));color:var(--popover-foreground,var(--_fg));border:1px solid var(--line);display:grid;place-items:center;box-shadow:0 1px 4px rgba(0,0,0,.18)}
#wipe:focus-visible .grip{outline:2px solid var(--ring,var(--_blue));outline-offset:2px}
${isDemo ? `article{width:380px;border-radius:calc(var(--r)*1.5);outline:1px solid var(--edge)}
article[data-theme=light]{color-scheme:light}.brand{height:59px;border-bottom:1px solid var(--edge);padding:0 21px;font-size:15px;letter-spacing:-.4px}.brand span{margin-left:auto;color:var(--dim);font-size:13px;letter-spacing:0}.logo{background:var(--destructive,var(--_red));width:24px;height:17px;border-radius:5px;display:grid;place-items:center}.logo:before{content:"";border:5px solid transparent;border-left:8px solid var(--primary-foreground,var(--_white));transform:translateX(3px)}
section{padding:0 21px 10px}h2{font-size:10px;letter-spacing:1.3px;color:var(--dim);margin:0;padding:19px 0 7px}.yt-row{height:45px;gap:10px;font-size:12.5px;letter-spacing:-.12px;font-weight:500}.yt-row svg{width:17px;height:17px;color:var(--dim)}.yt-row span{margin-left:auto;color:var(--dim);font-weight:400;font-size:12px}.yt-row+.yt-row{border-top:1px solid var(--edge)}section+section,footer{border-top:1px solid var(--edge)}footer{font:var(--mono);color:var(--dim);padding:15px 21px}
.stage-before .brand{height:63px;padding:0 17px;gap:11px}.stage-before .brand span{background:var(--edge);border-radius:16px;padding:3px 9px;font-size:12px}
.stage-before section{padding:0 17px 2px}.stage-before h2{padding:10px 0 4px}.stage-before .yt-row{height:54px}.stage-before .yt-row small{display:block;color:var(--dim);font-size:11px;font-weight:400;margin-top:3px}
article{--dim:color-mix(in srgb,light-dark(var(--_shade),var(--_silver)) 90%,var(--muted-foreground,var(--_sub)));--edge:color-mix(in srgb,light-dark(var(--_pale),var(--_darkline)) 95%,var(--line))}` : `.frame-media{display:block;max-width:none;pointer-events:none;user-select:none}`}
.on article{cursor:crosshair;touch-action:none;user-select:none}
.hit{outline:calc(1.5px / var(--z,1)) solid var(--blue);outline-offset:-1px}
.hit-before{outline:calc(1.5px / var(--z,1)) solid var(--before);outline-offset:-1px}
#tag,.pin,#save{background:var(--primary,var(--_blue));color:var(--primary-foreground,var(--_white))}
.pin.pin-before,#tag.tag-before,#save.save-before{background:var(--before);color:var(--before-fg)}
#tag{position:absolute;font:var(--mono);padding:4px 6px;border-radius:4px;pointer-events:none;z-index:5;max-width:min(340px,calc(100% - 12px));white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pin{position:absolute;transform:translate(-50%,-50%) scale(calc(1 / var(--z,1)));border-radius:50%;width:23px;height:23px;padding:0;justify-content:center;box-shadow:0 0 0 2px var(--card,var(--_card));font:bold 11px var(--font-mono,var(--_mono));z-index:2}
.box{position:absolute;border:calc(1.5px / var(--z,1)) dashed var(--blue);background:color-mix(in srgb,var(--blue) 8%,transparent);padding:0;border-radius:2px;z-index:1}
.box.box-before{border-color:var(--before);background:color-mix(in srgb,var(--before) 10%,transparent)}
aside,details{position:absolute;width:min(287px,calc(100% - 16px));background:var(--popover,var(--_card));color:var(--popover-foreground,var(--_fg));border:1px solid var(--line);border-radius:var(--r);padding:12px;box-shadow:0 3px 12px color-mix(in srgb,var(--foreground,var(--_fg)) 9%,transparent);z-index:6;cursor:default;user-select:text}
#target{font:var(--mono);overflow-wrap:anywhere;display:flex;flex-wrap:wrap;align-items:center;gap:4px}
.side-pill{display:inline-flex;align-items:center;gap:4px;padding:1px 6px;border-radius:999px;font-weight:600;font-size:10.5px}
.side-pill.side-before{background:color-mix(in srgb,var(--before) 16%,transparent);color:var(--before-text)}
.side-pill.side-after{background:color-mix(in srgb,var(--blue) 14%,transparent);color:var(--blue)}
textarea{width:100%;height:84px;resize:none;cursor:text;border:1px solid var(--input,var(--_in));padding:8px;margin:10px 0;display:block}
nav{justify-content:flex-end}
#del{margin-right:auto;color:var(--destructive-foreground,var(--_err))}
details{bottom:12px;left:12px;width:min(360px,calc(100% - 24px))}
summary{cursor:pointer}
details textarea{font:var(--mono)}
.zoom-hud{position:absolute;bottom:12px;right:12px;display:flex;align-items:center;height:28px;background:var(--popover,var(--_card));color:var(--popover-foreground,var(--_fg));border:1px solid var(--line);border-radius:calc(var(--r)*.75);z-index:2;cursor:default}
.zoom-hud button{justify-content:center;height:26px;width:28px;padding:0;font:var(--mono);font-variant-numeric:tabular-nums}
.zoom-hud #reset{width:46px}
.zoom-hud svg{width:13px;height:13px}
:focus-visible{outline:2px solid var(--ring,var(--_blue));outline-offset:1px}
[hidden]{display:none!important}
@media(max-width:520px){header{padding:0 8px;gap:4px}header button,header select{padding:0 7px;font-size:12px;gap:5px}header select{padding-right:22px}header kbd{display:none}#copy{min-width:0;padding:0 8px}}
@media(max-width:430px){header .btn-text{display:none}#split,#comment{width:29px;padding:0;justify-content:center}}
</style>
<div class="window">
  <header>
    ${headerLeft}
    <button id="split" aria-pressed="true" aria-label="Toggle split compare" title="Toggle split compare (S)"${initialCompare ? '' : ' hidden'}><svg viewBox="0 0 20 20"><rect x="2" y="3" width="16" height="14" rx="3"/><path d="M10 3v14"/></svg><span class="btn-text">Split</span> <kbd>S</kbd></button>
    <button id="appearance" aria-label="Switch to light theme" title="Switch to light theme"${initialSupportsTheme ? '' : ' hidden'}><svg viewBox="0 0 24 24"></svg></button>
    <button id="comment" aria-pressed="false" aria-label="Toggle comment mode" title="Comment mode (C)"><svg viewBox="0 0 24 24"><path d="M5 4h14q2 0 2 2v10q0 2-2 2H9l-6 4V6q0-2 2-2Z"/></svg><span class="btn-text">Comment</span> <kbd>C</kbd></button>
    <button id="copy" disabled>Copy · 0</button>
  </header>
  <main>
    <div class="canvas">${stageMarkup}</div>
    <div class="zoom-hud" role="group" aria-label="Zoom">
      <button id="minus" aria-label="Zoom out" title="Zoom out (−)"><svg viewBox="0 0 16 16"><path d="M3 8h10"/></svg></button>
      <button id="reset" title="Reset zoom and center (0)">100%</button>
      <button id="plus" aria-label="Zoom in" title="Zoom in (+)"><svg viewBox="0 0 16 16"><path d="M3 8h10M8 3v10"/></svg></button>
    </div>
    <div hidden id="tag"></div>
    <aside hidden>
      <div id="target"></div>
      <textarea aria-label="Annotation" placeholder="Add a comment…"></textarea>
      <nav><button id="del">Delete</button><button id="cancel">Cancel</button><button id="save">Save</button></nav>
    </aside>
    <details hidden><summary>Copy Markdown manually</summary><textarea readonly></textarea></details>
  </main>
</div>
<script>
const FRAMES=${safeJson(frames)},SEED=${safeJson(seedNotes)},IS_DEMO=${isDemo ? 'true' : 'false'}
const $=s=>document.querySelector(s),a=$('article'),m=$('main'),f=$('#frame'),p=$('aside'),t=$('aside textarea'),tag=$('#tag'),c=$('#comment'),copy=$('#copy'),drawer=$('details'),toggle=$('#appearance'),layer=$('.canvas'),percent=$('#reset')
const afterEl=$('#stage-after'),beforeEl=$('#stage-before'),afterMediaHost=$('#stage-after-media'),beforeMediaHost=$('#stage-before-media'),host=$('#stage-content'),beforeHost=$('#stage-before-content')
const pinsAfter=$('#pins-after'),pinsBefore=$('#pins-before'),badgeBefore=$('#badge-before'),badgeAfter=$('#badge-after'),wipe=$('#wipe'),splitButton=$('#split'),saveBtn=$('#save')
const notes=Object.fromEntries(FRAMES.map(fr=>[fr.id,[...(SEED[fr.id]||[])]]))
const splitState=Object.fromEntries(FRAMES.map(fr=>[fr.id,{value:50,on:Boolean(fr.compare)}]))
let activeId=FRAMES[0].id,theme='dark',mode=false,start=null,hit=null,hitPrevOutline='',current=null,timer=null,zoom=1,fitZoom=1,tx=0,ty=0,pan=null,wiping=null,space=false,startClientX=0,startClientY=0,shadow=null,beforeShadow=null,lastW=0,lastH=0
const levels=[0.25,0.35,0.5,0.75,1,1.25,1.5,2,3,4]
const activeFrame=()=>FRAMES.find(fr=>fr.id===activeId)||FRAMES[0]
const list=()=>notes[activeId]
const currentSplit=()=>splitState[activeId]||(splitState[activeId]={value:50,on:Boolean(activeFrame().compare)})
const isSplitActive=()=>Boolean(activeFrame().compare&&currentSplit().on)
const sideName=(fr,side)=>side==='before'?(fr.beforeLabel||'Before'):(fr.afterLabel||'After')
const clamp=(v,h)=>Math.max(0,Math.min(v,h))
const scaleNow=()=>a.offsetWidth>0?(a.getBoundingClientRect().width/a.offsetWidth)||zoom:zoom
const point=e=>{const b=a.getBoundingClientRect(),z=scaleNow();return{x:clamp(Math.round((e.clientX-b.left)/z),a.offsetWidth),y:clamp(Math.round((e.clientY-b.top)/z),a.offsetHeight)}}
const title=n=>n.x2!=null?'Region '+n.x+','+n.y+' → '+n.x2+','+n.y2:n.selector+' · '+n.label
const fmtDims=fr=>(fr.width&&fr.height)?fr.width+'×'+fr.height:''

function sideAt(e){
 const fr=activeFrame()
 if(!fr.compare)return null
 if(!isSplitActive())return 'after'
 const b=a.getBoundingClientRect()
 return b.width>0&&((e.clientX-b.left)*100)/b.width<currentSplit().value?'before':'after'
}
function clearHit(){
 if(hit){
  try{
   hit.classList?.remove('hit','hit-before')
   if(hit!==a)hit.style.outline=hitPrevOutline
  }catch{}
 }
 hit=null;hitPrevOutline='';tag.hidden=true;tag.classList.remove('tag-before')
}
function computeFitZoom(){
 const fr=activeFrame(),w=fr.width||a.offsetWidth||380,h=fr.height||a.offsetHeight||380
 if(!w||!h)return 1
 const padY=isSplitActive()?56:32
 const availW=Math.max(120,m.clientWidth-32),availH=Math.max(120,m.clientHeight-padY)
 return Math.max(0.15,Math.min(1,availW/w,availH/h))
}
function paint(){
 clearHit()
 layer.style.setProperty('--z',zoom)
 layer.style.setProperty('--tx',tx+'px')
 layer.style.setProperty('--ty',ty+'px')
 percent.textContent=Math.round(zoom*100)+'%'
 if(current)place(current)
}
function scaleTo(z,x=0,y=0){
 const minZ=Math.min(0.15,fitZoom*0.5),next=Math.max(minZ,Math.min(4,z)),ratio=next/zoom
 tx=x-(x-tx)*ratio;ty=y-(y-ty)*ratio;zoom=next;paint()
}
function resetView(){fitZoom=computeFitZoom();tx=0;ty=isSplitActive()?10:0;zoom=fitZoom;paint()}
function step(dir){scaleTo(dir>0?(levels.find(v=>v>zoom+0.0001)??4):([...levels].reverse().find(v=>v<zoom-0.0001)??Math.min(0.25,fitZoom)))}

function applyDims(fr,w,h,preserveView){
 if(!w||!h)return
 const changed=lastW!==w||lastH!==h
 fr.width=w;fr.height=h
 if(!IS_DEMO){a.style.width=w+'px';a.style.height=h+'px'}
 lastW=w;lastH=h
 if(!preserveView||changed){resetView()}else{paint()}
}

function setSplit(v){
 const st=currentSplit(),val=clamp(v,100)
 st.value=val
 a.style.setProperty('--split',val+'%')
 wipe.setAttribute('aria-valuenow',String(Math.round(val)))
 const split=isSplitActive()
 pinsBefore.hidden=!split||val<=0
 pinsAfter.hidden=split&&val>=100
 badgeBefore.classList.toggle('dimmed',val<=0)
 badgeAfter.classList.toggle('dimmed',split&&val>=100)
}

function syncCompareChrome(){
 const fr=activeFrame(),cmp=Boolean(fr.compare),split=isSplitActive()
 splitButton.hidden=!cmp
 splitButton.setAttribute('aria-pressed',String(split))
 a.classList.toggle('compare',cmp)
 a.classList.toggle('solo',cmp&&!split)
 beforeEl.hidden=!split
 wipe.hidden=!split
 badgeBefore.hidden=!split
 badgeAfter.hidden=!split
 if(cmp){
  badgeBefore.querySelector('.badge-text').textContent=sideName(fr,'before')
  badgeAfter.querySelector('.badge-text').textContent=sideName(fr,'after')
 }
 setSplit(currentSplit().value)
}

function syncStage(preserveView=false){
 const fr=activeFrame()
 syncCompareChrome()
 if(IS_DEMO){
  a.dataset.theme=theme
  for(const sel of ['#theme','#oldTheme']){const lbl=$(sel);if(lbl)lbl.textContent=theme==='dark'?'Dark':'Light'}
  applyDims(fr,a.offsetWidth||380,a.offsetHeight||380,preserveView)
 }else if(fr.kind==='html'||fr.kind==='html-compare'){
  document.querySelectorAll('.frame-media').forEach(img=>{img.hidden=true})
  if(afterMediaHost)afterMediaHost.hidden=true
  if(beforeMediaHost)beforeMediaHost.hidden=true
  if(host)host.hidden=false
  a.style.width='';a.style.height=''
  const afterSel='.frame-html-tpl[data-frame-id="'+fr.id+'"]'+(fr.compare?'[data-side="after"]':':not([data-side])')
  const tpl=document.querySelector(afterSel)
  if(tpl&&host){
   if(!shadow)shadow=host.attachShadow({mode:'open'})
   shadow.replaceChildren(tpl.content.cloneNode(true))
   const root=shadow.querySelector('.gstack-html-root')
   if(root)root.setAttribute('data-theme',theme)
  }
  if(fr.compare&&beforeHost){
   beforeHost.hidden=false
   const btpl=document.querySelector('.frame-html-tpl[data-frame-id="'+fr.id+'"][data-side="before"]')
   if(btpl){
    if(!beforeShadow)beforeShadow=beforeHost.attachShadow({mode:'open'})
    beforeShadow.replaceChildren(btpl.content.cloneNode(true))
    const broot=beforeShadow.querySelector('.gstack-html-root')
    if(broot)broot.setAttribute('data-theme',theme)
   }
  }else if(beforeHost){
   beforeHost.hidden=true
   if(beforeShadow)beforeShadow.replaceChildren()
  }
  const syncHtml=()=>{
   if(activeId!==fr.id)return
   a.style.width='';a.style.height=''
   const w=Math.max(a.offsetWidth,host?host.scrollWidth:0,fr.compare&&beforeHost?beforeHost.scrollWidth:0)
   const h=Math.max(a.offsetHeight,host?host.scrollHeight:0,fr.compare&&beforeHost?beforeHost.scrollHeight:0)
   if(w&&h)applyDims(fr,w,h,preserveView)
  }
  syncHtml()
  requestAnimationFrame(syncHtml)
 }else{
  if(shadow)shadow.replaceChildren()
  if(beforeShadow)beforeShadow.replaceChildren()
  if(host)host.hidden=true
  if(beforeHost)beforeHost.hidden=true
  if(afterMediaHost)afterMediaHost.hidden=false
  if(beforeMediaHost)beforeMediaHost.hidden=!fr.compare
  if(fr.width&&fr.height)applyDims(fr,fr.width,fr.height,preserveView)
  const activeImgs=[]
  const syncImgDims=()=>{
   if(activeId!==fr.id)return
   const w=Math.max(0,...activeImgs.map(i=>i.naturalWidth||0))||fr.width||Math.max(0,...activeImgs.map(i=>i.width||0))
   const h=Math.max(0,...activeImgs.map(i=>i.naturalHeight||0))||fr.height||Math.max(0,...activeImgs.map(i=>i.height||0))
   if(w&&h)applyDims(fr,w,h,preserveView)
  }
  document.querySelectorAll('.frame-media').forEach(img=>{
   const idMatch=Number(img.dataset.frameId)===fr.id
   const sideOk=fr.compare?(img.dataset.side==='after'||img.dataset.side==='before'):!img.dataset.side
   const varOk=fr.kind==='image'||fr.kind==='image-compare'||img.dataset.variant===theme
   const match=idMatch&&sideOk&&varOk
   img.hidden=!match
   if(match){
    activeImgs.push(img)
    if(!img.complete||!img.naturalWidth)img.onload=syncImgDims
   }
  })
  if(activeImgs.some(i=>i.complete&&i.naturalWidth))syncImgDims()
 }
 toggle.hidden=!fr.supportsTheme
 if(fr.supportsTheme){
  const isDark=theme==='dark'
  toggle.title='Switch to '+(isDark?'light':'dark')+' theme'
  toggle.setAttribute('aria-label',toggle.title)
  toggle.querySelector('svg').innerHTML=isDark
   ?'<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>'
   :'<path d="M21 13A9 9 0 1 1 11 3a8 8 0 0 0 10 10Z"/>'
 }
}

function box(n,parent){
 const b=document.createElement('button');b.className='box'+(n.side==='before'?' box-before':'')
 Object.assign(b.style,{left:n.x+'px',top:n.y+'px',width:Math.max(2,n.x2-n.x)+'px',height:Math.max(2,n.y2-n.y)+'px'})
 ;(parent||pinsAfter).append(b);return b
}
function renderSidePins(items,container,isBefore){
 for(const [i,n] of items.entries()){
  const pin=document.createElement('button')
  pin.className='pin'+(isBefore?' pin-before':'')
  pin.textContent=String(i+1)
  pin.style.left=n.x+'px';pin.style.top=n.y+'px'
  container.append(pin)
  for(const b of n.x2==null?[pin]:[pin,box(n,container)]){
   b.setAttribute('aria-label',title(n))
   b.onclick=()=>edit(n)
  }
 }
}
function render(){
 pinsAfter.replaceChildren();pinsBefore.replaceChildren()
 const fr=activeFrame()
 let count=0
 if(f){for(const o of f.options){const item=FRAMES[Number(o.value)],k=notes[item.id].length;count+=k;o.textContent=item.name+(k?' ('+k+')':'')}}
 else{count=list().length}
 clearTimeout(timer);copy.textContent='Copy · '+count;copy.disabled=!count;drawer.hidden=true
 const items=[...list(),...(current&&!list().includes(current)?[current]:[])]
 if(fr.compare){
  const beforeItems=items.filter(n=>n.side==='before')
  const afterItems=items.filter(n=>n.side!=='before')
  renderSidePins(beforeItems,pinsBefore,true)
  renderSidePins(afterItems,pinsAfter,false)
  const bSaved=list().filter(n=>n.side==='before').length
  const aSaved=list().filter(n=>n.side!=='before').length
  badgeBefore.querySelector('.badge-count').textContent=bSaved?'('+bSaved+')':''
  badgeAfter.querySelector('.badge-count').textContent=aSaved?'('+aSaved+')':''
 }else{
  renderSidePins(items,pinsAfter,false)
 }
}
function closeEdit(){current=start=null;p.hidden=true;clearHit();render()}
function place(n){
 const b=a.getBoundingClientRect(),s=m.getBoundingClientRect(),z=scaleNow()
 const x=b.left-s.left+n.x*z,y=b.top-s.top+n.y*z
 p.style.left=8+clamp((x+18+p.offsetWidth<m.clientWidth?x+18:x-p.offsetWidth-18)-8,m.clientWidth-p.offsetWidth-16)+'px'
 p.style.top=8+clamp(y-32,m.clientHeight-p.offsetHeight-16)+'px'
}
function edit(n){
 clearHit();current=n;render();p.hidden=false
 const targetEl=$('#target'),fr=activeFrame()
 targetEl.replaceChildren()
 if(fr.compare){
  const pill=document.createElement('span')
  pill.className='side-pill '+(n.side==='before'?'side-before':'side-after')
  pill.textContent=sideName(fr,n.side)
  targetEl.append(pill)
 }
 targetEl.append(document.createTextNode(title(n)))
 saveBtn.classList.toggle('save-before',fr.compare&&n.side==='before')
 t.value=n.text||'';$('#del').hidden=!list().includes(n);saveBtn.disabled=!t.value.trim();place(n);t.focus()
}
function describeTarget(raw,side){
 const fr=activeFrame()
 if(fr.kind==='image'||fr.kind==='image-pair'||fr.kind==='image-compare'||fr.kind==='image-pair-compare'){
  const dims=fmtDims(fr)
  const base=fr.compare?sideName(fr,side):''
  const label=base?(dims?base+' · '+dims:base):(dims||'screenshot')
  return{el:a,selector:fr.name,label}
 }
 const el=(raw&&raw.closest)?(raw.closest('[data-label],.yt-row,button')||raw.closest('section,article,div')||raw):a
 const cls=(el.className||'').toString().trim().split(/\\s+/).filter(Boolean)[0]
 const selector=el.id?'#'+el.id:cls?'.'+cls:(el.localName||'div')
 const label=el.dataset?.label||el.getAttribute?.('aria-label')||(el.textContent||'').trim().replace(/\\s+/g,' ').slice(0,28)||fr.name
 return{el,selector,label}
}
function elementAt(e,side){
 const fr=activeFrame()
 if(fr.kind==='html-compare')return(side==='before'?beforeShadow:shadow)?.elementFromPoint(e.clientX,e.clientY)||a
 if(fr.kind==='html'&&shadow)return shadow.elementFromPoint(e.clientX,e.clientY)||a
 return e.target
}

function buildMarkdown(){
 const populated=FRAMES.filter(fr=>notes[fr.id].length>0)
 const count=populated.reduce((acc,fr)=>acc+notes[fr.id].length,0)
 if(!count)return ''
 const singleDims=populated.length===1?fmtDims(populated[0]):''
 let md='### UI Feedback ('+count+' annotation'+(count===1?'':'s')+(singleDims?' · '+singleDims:'')+')'
 const formatList=arr=>arr.map((n,i)=>(i+1)+'. **['+(n.x2!=null?title(n):'\`'+n.selector+'\` ("'+n.label+'") @ \`'+n.x+','+n.y+'\`')+']** '+n.text).join('\\n')
 for(const fr of populated){
  const frNotes=notes[fr.id]
  if(fr.compare){
   const bItems=frNotes.filter(n=>n.side==='before')
   const aItems=frNotes.filter(n=>n.side!=='before')
   const d=fmtDims(fr)
   const framePrefix=populated.length>1?'Frame: '+fr.name+' — ':''
   const dimsSuffix=populated.length>1&&d?' ('+d+')':''
   if(bItems.length)md+='\\n\\n#### '+framePrefix+sideName(fr,'before')+dimsSuffix+'\\n'+formatList(bItems)
   if(aItems.length)md+='\\n\\n#### '+framePrefix+sideName(fr,'after')+dimsSuffix+'\\n'+formatList(aItems)
  }else{
   if(populated.length>1){
    const d=fmtDims(fr)
    md+='\\n\\n#### Frame: '+fr.name+(d?' ('+d+')':'')
   }
   md+='\\n'+formatList(frNotes)
  }
 }
 return md
}

toggle.onclick=()=>{theme=theme==='dark'?'light':'dark';syncStage(true);render()}
if(f)f.onchange=()=>{activeId=Number(f.value);closeEdit();syncStage(false);render()}
c.onclick=()=>{closeEdit();mode=!mode;c.setAttribute('aria-pressed',mode);m.classList.toggle('on',mode)}
splitButton.onclick=()=>{
 if(wiping!==null||start||pan||!activeFrame().compare)return
 const st=currentSplit();st.on=!st.on
 clearHit()
 if(!st.on&&current&&current.side==='before'){closeEdit()}else{render()}
 syncCompareChrome()
}
function moveSplit(e){const rect=a.getBoundingClientRect();if(rect.width>0)setSplit((e.clientX-rect.left)*100/rect.width)}
wipe.onpointerdown=e=>{
 e.stopPropagation();if(e.button!==0||pan||start||wiping!==null)return
 e.preventDefault();clearHit();wipe.focus({preventScroll:true});wiping=e.pointerId;wipe.setPointerCapture(wiping);moveSplit(e)
}
wipe.onpointermove=e=>{e.stopPropagation();clearHit();if(e.pointerId===wiping)moveSplit(e)}
wipe.onpointerup=wipe.onpointercancel=wipe.onlostpointercapture=e=>{e.stopPropagation();if(e.pointerId===wiping)wiping=null}
wipe.onkeydown=e=>{
 if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return
 e.preventDefault();e.stopPropagation()
 const cur=currentSplit().value
 setSplit(e.key==='Home'?0:e.key==='End'?100:cur+(e.key==='ArrowRight'?1:-1)*(e.shiftKey?1:5))
}
t.oninput=()=>saveBtn.disabled=!t.value.trim()
saveBtn.onclick=()=>{current.text=t.value.trim();if(!list().includes(current))list().push(current);closeEdit()}
$('#cancel').onclick=closeEdit
$('#del').onclick=()=>{const idx=list().indexOf(current);if(idx>=0)list().splice(idx,1);closeEdit()}
$('#plus').onclick=()=>step(1);$('#minus').onclick=()=>step(-1);percent.onclick=resetView
m.ondblclick=e=>{if(e.target===m)resetView()}
m.addEventListener('wheel',e=>{
 if(!e.ctrlKey&&!e.metaKey)return
 e.preventDefault()
 if(wiping!==null||start||pan)return
 const b=m.getBoundingClientRect(),d=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?b.height:1)
 scaleTo(zoom*Math.exp(-d*0.008),e.clientX-b.left-b.width/2,e.clientY-b.top-b.height/2)
},{passive:false})

function setSpace(v){space=v;m.classList.toggle('space',v);clearHit()}
function stopPan(e){
 if(!pan||(e&&pan.id!==e.pointerId))return
 const id=pan.id;pan=null;m.classList.remove('panning')
 if(m.hasPointerCapture(id))m.releasePointerCapture(id)
}
m.addEventListener('pointerdown',e=>{
 if(wiping!==null||start||pan||e.target.closest('#wipe,button,.zoom-hud,aside,details'))return
 if(e.button!==1&&(e.button!==0||(mode&&!space)))return
 e.preventDefault();e.stopPropagation();clearHit()
 pan={id:e.pointerId,x:e.clientX-tx,y:e.clientY-ty,middle:e.button===1}
 m.setPointerCapture(e.pointerId);m.classList.add('panning')
},true)
m.onpointermove=e=>{if(pan&&e.pointerId===pan.id){tx=e.clientX-pan.x;ty=e.clientY-pan.y;paint()}}
m.onpointerup=m.onpointercancel=m.onlostpointercapture=stopPan
document.onkeyup=e=>{if(e.code==='Space'){setSpace(false);if(mode&&pan&&!pan.middle)stopPan()}}
window.onblur=()=>{setSpace(false);stopPan()}
window.onresize=()=>{if(Math.abs(zoom-fitZoom)<0.001&&tx===0&&(ty===0||(isSplitActive()&&ty===10)))resetView()}
document.onkeydown=e=>{
 if(e.key==='Escape'){if(current||start)closeEdit();else if(mode)c.click();drawer.hidden=true}
 if(e.target.tagName==='TEXTAREA'){if(e.target===t&&e.key==='Enter'&&(e.metaKey||e.ctrlKey))saveBtn.click();return}
 if(e.target.matches('input,select,[contenteditable]')||e.metaKey||e.ctrlKey||e.altKey)return
 if(e.key.toLowerCase()==='s'&&!e.repeat&&activeFrame().compare){e.preventDefault();splitButton.click();return}
 if(e.code==='Space'&&mode&&!start){e.preventDefault();setSpace(true);return}
 if(!start&&!pan&&['0','-','+','='].includes(e.key)){e.preventDefault();if(e.key==='0')resetView();else step(e.key==='-'?-1:1);return}
 if(!e.repeat&&!e.metaKey&&!e.ctrlKey&&!e.altKey&&e.key.toLowerCase()==='c')c.click()
}
function region(e){
 const q=point(e),{x,y}=start
 if(!start.drag&&Math.hypot(e.clientX-startClientX,e.clientY-startClientY)<=12)return
 start.drag=true
 return{x:Math.min(x,q.x),y:Math.min(y,q.y),x2:Math.max(x,q.x),y2:Math.max(y,q.y),side:start.side}
}
a.onpointermove=e=>{
 clearHit()
 if(start){const r=region(e);if(r){start.box?.remove();start.box=box(r,start.side==='before'?pinsBefore:pinsAfter)}return}
 if(space||pan||!mode||current||wiping!==null||e.target.closest('#wipe,button.pin,button.box'))return
 const fr=activeFrame(),hoverSide=sideAt(e),desc=describeTarget(elementAt(e,hoverSide),hoverSide)
 hit=desc.el
 const isBefore=hoverSide==='before'
 if(hit===a){a.classList.add(isBefore?'hit-before':'hit')}else{try{hitPrevOutline=hit.style.outline||'';hit.style.outline='1.5px solid '+(isBefore?'var(--before)':'var(--blue)')}catch{}}
 tag.textContent=fr.compare?(desc.el===a?desc.label:sideName(fr,hoverSide)+' · '+title(desc)):title(desc)
 tag.classList.toggle('tag-before',isBefore)
 tag.hidden=false
 const b=hit.getBoundingClientRect(),s=m.getBoundingClientRect()
 tag.style.left=6+clamp(b.left-s.left-6,m.clientWidth-tag.offsetWidth-12)+'px'
 tag.style.top=6+clamp(b.top-s.top-tag.offsetHeight-6,m.clientHeight-tag.offsetHeight-12)+'px'
}
a.onpointerleave=clearHit
a.onpointerdown=e=>{
 if(!mode||current||e.button||e.target.closest('#wipe,button.pin,button.box'))return
 clearHit();startClientX=e.clientX;startClientY=e.clientY
 const clickSide=sideAt(e)
 start={...point(e),...(clickSide?{side:clickSide}:{}),...describeTarget(elementAt(e,clickSide),clickSide)}
 a.setPointerCapture(e.pointerId)
}
a.onpointerup=e=>{if(!start)return;const n=region(e)||start;start=null;edit(n)}
a.onpointercancel=closeEdit

copy.onclick=async()=>{
 const md=buildMarkdown()
 if(!md)return
 drawer.hidden=true
 let copied=false
 const el=document.createElement('textarea')
 el.style.cssText='position:fixed;opacity:0;left:0;top:0';el.value=md;document.body.append(el);el.select()
 try{copied=document.execCommand('copy')}catch{}
 el.remove()
 if(!copied&&navigator.clipboard?.writeText){
  try{await navigator.clipboard.writeText(md);copied=true}catch{}
 }
 if(!copied){
  drawer.hidden=false;drawer.open=true
  const out=drawer.querySelector('textarea');out.value=md;out.select();return
 }
 copy.textContent='Copied ✓';clearTimeout(timer);timer=setTimeout(()=>copy.textContent='Copy · '+countFromBtn(),1600)
 function countFromBtn(){return FRAMES.reduce((acc,fr)=>acc+notes[fr.id].length,0)}
}

syncStage(false);render()
</script>
</html>`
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
  let opts: AnnotateOptions
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
  if (opts.help) {
    printHelp()
    process.exit(0)
  }
  if (opts.frames.length === 0 && !opts.demo && !stdin.isTTY) {
    console.error('Missing --frame inputs. Pass --demo or image/HTML paths.')
    process.exit(1)
  }
  try {
    const html = buildHtml(opts)
    if (opts.out) {
      writeFileSync(opts.out, html, 'utf8')
      console.log(opts.out)
    } else {
      process.stdout.write(html)
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
}
