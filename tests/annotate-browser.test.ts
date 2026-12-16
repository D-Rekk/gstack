import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { accessSync, constants, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { deflateSync } from 'node:zlib'
import { buildHtml, parseArgs } from '../bin/gstack-annotate.ts'

function findChrome(): string | null {
  const candidates = [
    process.env.GSTACK_CHROME,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter((p): p is string => Boolean(p))

  for (const bin of candidates) {
    try {
      accessSync(bin, constants.X_OK)
      return bin
    } catch {}
  }
  return null
}

function makePng(width: number, height: number, rgb: readonly [number, number, number]): Buffer {
  const crcTable = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    crcTable[n] = c >>> 0
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff
    for (let i = 0; i < buf.length; i += 1) {
      c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
    }
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(typeAndData), 0)
    return Buffer.concat([len, typeAndData, crc])
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // RGB

  const row = Buffer.alloc(1 + width * 3)
  row[0] = 0
  for (let x = 0; x < width; x += 1) {
    row[1 + x * 3] = rgb[0]
    row[2 + x * 3] = rgb[1]
    row[3 + x * 3] = rgb[2]
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  const idat = deflateSync(raw)
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))])
}

class CdpClient {
  private ws: WebSocket
  private nextId = 0
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  readonly errors: string[] = []

  constructor(ws: WebSocket) {
    this.ws = ws
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data)) as {
        id?: number
        method?: string
        params?: Record<string, unknown>
        result?: unknown
        error?: { message?: string }
      }
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id)
        if (!entry) return
        this.pending.delete(msg.id)
        if (msg.error) entry.reject(new Error(msg.error.message || 'CDP error'))
        else entry.resolve(msg.result)
        return
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        this.errors.push(JSON.stringify(msg.params))
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        this.errors.push(JSON.stringify(msg.params.args))
      }
    })
  }

  static async connect(wsUrl: string): Promise<CdpClient> {
    const ws = new WebSocket(wsUrl)
    await new Promise<void>((res, rej) => {
      ws.addEventListener('open', () => res(), { once: true })
      ws.addEventListener('error', () => rej(new Error('CDP WebSocket failed')), { once: true })
    })
    return new CdpClient(ws)
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = ++this.nextId
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async eval<T>(expression: string): Promise<T> {
    const res = await this.send<{
      result?: { value?: T }
      exceptionDetails?: { text?: string }
    }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (res.exceptionDetails) {
      throw new Error(`Page eval error: ${res.exceptionDetails.text ?? 'exception'}`)
    }
    return res.result?.value as T
  }

  async mouseDrag(x1: number, y1: number, x2: number, y2: number, steps = 5): Promise<void> {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1, button: 'none' })
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', clickCount: 1 })
    for (let i = 1; i <= steps; i += 1) {
      const x = x1 + ((x2 - x1) * i) / steps
      const y = y1 + ((y2 - y1) * i) / steps
      await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left' })
    }
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1 })
  }

  async mouseClick(x: number, y: number): Promise<void> {
    await this.mouseDrag(x, y, x, y, 0)
  }

  close(): void {
    try {
      this.ws.close()
    } catch {}
  }
}

async function launchHeadlessChrome(bin: string, url: string, userDataDir: string): Promise<{ proc: ChildProcess; port: number }> {
  const proc = spawn(
    bin,
    [
      '--headless=new',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      url,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  )

  const port = await new Promise<number>((resolvePort, rejectPort) => {
    let stderr = ''
    const timer = setTimeout(() => rejectPort(new Error(`Timed out waiting for Chrome DevTools port: ${stderr}`)), 15000)
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
      const match = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(stderr)
      if (match) {
        clearTimeout(timer)
        resolvePort(Number(match[1]))
      }
    })
    proc.once('exit', (code) => {
      clearTimeout(timer)
      rejectPort(new Error(`Chrome exited early (${code}): ${stderr}`))
    })
  })

  return { proc, port }
}

const chromeBin = findChrome()

