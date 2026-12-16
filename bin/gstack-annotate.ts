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

export interface AnnotateOptions {
  frames: FrameInput[]
  title: string
  out: string | null
  inline: boolean
  demo: boolean
  help: boolean
}

export interface FrameMeta {
  id: number
  kind: 'demo' | 'image' | 'image-pair' | 'html'
  name: string
  supportsTheme: boolean
  width: number | null
  height: number | null
}

export interface SeedNote {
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
  imageMedia: string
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

Wrap screenshots (PNG/JPG/WebP/SVG) or standalone HTML mockups in a minimal,
T3C-token-compatible pan/zoom annotation viewer.

Options:
  --frame <spec>   Add frame: "Name=/abs/path.png", "Name=/abs/dark.png|/abs/light.png",
                   "Name=/abs/mockup.html", or a file path directly (repeatable)
  --title <text>   Document title (default: "gstack Annotator")
  --out <file>     Write HTML output to file instead of stdout
  --inline         Base64-inline local images as data: URIs (for GitHub PR Artifacts / standalone use)
  --demo           Render the built-in interactive demo stage
  -h, --help       Show this help message`)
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
    } else if (arg === '--frame') {
      opts.frames.push(parseFrameSpec(requireValue(argv, i++, arg), opts.frames.length + 1))
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`)
    } else {
      opts.frames.push(parseFrameSpec(arg, opts.frames.length + 1))
    }
  }
  return opts
}

function stemName(filePath: string, fallbackIndex: number): string {
  const base = basename(filePath, extname(filePath))
  return base || `Frame ${fallbackIndex}`
}

function parseFrameSpec(spec: string, index: number): FrameInput {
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
    return { kind: 'html', name: name || stemName(primary, index), path: primary }
  }
  if (!(ext in IMAGE_MIME)) {
    throw new Error(`Unsupported file extension "${ext}" in frame spec "${spec}". Expected image or .html.`)
  }
  return secondary
    ? { kind: 'image-pair', name: name || stemName(primary, index), darkPath: primary, lightPath: secondary }
    : { kind: 'image', name: name || stemName(primary, index), path: primary }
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