test('gstack-annotate works end-to-end in headless Chrome (pan, zoom, theme preserve, pins, regions, export)', async (t) => {
  if (!chromeBin) {
    t.skip(`No Chrome binary found under ${homedir()} or system paths`)
    return
  }

  const workDir = mkdtempSync(join(tmpdir(), 'gstack-cdp-'))
  const profileDir = join(workDir, 'profile')
  let proc: ChildProcess | null = null
  let cdp: CdpClient | null = null

  try {
    const darkPng = join(workDir, 'popup-dark.png')
    const lightPng = join(workDir, 'popup-light.png')
    const htmlFrame = join(workDir, 'mockup.html')
    const pagePath = join(workDir, 'annotator.html')

    writeFileSync(darkPng, makePng(1200, 800, [18, 18, 22]))
    writeFileSync(lightPng, makePng(1200, 800, [242, 242, 245]))
    writeFileSync(
      htmlFrame,
      '<style>.card-body{color:rgb(12, 34, 56);--body-bg:#222;width:320px;height:180px}body{min-height:100vh}</style><div class="card-body" data-label="Body Row">Hello</div>',
    )

    const html = buildHtml(parseArgs(['--frame', `Popup=${darkPng}|${lightPng}`, '--frame', `Mockup=${htmlFrame}`]))
    writeFileSync(pagePath, html, 'utf8')

    const launched = await launchHeadlessChrome(chromeBin, pathToFileURL(pagePath).href, profileDir)
    proc = launched.proc

    // Wait briefly for target page to appear in /json/list
    let pageWs: string | null = null
    for (let i = 0; i < 20; i += 1) {
      const targets = (await fetch(`http://127.0.0.1:${launched.port}/json/list`).then((r) => r.json())) as Array<{
        type: string
        url: string
        webSocketDebuggerUrl?: string
      }>
      const page = targets.find((tgt) => tgt.type === 'page' && tgt.url.startsWith('file://'))
      if (page?.webSocketDebuggerUrl) {
        pageWs = page.webSocketDebuggerUrl
        break
      }
      await new Promise((r) => setTimeout(r, 100))
    }
    assert.ok(pageWs, 'Expected DevTools page target')

    cdp = await CdpClient.connect(pageWs)
    await cdp.send('Runtime.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 728, height: 600, deviceScaleFactor: 1, mobile: false })

    // Wait for initial image auto-fit zoom (< 1 for 1200x800 inside 728x475)
    await cdp.eval<void>(`new Promise((resolve) => {
      const check = () => {
        const z = parseFloat(getComputedStyle(document.querySelector('.canvas')).getPropertyValue('--z'));
        const img = document.querySelector('img[data-frame-id="0"][data-variant="dark"]');
        if (img && img.complete && z > 0 && z < 0.9) resolve();
        else setTimeout(check, 25);
      };
      check();
    })`)

    const initialState = await cdp.eval<{ z: number; tx: string; ty: string; text: string }>(`(() => {
      const cs = getComputedStyle(document.querySelector('.canvas'));
      return { z: parseFloat(cs.getPropertyValue('--z')), tx: cs.getPropertyValue('--tx').trim(), ty: cs.getPropertyValue('--ty').trim(), text: document.querySelector('#reset').textContent };
    })()`)
    assert.ok(initialState.z > 0.2 && initialState.z < 0.9, `Expected auto-fit zoom < 0.9, got ${initialState.z}`)

    // Step 1: Zoom in twice and pan via mouse drag
    await cdp.eval<void>(`document.querySelector('#plus').click(); document.querySelector('#plus').click();`)
    await cdp.mouseDrag(140, 140, 200, 175)

    const beforeToggle = await cdp.eval<{ z: number; tx: string; ty: string }>(`(() => {
      const cs = getComputedStyle(document.querySelector('.canvas'));
      return { z: parseFloat(cs.getPropertyValue('--z')), tx: cs.getPropertyValue('--tx').trim(), ty: cs.getPropertyValue('--ty').trim() };
    })()`)
    assert.ok(beforeToggle.z > initialState.z, 'Expected zoom to increase after clicking + twice')
    assert.notEqual(beforeToggle.tx, '0px', 'Expected horizontal pan offset after drag')

    // Step 2: Toggle Dark -> Light and confirm zoom & pan are preserved identically
    await cdp.eval<void>(`document.querySelector('#appearance').click()`)
    await cdp.eval<void>(`new Promise((resolve) => {
      const check = () => {
        const light = document.querySelector('img[data-frame-id="0"][data-variant="light"]');
        if (light && !light.hidden && light.complete) resolve();
        else setTimeout(check, 20);
      };
      check();
    })`)

    const afterToggle = await cdp.eval<{ z: number; tx: string; ty: string; darkHidden: boolean; lightHidden: boolean }>(`(() => {
      const cs = getComputedStyle(document.querySelector('.canvas'));
      return {
        z: parseFloat(cs.getPropertyValue('--z')),
        tx: cs.getPropertyValue('--tx').trim(),
        ty: cs.getPropertyValue('--ty').trim(),
        darkHidden: document.querySelector('img[data-frame-id="0"][data-variant="dark"]').hidden,
        lightHidden: document.querySelector('img[data-frame-id="0"][data-variant="light"]').hidden,
      };
    })()`)
    assert.equal(afterToggle.darkHidden, true)
    assert.equal(afterToggle.lightHidden, false)
    assert.equal(afterToggle.z, beforeToggle.z)
    assert.equal(afterToggle.tx, beforeToggle.tx)
    assert.equal(afterToggle.ty, beforeToggle.ty)

    // Step 3: Enter Comment mode and click to place Pin 1
    await cdp.eval<void>(`document.querySelector('#comment').click()`)
    const artCenter = await cdp.eval<{ x: number; y: number }>(`(() => {
      const r = document.querySelector('#stage-surface').getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`)
    await cdp.mouseClick(artCenter.x, artCenter.y)
    await cdp.eval<void>(`(() => {
      const aside = document.querySelector('aside');
      if (aside.hidden) throw new Error('Popover did not open after click');
      const ta = aside.querySelector('textarea');
      ta.value = 'Check spacing';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#save').click();
    })()`)

    const afterPin1 = await cdp.eval<{ pins: number; copyText: string; disabled: boolean }>(`({
      pins: document.querySelectorAll('button.pin').length,
      copyText: document.querySelector('#copy').textContent,
      disabled: document.querySelector('#copy').disabled,
    })`)
    assert.equal(afterPin1.pins, 1)
    assert.equal(afterPin1.copyText, 'Copy · 1')
    assert.equal(afterPin1.disabled, false)

    // Step 4: Switch to Frame 1 (Mockup HTML), verify .card-body style & add Region note
    await cdp.eval<void>(`(() => {
      const sel = document.querySelector('#frame');
      sel.value = '1';
      sel.dispatchEvent(new Event('change'));
    })()`)
    await new Promise((r) => setTimeout(r, 80))

    const shadowColor = await cdp.eval<string>(`(() => {
      const el = document.querySelector('#stage-content').shadowRoot.querySelector('.card-body');
      return getComputedStyle(el).color;
    })()`)
    assert.equal(shadowColor, 'rgb(12, 34, 56)')

    const boxRect = await cdp.eval<{ x1: number; y1: number; x2: number; y2: number }>(`(() => {
      const r = document.querySelector('#stage-surface').getBoundingClientRect();
      return {
        x1: Math.round(r.left + 25),
        y1: Math.round(r.top + 25),
        x2: Math.round(r.left + 105),
        y2: Math.round(r.top + 85),
      };
    })()`)
    await cdp.mouseDrag(boxRect.x1, boxRect.y1, boxRect.x2, boxRect.y2)
    await cdp.eval<void>(`(() => {
      const aside = document.querySelector('aside');
      if (aside.hidden) throw new Error('Popover did not open after region drag');
      const ta = aside.querySelector('textarea');
      ta.value = 'Tighten box';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#save').click();
    })()`)

    const afterRegion = await cdp.eval<{ boxes: number; copyText: string }>(`({
      boxes: document.querySelectorAll('button.box').length,
      copyText: document.querySelector('#copy').textContent,
    })`)
    assert.equal(afterRegion.boxes, 1)
    assert.equal(afterRegion.copyText, 'Copy · 2')

    // Step 5: Verify Copy Markdown carries per-frame dimensions accurately
    const exportedMd = await cdp.eval<string>(`(() => {
      let captured = '';
      document.execCommand = (cmd) => {
        if (cmd === 'copy') {
          captured = document.activeElement?.value || '';
          return true;
        }
        return false;
      };
      document.querySelector('#copy').click();
      return captured;
    })()`)
    assert.match(exportedMd, /^### UI Feedback \(2 annotations\)/)
    assert.match(exportedMd, /#### Frame: Popup \(1200×800\)/)
    assert.match(exportedMd, /#### Frame: Mockup \(\d+×\d+\)/)
    assert.match(exportedMd, /Region \d+,\d+ → \d+,\d+/)

    // Step 6: Switch back to Frame 0 (Popup) and confirm image & pin remain attached
    await cdp.eval<void>(`(() => {
      const sel = document.querySelector('#frame');
      sel.value = '0';
      sel.dispatchEvent(new Event('change'));
    })()`)
    await new Promise((r) => setTimeout(r, 80))

    const backToPopup = await cdp.eval<{ connected: boolean; lightVisible: boolean; pins: number }>(`(() => {
      const light = document.querySelector('img[data-frame-id="0"][data-variant="light"]');
      return {
        connected: Boolean(light && light.isConnected),
        lightVisible: Boolean(light && !light.hidden),
        pins: document.querySelectorAll('button.pin').length,
      };
    })()`)
    assert.equal(backToPopup.connected, true)
    assert.equal(backToPopup.lightVisible, true)
    assert.equal(backToPopup.pins, 1)
    assert.deepEqual(cdp.errors, [])
  } finally {
    if (cdp) cdp.close()
    if (proc && !proc.killed) proc.kill('SIGKILL')
    rmSync(workDir, { recursive: true, force: true })
  }
})