function loadFrames(opts: AnnotateOptions): LoadedStage {
  if (opts.demo) {
    return {
      isDemo: true,
      frames: [
        { id: 0, kind: 'demo', name: 'Home', supportsTheme: true, width: 380, height: 425 },
        { id: 1, kind: 'demo', name: 'About', supportsTheme: true, width: 380, height: 425 },
      ],
      imageMedia: '',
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
  const imageBlocks: string[] = []
  const templateBlocks: string[] = []
  opts.frames.forEach((f, id) => {
    if (f.kind === 'image') {
      const info = readImageInfo(f.path, opts.inline)
      frames.push({ id, kind: 'image', name: f.name, supportsTheme: false, width: info.width, height: info.height })
      imageBlocks.push(
        `<img class="frame-media" data-frame-id="${id}" data-variant="single" src="${escapeHtml(info.src)}" alt="${escapeHtml(f.name)}" draggable="false"${info.width ? ` width="${info.width}" height="${info.height}"` : ''} hidden>`,
      )
    } else if (f.kind === 'image-pair') {
      const dark = readImageInfo(f.darkPath, opts.inline)
      const light = readImageInfo(f.lightPath, opts.inline)
      frames.push({
        id,
        kind: 'image-pair',
        name: f.name,
        supportsTheme: true,
        width: dark.width ?? light.width,
        height: dark.height ?? light.height,
      })
      imageBlocks.push(
        `<img class="frame-media" data-frame-id="${id}" data-variant="dark" src="${escapeHtml(dark.src)}" alt="${escapeHtml(f.name)} (dark)" draggable="false"${dark.width ? ` width="${dark.width}" height="${dark.height}"` : ''} hidden>`,
        `<img class="frame-media" data-frame-id="${id}" data-variant="light" src="${escapeHtml(light.src)}" alt="${escapeHtml(f.name)} (light)" draggable="false"${light.width ? ` width="${light.width}" height="${light.height}"` : ''} hidden>`,
      )
    } else {
      const raw = readFileSync(f.path, 'utf8')
      const parts = extractHtmlParts(raw)
      frames.push({ id, kind: 'html', name: f.name, supportsTheme: parts.supportsTheme, width: null, height: null })
      const cssTag = parts.scopedCss ? `<style>${parts.scopedCss}</style>` : ''
      templateBlocks.push(
        `<template class="frame-html-tpl" data-frame-id="${id}">${cssTag}<div class="gstack-html-root" data-theme="dark">${parts.markup}</div></template>`,
      )
    }
  })

  return {
    isDemo: false,
    frames,
    imageMedia: imageBlocks.join('\n'),
    templateMedia: templateBlocks.join('\n'),
    seedNotes: {},
  }
}

const DEMO_STAGE_HTML = `<article data-theme="dark" data-label="Settings"><div class="brand" data-label="Header"><i class="logo"></i><b>App</b><span>Settings</span></div>
<section data-label="GENERAL"><h2>GENERAL</h2><div class="yt-row" data-label="Layout row"><svg viewBox="0 0 24 24"><path d="M3 4h18v16H3z M10 9l5 3-5 3z"/></svg>Layout<span></span><svg viewBox="0 0 24 24"><path d="m10 7 5 5-5 5"/></svg></div><div class="yt-row" data-label="Theme setting row"><svg viewBox="0 0 24 24"><path d="M21 13A9 9 0 1 1 11 3a8 8 0 0 0 10 10Z"/></svg>Appearance<span>Auto</span><svg viewBox="0 0 24 24"><path d="m10 7 5 5-5 5"/></svg></div></section><section data-label="PREFERENCES"><h2>PREFERENCES</h2><div class="yt-row" data-label="Theme row"><svg viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 0 18c5 0-2-6 4-6s6-12-4-12Z M7 11h.5M11 7h.5M16 9h.5"/></svg>Surface theme<span id="theme">Dark</span><svg viewBox="0 0 24 24"><path d="m10 7 5 5-5 5"/></svg></div><div class="yt-row" data-label="About"><svg viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 .01 0M12 11v5M12 8v.3"/></svg>About<span></span><svg viewBox="0 0 24 24"><path d="m10 7 5 5-5 5"/></svg></div></section>
<footer data-label="Storage">Local storage only · 380×580</footer></article>`

export function buildHtml(opts: AnnotateOptions): string {
  const { isDemo, frames, imageMedia, templateMedia, seedNotes } = loadFrames(opts)
  if (frames.length === 0) {
    throw new Error('Pass at least one --frame / path, or run with --demo.')
  }

  const multi = frames.length > 1
  const headerLeft = multi
    ? `<label><select aria-label="Frame" id="frame">${frames
        .map((f) => `<option value="${f.id}">${escapeHtml(f.name)}</option>`)
        .join('')}</select><svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg></label>`
    : `<span class="frame-label">${escapeHtml(frames[0].name)}</span>`

  const initialSupportsTheme = Boolean(frames[0]?.supportsTheme)
  const stageMarkup = isDemo
    ? DEMO_STAGE_HTML
    : `<article id="stage-surface" data-theme="dark" data-label="Canvas"><div id="stage-content">${imageMedia}</div></article>\n${templateMedia}`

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
body{--line:var(--border,var(--_line));--blue:var(--accent,var(--_blue));--sub:var(--muted-foreground,var(--_sub));--r:var(--radius,var(--_r));--mono:11px var(--font-mono,var(--_mono));font:13px var(--font-sans,var(--_sans));font-variant-numeric:tabular-nums;color:var(--foreground,var(--_fg))}
.window{border:1px solid var(--line);border-radius:var(--r);overflow:hidden;background:var(--background,var(--_bg))}
header,button,label,.yt-row,.brand,nav{display:flex;align-items:center;gap:8px}
header{height:43px;padding:0 12px;background:var(--background,var(--_bg));border-bottom:1px solid var(--line)}
.frame-label{margin-right:auto;padding:0 4px;font-weight:500;font-size:12.5px;color:var(--foreground,var(--_fg));white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
button,select,textarea{font:inherit;color:inherit;background:transparent;border:0;border-radius:calc(var(--r)*.65);cursor:pointer}
button,select{height:29px;padding:0 9px;font-weight:500;font-size:12.5px}
button:hover,select:hover{background:var(--accent-surface,var(--_hover));color:var(--accent-surface-foreground,var(--_ink))}
button:disabled{opacity:.45;cursor:default}
select{appearance:none;padding-right:25px}
option{background:var(--card,var(--_card));color:var(--card-foreground,var(--_fg))}
label{margin-right:auto;position:relative}
label svg{position:absolute;right:6px;pointer-events:none}
svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
kbd{font:var(--mono);border:1px solid var(--line);border-radius:4px;padding:1px 4px;color:var(--sub)}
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
article{--paper:light-dark(var(--_white),var(--_night));--text:light-dark(var(--_night),var(--_day));--dim:light-dark(var(--_shade),var(--_silver));--edge:light-dark(var(--_pale),var(--_darkline));--surface:color-mix(in srgb,var(--paper) 94%,var(--card,var(--_card)));color-scheme:dark;position:relative;background:var(--surface);color:color-mix(in srgb,var(--text) 95%,var(--card-foreground,var(--_fg)));border-radius:calc(var(--r)*1.2);outline:1px solid var(--line)}
${isDemo ? `article{width:380px;border-radius:calc(var(--r)*1.5);outline:1px solid var(--edge)}
article[data-theme=light]{color-scheme:light}.brand{height:59px;border-bottom:1px solid var(--edge);padding:0 21px;font-size:15px;letter-spacing:-.4px}.brand span{margin-left:auto;color:var(--dim);font-size:13px;letter-spacing:0}.logo{background:var(--destructive,var(--_red));width:24px;height:17px;border-radius:5px;display:grid;place-items:center}.logo:before{content:"";border:5px solid transparent;border-left:8px solid var(--primary-foreground,var(--_white));transform:translateX(3px)}
section{padding:0 21px 10px}h2{font-size:10px;letter-spacing:1.3px;color:var(--dim);margin:0;padding:19px 0 7px}.yt-row{height:45px;gap:10px;font-size:12.5px;letter-spacing:-.12px;font-weight:500}.yt-row svg{width:17px;height:17px;color:var(--dim)}.yt-row span{margin-left:auto;color:var(--dim);font-weight:400;font-size:12px}.yt-row+.yt-row{border-top:1px solid var(--edge)}section+section,footer{border-top:1px solid var(--edge)}footer{font:var(--mono);color:var(--dim);padding:15px 21px}
article{--dim:color-mix(in srgb,light-dark(var(--_shade),var(--_silver)) 90%,var(--muted-foreground,var(--_sub)));--edge:color-mix(in srgb,light-dark(var(--_pale),var(--_darkline)) 95%,var(--line))}` : `.frame-media{display:block;max-width:none;border-radius:calc(var(--r)*1.2);pointer-events:none;user-select:none}`}
.on article{cursor:crosshair;touch-action:none;user-select:none}
.hit{outline:calc(1.5px / var(--z,1)) solid var(--blue);outline-offset:-1px}
#tag,.pin,#save{background:var(--primary,var(--_blue));color:var(--primary-foreground,var(--_white))}
#tag{position:absolute;font:var(--mono);padding:4px 6px;border-radius:4px;pointer-events:none;z-index:3;max-width:340px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pin{position:absolute;transform:translate(-50%,-50%) scale(calc(1 / var(--z,1)));border-radius:50%;width:23px;height:23px;padding:0;justify-content:center;box-shadow:0 0 0 2px var(--card,var(--_card));font:bold 11px var(--font-mono,var(--_mono));z-index:2}
.box{position:absolute;border:calc(1.5px / var(--z,1)) dashed var(--blue);background:color-mix(in srgb,var(--blue) 8%,transparent);padding:0;border-radius:2px;z-index:1}
aside,details{position:absolute;width:287px;background:var(--popover,var(--_card));color:var(--popover-foreground,var(--_fg));border:1px solid var(--line);border-radius:var(--r);padding:12px;box-shadow:0 3px 12px color-mix(in srgb,var(--foreground,var(--_fg)) 9%,transparent);z-index:5;cursor:default;user-select:text}
#target{font:var(--mono);overflow-wrap:anywhere}
textarea{width:100%;height:84px;resize:none;cursor:text;border:1px solid var(--input,var(--_in));padding:8px;margin:10px 0;display:block}
nav{justify-content:flex-end}
#del{margin-right:auto;color:var(--destructive-foreground,var(--_err))}
details{bottom:12px;left:12px;width:360px}
summary{cursor:pointer}
details textarea{font:var(--mono)}
.zoom-hud{position:absolute;bottom:12px;right:12px;display:flex;align-items:center;height:28px;background:var(--popover,var(--_card));color:var(--popover-foreground,var(--_fg));border:1px solid var(--line);border-radius:calc(var(--r)*.75);z-index:2;cursor:default}
.zoom-hud button{justify-content:center;height:26px;width:28px;padding:0;font:var(--mono);font-variant-numeric:tabular-nums}
.zoom-hud #reset{width:46px}
.zoom-hud svg{width:13px;height:13px}
:focus-visible{outline:2px solid var(--ring,var(--_blue));outline-offset:1px}
[hidden]{display:none!important}
</style>
<div class="window">
  <header>
    ${headerLeft}
    <button id="appearance" aria-label="Switch to light theme" title="Switch to light theme"${initialSupportsTheme ? '' : ' hidden'}><svg viewBox="0 0 24 24"></svg></button>
    <button id="comment" aria-pressed="false"><svg viewBox="0 0 24 24"><path d="M5 4h14q2 0 2 2v10q0 2-2 2H9l-6 4V6q0-2 2-2Z"/></svg>Comment <kbd>C</kbd></button>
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
const $=s=>document.querySelector(s),a=$('article'),m=$('main'),f=$('#frame'),p=$('aside'),t=$('aside textarea'),tag=$('#tag'),c=$('#comment'),copy=$('#copy'),drawer=$('details'),toggle=$('#appearance'),layer=$('.canvas'),percent=$('#reset'),host=$('#stage-content')
const notes=Object.fromEntries(FRAMES.map(fr=>[fr.id,[...(SEED[fr.id]||[])]]))
let activeId=FRAMES[0].id,theme='dark',mode=false,start=null,hit=null,hitPrevOutline='',current=null,timer=null,zoom=1,fitZoom=1,tx=0,ty=0,pan=null,space=false,startClientX=0,startClientY=0,shadow=null,lastW=0,lastH=0
const levels=[0.25,0.35,0.5,0.75,1,1.25,1.5,2,3,4]
const activeFrame=()=>FRAMES.find(fr=>fr.id===activeId)||FRAMES[0]
const list=()=>notes[activeId]
const clamp=(v,h)=>Math.max(0,Math.min(v,h))
const scaleNow=()=>a.offsetWidth>0?(a.getBoundingClientRect().width/a.offsetWidth)||zoom:zoom
const point=e=>{const b=a.getBoundingClientRect(),z=scaleNow();return{x:clamp(Math.round((e.clientX-b.left)/z),a.offsetWidth),y:clamp(Math.round((e.clientY-b.top)/z),a.offsetHeight)}}
const title=n=>n.x2!=null?'Region '+n.x+','+n.y+' → '+n.x2+','+n.y2:n.selector+' · '+n.label
const fmtDims=fr=>(fr.width&&fr.height)?fr.width+'×'+fr.height:''

function clearHit(){
 if(hit){
  try{
   hit.classList?.remove('hit')
   if(hit!==a)hit.style.outline=hitPrevOutline
  }catch{}
 }
 hit=null;hitPrevOutline='';tag.hidden=true
}
function computeFitZoom(){
 const fr=activeFrame(),w=fr.width||a.offsetWidth||380,h=fr.height||a.offsetHeight||400
 if(!w||!h)return 1
 const availW=Math.max(120,m.clientWidth-32),availH=Math.max(120,m.clientHeight-32)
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
function resetView(){fitZoom=computeFitZoom();tx=0;ty=0;zoom=fitZoom;paint()}
function step(dir){scaleTo(dir>0?(levels.find(v=>v>zoom+0.0001)??4):([...levels].reverse().find(v=>v<zoom-0.0001)??Math.min(0.25,fitZoom)))}

function applyDims(fr,w,h,preserveView){
 if(!w||!h)return
 const changed=lastW!==w||lastH!==h
 fr.width=w;fr.height=h
 if(!IS_DEMO){a.style.width=w+'px';a.style.height=h+'px'}
 lastW=w;lastH=h
 if(!preserveView||changed){resetView()}else{paint()}
}

function syncStage(preserveView=false){
 const fr=activeFrame()
 if(IS_DEMO){
  a.dataset.theme=theme
  const lbl=$('#theme');if(lbl)lbl.textContent=theme==='dark'?'Dark':'Light'
  applyDims(fr,a.offsetWidth||380,a.offsetHeight||425,preserveView)
 }else if(fr.kind==='html'){
  document.querySelectorAll('.frame-media').forEach(img=>{img.hidden=true})
  a.style.width='';a.style.height=''
  const tpl=document.querySelector('.frame-html-tpl[data-frame-id="'+fr.id+'"]')
  if(tpl&&host){
   if(!shadow)shadow=host.attachShadow({mode:'open'})
   shadow.replaceChildren(tpl.content.cloneNode(true))
   const root=shadow.querySelector('.gstack-html-root')
   if(root)root.setAttribute('data-theme',theme)
   const w=a.offsetWidth,h=a.offsetHeight
   if(w&&h)applyDims(fr,w,h,preserveView)
   requestAnimationFrame(()=>{
    if(activeId!==fr.id)return
    const rw=a.offsetWidth,rh=a.offsetHeight
    if(rw&&rh)applyDims(fr,rw,rh,preserveView)
   })
  }
 }else{
  if(shadow)shadow.replaceChildren()
  if(fr.width&&fr.height)applyDims(fr,fr.width,fr.height,preserveView)
  document.querySelectorAll('.frame-media').forEach(img=>{
   const match=Number(img.dataset.frameId)===fr.id&&(fr.kind==='image'||img.dataset.variant===theme)
   img.hidden=!match
   if(match){
    const syncDims=()=>{
     if(activeId!==fr.id)return
     const w=img.naturalWidth||fr.width||img.width,h=img.naturalHeight||fr.height||img.height
     applyDims(fr,w,h,preserveView)
    }
    if(img.complete&&img.naturalWidth){syncDims()}else{img.onload=syncDims}
   }
  })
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

function box(n){
 const b=document.createElement('button');b.className='box'
 Object.assign(b.style,{left:n.x+'px',top:n.y+'px',width:Math.max(2,n.x2-n.x)+'px',height:Math.max(2,n.y2-n.y)+'px'})
 a.append(b);return b
}
function render(){
 a.querySelectorAll(':scope > button.pin, :scope > button.box').forEach(b=>b.remove())
 let count=0
 if(f){for(const o of f.options){const fr=FRAMES[Number(o.value)],k=notes[fr.id].length;count+=k;o.textContent=fr.name+(k?' ('+k+')':'')}}
 else{count=list().length}
 clearTimeout(timer);copy.textContent='Copy · '+count;copy.disabled=!count;drawer.hidden=true
 const items=[...list(),...(current&&!list().includes(current)?[current]:[])]
 for(const [i,n] of items.entries()){
  const pin=document.createElement('button');pin.className='pin';pin.textContent=i+1;pin.style.left=n.x+'px';pin.style.top=n.y+'px';a.append(pin)
  for(const b of n.x2==null?[pin]:[pin,box(n)]){b.setAttribute('aria-label',title(n));b.onclick=()=>edit(n)}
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
 clearHit();current=n;render();p.hidden=false;$('#target').textContent=title(n);t.value=n.text||'';$('#del').hidden=!list().includes(n);$('#save').disabled=!t.value.trim();place(n);t.focus()
}
function describeTarget(raw){
 const fr=activeFrame()
 if(fr.kind==='image'||fr.kind==='image-pair')return{el:a,selector:fr.name,label:fmtDims(fr)||'screenshot'}
 const el=(raw&&raw.closest)?(raw.closest('[data-label],.yt-row,button,section,article,div')||raw):a
 const cls=(el.className||'').toString().trim().split(/\\s+/).filter(Boolean)[0]
 const selector=el.id?'#'+el.id:cls?'.'+cls:(el.localName||'div')
 const label=el.dataset?.label||el.getAttribute?.('aria-label')||(el.textContent||'').trim().replace(/\\s+/g,' ').slice(0,28)||fr.name
 return{el,selector,label}
}
function elementAt(e){
 const fr=activeFrame()
 if(fr.kind==='html'&&shadow){return shadow.elementFromPoint(e.clientX,e.clientY)||a}
 return e.target
}

function buildMarkdown(){
 const populated=FRAMES.filter(fr=>notes[fr.id].length>0)
 const count=populated.reduce((acc,fr)=>acc+notes[fr.id].length,0)
 if(!count)return ''
 const singleDims=populated.length===1?fmtDims(populated[0]):''
 let md='### UI Feedback ('+count+' annotation'+(count===1?'':'s')+(singleDims?' · '+singleDims:'')+')'
 for(const fr of populated){
  if(populated.length>1){
   const d=fmtDims(fr)
   md+='\\n\\n#### Frame: '+fr.name+(d?' ('+d+')':'')
  }
  md+='\\n'+notes[fr.id].map((n,i)=>(i+1)+'. **['+(n.x2!=null?title(n):'\`'+n.selector+'\` ("'+n.label+'") @ \`'+n.x+','+n.y+'\`')+']** '+n.text).join('\\n')
 }
 return md
}

toggle.onclick=()=>{theme=theme==='dark'?'light':'dark';syncStage(true);render()}
if(f)f.onchange=()=>{activeId=Number(f.value);closeEdit();syncStage(false);render()}
c.onclick=()=>{closeEdit();mode=!mode;c.setAttribute('aria-pressed',mode);m.classList.toggle('on',mode)}
t.oninput=()=>$('#save').disabled=!t.value.trim()
$('#save').onclick=()=>{current.text=t.value.trim();if(!list().includes(current))list().push(current);closeEdit()}
$('#cancel').onclick=closeEdit
$('#del').onclick=()=>{const idx=list().indexOf(current);if(idx>=0)list().splice(idx,1);closeEdit()}
$('#plus').onclick=()=>step(1);$('#minus').onclick=()=>step(-1);percent.onclick=resetView
m.ondblclick=e=>{if(e.target===m)resetView()}
m.addEventListener('wheel',e=>{
 if(!e.ctrlKey&&!e.metaKey)return
 e.preventDefault()
 if(start||pan)return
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
 if(start||pan||e.target.closest('button,.zoom-hud,aside,details'))return
 if(e.button!==1&&(e.button!==0||(mode&&!space)))return
 e.preventDefault();e.stopPropagation();clearHit()
 pan={id:e.pointerId,x:e.clientX-tx,y:e.clientY-ty,middle:e.button===1}
 m.setPointerCapture(e.pointerId);m.classList.add('panning')
},true)
m.onpointermove=e=>{if(pan&&e.pointerId===pan.id){tx=e.clientX-pan.x;ty=e.clientY-pan.y;paint()}}
m.onpointerup=m.onpointercancel=m.onlostpointercapture=stopPan
document.onkeyup=e=>{if(e.code==='Space'){setSpace(false);if(mode&&pan&&!pan.middle)stopPan()}}
window.onblur=()=>{setSpace(false);stopPan()}
document.onkeydown=e=>{
 if(e.key==='Escape'){if(current||start)closeEdit();else if(mode)c.click();drawer.hidden=true}
 if(e.target.tagName==='TEXTAREA'){if(e.target===t&&e.key==='Enter'&&(e.metaKey||e.ctrlKey))$('#save').click();return}
 if(e.target.matches('input,select,[contenteditable]')||e.metaKey||e.ctrlKey||e.altKey)return
 if(e.code==='Space'&&mode&&!start){e.preventDefault();setSpace(true);return}
 if(!start&&!pan&&['0','-','+','='].includes(e.key)){e.preventDefault();if(e.key==='0')resetView();else step(e.key==='-'?-1:1);return}
 if(!e.repeat&&!e.metaKey&&!e.ctrlKey&&!e.altKey&&e.key.toLowerCase()==='c')c.click()
}
function region(e){
 const q=point(e),{x,y}=start
 if(!start.drag&&Math.hypot(e.clientX-startClientX,e.clientY-startClientY)<=12)return
 start.drag=true
 return{x:Math.min(x,q.x),y:Math.min(y,q.y),x2:Math.max(x,q.x),y2:Math.max(y,q.y)}
}
a.onpointermove=e=>{
 clearHit()
 if(start){const r=region(e);if(r){start.box?.remove();start.box=box(r)}return}
 if(space||pan||!mode||current||e.target.closest('button.pin, button.box'))return
 const desc=describeTarget(elementAt(e))
 hit=desc.el
 if(hit===a){a.classList.add('hit')}else{try{hitPrevOutline=hit.style.outline||'';hit.style.outline='1.5px solid var(--blue)'}catch{}}
 tag.textContent=title(desc);tag.hidden=false
 const b=hit.getBoundingClientRect(),s=m.getBoundingClientRect()
 tag.style.left=6+clamp(b.left-s.left-6,m.clientWidth-tag.offsetWidth-12)+'px'
 tag.style.top=6+clamp(b.top-s.top-tag.offsetHeight-6,m.clientHeight-tag.offsetHeight-12)+'px'
}
a.onpointerleave=clearHit
a.onpointerdown=e=>{
 if(!mode||current||e.button||e.target.closest('button.pin, button.box'))return
 clearHit();startClientX=e.clientX;startClientY=e.clientY
 start={...point(e),...describeTarget(elementAt(e))};a.setPointerCapture(e.pointerId)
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
