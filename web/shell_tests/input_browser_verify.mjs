// Real Chrome Phase 3 input verification. Requires the repository-root HTTP
// server on 127.0.0.1:8000. Run from web/:
//   env -u LD_LIBRARY_PATH node shell_tests/input_browser_verify.mjs
// Test-only instrumentation captures the opaque Wasm handle for exact snapshot
// assertions and bounded stepping. All button/serial input uses real DOM events.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import assert from 'node:assert/strict';

const profile = `/tmp/blood-input-cdp-${process.pid}`;
const downloadDir = `/tmp/blood-input-download-${process.pid}`;
const chrome = spawn('google-chrome-stable', [
  '--headless=new', '--disable-gpu', '--no-sandbox',
  '--remote-debugging-port=9223', `--user-data-dir=${profile}`,
  '--window-size=1440,1000', '--force-device-scale-factor=1',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let ws;
let nextId = 0;
const pending = new Map();
const checks = [];
const exceptions = [];
function record(name, ok, detail) { checks.push({ name, ok, detail }); }
function call(method, params = {}) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const response = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails));
  return response.result.value;
}
async function waitFor(fn, label, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { if (await fn()) return; } catch { /* navigation can destroy a context */ }
    await sleep(50);
  }
  throw new Error('timeout: ' + label);
}
const part = (snap, kind) => snap.parts.find((p) => p.kind === kind);
const pin = (snap, id) => snap.pins.find((p) => p.id === id);
async function snap() { return evaluate('window.__testSnap()'); }
async function step(budget = 100) {
  await evaluate(`window.__testStep(${budget})`);
}
async function stepUntil(predicate, label) {
  for (let i = 0; i < 1000; i++) {
    const current = await snap();
    if (predicate(current)) return current;
    await step(100);
  }
  throw new Error('step timeout: ' + label);
}
async function refreshUi() {
  // One real Step click both preserves the UI's one-instruction semantics and
  // asks the host to render the state produced by the bounded test stepping.
  await evaluate(`document.getElementById('btn-step').click(); true`);
}
async function canvasPoint(x, y) {
  return evaluate(`(() => {
    const c = document.getElementById('board-canvas');
    c.scrollIntoView({ block: 'center' });
    const r = c.getBoundingClientRect();
    return { x: r.left + ${x} * r.width / 960, y: r.top + ${y} * r.height / 540 };
  })()`);
}
async function mouse(type, point) {
  await call('Input.dispatchMouseEvent', {
    type, x: point.x, y: point.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1,
  });
}
async function key(type, keyName = ' ') {
  const enter = keyName === 'Enter';
  const code = enter ? 13 : 32;
  await call('Input.dispatchKeyEvent', {
    type, key: keyName, code: enter ? 'Enter' : 'Space',
    windowsVirtualKeyCode: code, nativeVirtualKeyCode: code,
  });
}

function withIllegalEntry(input) {
  const bytes = Buffer.from(input);
  const entry = bytes.readUInt32LE(24);
  const phoff = bytes.readUInt32LE(28);
  const phentsize = bytes.readUInt16LE(42);
  const phnum = bytes.readUInt16LE(44);
  for (let i = 0; i < phnum; i++) {
    const base = phoff + i * phentsize;
    if (bytes.readUInt32LE(base) !== 1) continue;
    const offset = bytes.readUInt32LE(base + 4);
    const vaddr = bytes.readUInt32LE(base + 8);
    const fileSize = bytes.readUInt32LE(base + 16);
    if (entry >= vaddr && entry + 4 <= vaddr + fileSize) {
      bytes.writeUInt32LE(0xffffffff, offset + entry - vaddr);
      return bytes;
    }
  }
  throw new Error('ELF entry is not in a file-backed PT_LOAD segment');
}

async function rawLoadFirmware(bytes) {
  const data = JSON.stringify(Array.from(bytes));
  return evaluate(`(() => {
    const e = window.__bloodTestExports;
    const h = window.__bloodTestHandle;
    const bytes = new Uint8Array(${data});
    const ptr = e.blood_alloc(bytes.length, 16) >>> 0;
    try {
      new Uint8Array(e.memory.buffer).set(bytes, ptr);
      return Number(e.wb_load_firmware(h, ptr, bytes.length));
    } finally { e.blood_free(ptr, bytes.length); }
  })()`);
}

async function rawUartRx(bytes) {
  const data = JSON.stringify(Array.from(bytes));
  return evaluate(`(() => {
    const e = window.__bloodTestExports;
    const h = window.__bloodTestHandle;
    const bytes = new Uint8Array(${data});
    const ptr = e.blood_alloc(bytes.length, 16) >>> 0;
    try {
      new Uint8Array(e.memory.buffer).set(bytes, ptr);
      return Number(e.wb_uart_rx(h, ptr, bytes.length));
    } finally { e.blood_free(ptr, bytes.length); }
  })()`);
}

async function resolveDeferred(suffix, key, status = 200) {
  return evaluate(`(() => {
    const index = window.__pendingFetches.findIndex((p) => p.url.endsWith(${JSON.stringify(suffix)}));
    if (index < 0) return false;
    const [pending] = window.__pendingFetches.splice(index, 1);
    const body = ${JSON.stringify(key)} === null ? 'failed' : window.__fw[${JSON.stringify(key)}].slice(0);
    pending.resolve(new Response(body, { status: ${status} }));
    return true;
  })()`);
}

async function exportDiagramText() {
  return evaluate(`(() => {
    const e = window.__bloodTestExports;
    const h = window.__bloodTestHandle;
    const needed = e.wb_export_diagram(h, 0, 0);
    if (needed >= 0n) throw new Error('diagram export failed: ' + needed);
    const size = Number(-needed);
    const ptr = e.blood_alloc(size, 16) >>> 0;
    try {
      const written = e.wb_export_diagram(h, ptr, size);
      if (written !== BigInt(size)) throw new Error('diagram export write failed');
      return new TextDecoder().decode(new Uint8Array(e.memory.buffer).subarray(ptr, ptr + size));
    } finally { e.blood_free(ptr, size); }
  })()`);
}

async function selectDeferredDiagram(name, text) {
  return evaluate(`(() => {
    const file = new File([${JSON.stringify(text)}], ${JSON.stringify(name)}, { type: 'application/json' });
    file.__deferredBody = new TextEncoder().encode(${JSON.stringify(text)}).buffer;
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const input = document.getElementById('diagram-file');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
}

async function resolveDeferredDiagram(name) {
  return evaluate(`(() => {
    const index = window.__pendingDiagramReads.findIndex((p) => p.name === ${JSON.stringify(name)});
    if (index < 0) return false;
    const [pending] = window.__pendingDiagramReads.splice(index, 1);
    pending.resolve(pending.body.slice(0));
    return true;
  })()`);
}

try {
  fs.mkdirSync(downloadDir, { recursive: true });
  await waitFor(async () => {
    try { return (await fetch('http://127.0.0.1:9223/json/version')).ok; } catch { return false; }
  }, 'Chrome DevTools endpoint');
  const targets = await (await fetch('http://127.0.0.1:9223/json')).json();
  const page = targets.find((t) => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params);
    if (!message.id || !pending.has(message.id)) return;
    const handlers = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) handlers.reject(new Error(JSON.stringify(message.error)));
    else handlers.resolve(message.result);
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  await call('Page.enable');
  await call('Runtime.enable');
  await call('DOM.enable');
  await call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const original = WebAssembly.instantiate;
    WebAssembly.instantiate = async (...args) => {
      const result = await original(...args);
      const target = result.instance.exports;
      window.__bloodTestExports = target;
      // Wasm export properties are non-configurable, so a Proxy cannot wrap
      // wb_new. A plain test-only copy avoids that proxy invariant.
      const wrapped = Object.create(null);
      for (const key of Object.getOwnPropertyNames(target)) wrapped[key] = target[key];
      window.__bloodTestAppExports = wrapped;
      wrapped.wb_new = (...a) => {
        const h = target.wb_new(...a);
        window.__bloodTestHandle = h;
        return h;
      };
      return { module: result.module, instance: { exports: wrapped } };
    };
  })();` });
  await call('Page.navigate', { url: 'http://127.0.0.1:8000/web/public/index.html' });
  await waitFor(() => evaluate(`document.getElementById('mode-banner')?.textContent.includes('LIVE') && !!window.__bloodTestHandle`), 'live instrumented Wasm boot');
  await evaluate(`(() => {
    const e = window.__bloodTestExports;
    window.__testSnap = () => {
      const h = window.__bloodTestHandle;
      const needed = e.wb_snapshot_json(h, 0n, 0n, 0, 0);
      if (needed >= 0n) throw new Error('snapshot size query failed: ' + needed);
      const size = Number(-needed);
      const ptr = e.blood_alloc(size, 16) >>> 0;
      try {
        const written = e.wb_snapshot_json(h, 0n, 0n, ptr, size);
        if (written !== BigInt(size)) throw new Error('snapshot write failed');
        const bytes = new Uint8Array(e.memory.buffer).subarray(ptr, ptr + size);
        return JSON.parse(new TextDecoder().decode(bytes));
      } finally { e.blood_free(ptr, size); }
    };
    window.__testStep = (budget) => { e.wb_step(window.__bloodTestHandle, BigInt(budget)); return true; };
    document.getElementById('board-canvas').addEventListener('pointerdown', (ev) => {
      window.__lastPointerId = ev.pointerId;
    });
    return true;
  })()`);

  await evaluate(`document.getElementById('btn-input-example').click(); true`);
  await waitFor(() => evaluate(`document.getElementById('firmware-status').textContent.includes('input/firmware.elf') && document.getElementById('firmware-status').textContent.includes('ready')`), 'input firmware loaded');
  await waitFor(() => evaluate(`document.getElementById('run-status').textContent === 'paused'`), 'input demo paused');
  let current = await stepUntil((s) => s.uart === 'PHASE3 INPUT\n' && pin(s, 'gpio2').drive === 'low', 'greeting and released LOW');
  await refreshUi();
  record('input demo loads real firmware paused', current.run.status === 'paused' && part(current, 'button').pressed === false && pin(current, 'gpio4').input_level === true,
    { status: current.run.status, uart: current.uart, parts: current.parts.length, wires: current.wires.length });
  assert.equal(part(current, 'led').brightness, 0);

  // Real pointer hold: input changes while paused, LED changes only after steps.
  const point = await canvasPoint(500, 340);
  await mouse('mousePressed', point);
  await waitFor(async () => part(await snap(), 'button').pressed, 'pointer button down');
  const pressed = await snap();
  record('pointer press changes only pressed/input while paused',
    pin(pressed, 'gpio4').input_level === false && part(pressed, 'led').brightness === 0 && pin(pressed, 'gpio2').drive === 'low',
    { pressed: part(pressed, 'button').pressed, input: pin(pressed, 'gpio4').input_level, brightness: part(pressed, 'led').brightness });
  current = await stepUntil((s) => pin(s, 'gpio2').drive === 'high', 'pointer pressed LED HIGH');
  await refreshUi();
  record('firmware stepping drives LED on after pointer press', part(current, 'led').brightness === 295,
    { brightness: part(current, 'led').brightness, drive: pin(current, 'gpio2').drive });
  await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }).then((result) => {
    fs.writeFileSync('/tmp/blood-input-pressed.png', Buffer.from(result.data, 'base64'));
  });

  // Real serial form submit: no local echo before execution, echo after steps.
  const oldUart = current.uart;
  await evaluate(`(() => {
    document.getElementById('serial-input').value = 'AZ';
    document.getElementById('serial-form').requestSubmit();
    return true;
  })()`);
  const notEchoed = await snap();
  const domNotEchoed = await evaluate(`document.getElementById('uart-console').textContent`);
  record('serial form has no host-side local echo', notEchoed.uart === oldUart && domNotEchoed === oldUart,
    { before: oldUart, snapshot: notEchoed.uart, dom: domNotEchoed });
  current = await stepUntil((s) => s.uart === oldUart + 'AZ', 'serial firmware echo');
  await refreshUi();
  const domEchoed = await evaluate(`document.getElementById('uart-console').textContent`);
  record('serial bytes appear only after firmware execution', current.uart === 'PHASE3 INPUT\nAZ' && domEchoed === current.uart,
    { snapshot: current.uart, dom: domEchoed });

  await mouse('mouseReleased', point);
  await waitFor(async () => !part(await snap(), 'button').pressed, 'pointer button up');
  const released = await snap();
  record('pointer release leaves LED unchanged until stepping',
    pin(released, 'gpio4').input_level === true && part(released, 'led').brightness === 295,
    { input: pin(released, 'gpio4').input_level, brightness: part(released, 'led').brightness });
  current = await stepUntil((s) => pin(s, 'gpio2').drive === 'low', 'pointer released LED LOW');
  await refreshUi();
  record('firmware stepping drives LED off after pointer release', part(current, 'led').brightness === 0,
    { brightness: part(current, 'led').brightness });

  // Keyboard press/release and blur release use the same Blood selection.
  await evaluate(`document.getElementById('board-canvas').focus(); true`);
  await key('keyDown');
  await waitFor(async () => part(await snap(), 'button').pressed, 'keyboard button down');
  const keyboardPressed = await snap();
  await key('keyUp');
  await waitFor(async () => !part(await snap(), 'button').pressed, 'keyboard button up');
  record('keyboard Space presses and releases selected button',
    keyboardPressed.pins.find((p) => p.id === 'gpio4').input_level === false && part(await snap(), 'button').pressed === false,
    { pressedSnapshot: keyboardPressed.parts.find((p) => p.kind === 'button').pressed });

  await key('keyDown');
  await waitFor(async () => part(await snap(), 'button').pressed, 'keyboard held before blur');
  await evaluate(`document.getElementById('board-canvas').blur(); true`);
  await waitFor(async () => !part(await snap(), 'button').pressed, 'keyboard blur release');
  record('canvas blur releases keyboard button', true, 'released');

  // Exercise pointercancel, lostpointercapture, and window blur with a real hold.
  const releaseResults = {};
  for (const kind of ['pointercancel', 'lostpointercapture', 'window-blur']) {
    const p = await canvasPoint(500, 340);
    await mouse('mousePressed', p);
    await waitFor(async () => part(await snap(), 'button').pressed, kind + ' held');
    if (kind === 'window-blur') {
      await evaluate(`window.dispatchEvent(new Event('blur')); true`);
    } else {
      await evaluate(`document.getElementById('board-canvas').dispatchEvent(new PointerEvent('${kind}', { pointerId: window.__lastPointerId, bubbles: true })); true`);
    }
    await waitFor(async () => !part(await snap(), 'button').pressed, kind + ' release');
    releaseResults[kind] = true;
    await mouse('mouseReleased', p);
  }
  record('pointer cancel, capture loss, and window blur all release', Object.keys(releaseResults).length === 3, releaseResults);

  // Button-containing export is rejected in the UI and downloads nothing.
  await evaluate(`document.getElementById('btn-export-diagram').click(); true`);
  await sleep(250);
  const exportDiagnostics = await evaluate(`document.getElementById('diagnostics').textContent`);
  const downloads = fs.readdirSync(downloadDir).filter((name) => name.endsWith('.json'));
  record('button diagram export fails explicitly without download',
    exportDiagnostics.includes('not supported by this export subset') && downloads.length === 0,
    { diagnostics: exportDiagnostics, downloads });

  // Pointer + Space + Enter are independent owners. A failed UI firmware load
  // must not clear either Blood's or the host's ownership bookkeeping.
  await mouse('mousePressed', point);
  await waitFor(async () => part(await snap(), 'button').pressed, 'multi-source pointer down');
  await evaluate(`document.getElementById('board-canvas').focus(); true`);
  await key('keyDown', ' ');
  await key('keyDown', 'Enter');
  await evaluate(`(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array([0])], 'bad.elf', { type: 'application/octet-stream' }));
    const input = document.getElementById('firmware-file');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await waitFor(() => evaluate(`document.getElementById('firmware-status').textContent.includes('bad.elf') && document.getElementById('firmware-status').textContent.includes('FAILED')`), 'failed firmware load');
  const heldAfterFailedLoad = part(await snap(), 'button').pressed;
  await mouse('mouseReleased', point);
  const heldAfterPointerRelease = part(await snap(), 'button').pressed;
  await key('keyUp', ' ');
  const heldAfterSpaceRelease = part(await snap(), 'button').pressed;
  await key('keyUp', 'Enter');
  await waitFor(async () => !part(await snap(), 'button').pressed, 'last multi-source release');
  record('failed load preserves pointer+Space+Enter ownership until last release',
    heldAfterFailedLoad && heldAfterPointerRelease && heldAfterSpaceRelease && !part(await snap(), 'button').pressed,
    { heldAfterFailedLoad, heldAfterPointerRelease, heldAfterSpaceRelease });

  // Inject non-UTF-8 bytes through the raw host boundary, then verify both the
  // exact Blood byte snapshot and the lossy text rendered by the real UI.
  const binary = [0x00, 0x41, 0x80, 0xff];
  const binaryStart = (await snap()).uart_bytes.length;
  assert.equal(await rawUartRx(binary), 0);
  assert.equal((await snap()).uart_bytes.length, binaryStart);
  current = await stepUntil((s) => s.uart_bytes.length === binaryStart + binary.length, 'browser binary UART echo');
  await refreshUi();
  current = await snap();
  const binarySuffix = current.uart_bytes.slice(-binary.length);
  const binaryDom = await evaluate(`document.getElementById('uart-console').textContent`);
  record('binary UART preserves exact bytes and renders lossy text',
    JSON.stringify(binarySuffix) === JSON.stringify(binary) && current.uart.includes('PHASE3 INPUT') &&
      !current.uart.includes('not valid utf-8') && binaryDom === current.uart,
    { binarySuffix, uart: current.uart, domMatches: binaryDom === current.uart });

  // Cache real firmware before replacing fetch with manually resolved promises.
  await evaluate(`(async () => {
    window.__realFetch = window.fetch.bind(window);
    window.__fw = {};
    for (const [key, url] of [
      ['c3Demo', '../../build/c3/firmware.elf'],
      ['c3Input', '../../build/c3/input/firmware.elf'],
      ['c6Demo', '../../build/c6/firmware.elf'],
      ['c6Input', '../../build/c6/input/firmware.elf'],
    ]) {
      const response = await window.__realFetch(url);
      if (!response.ok) throw new Error('cache fetch failed: ' + url);
      window.__fw[key] = await response.arrayBuffer();
    }
    window.__fw.bad = new Uint8Array([0]).buffer;
    return true;
  })()`);
  await evaluate(`(() => {
    window.__pendingFetches = [];
    window.fetch = (input) => new Promise((resolve, reject) => {
      window.__pendingFetches.push({ url: String(input), resolve, reject });
    });
    return true;
  })()`);

  // Complete an older demo request after a newer input request. The late demo
  // completion must be discarded without replacing the input machine/status.
  await evaluate(`document.getElementById('btn-demo-firmware').click(); true`);
  await waitFor(() => evaluate('window.__pendingFetches.length === 1'), 'deferred demo request');
  await evaluate(`document.getElementById('btn-input-example').click(); true`);
  await waitFor(() => evaluate('window.__pendingFetches.length === 2'), 'deferred input request');
  assert.ok(await resolveDeferred('/c3/input/firmware.elf', 'c3Input'));
  await waitFor(() => evaluate(`document.getElementById('firmware-status').textContent.includes('build/c3/input/firmware.elf') && document.getElementById('firmware-status').textContent.includes('ready')`), 'newer input completion');
  assert.ok(await resolveDeferred('/c3/firmware.elf', 'c3Demo'));
  await sleep(300);
  const orderedStatus = await evaluate(`document.getElementById('firmware-status').textContent`);
  const orderedLog = await evaluate(`document.getElementById('event-log').textContent`);
  current = await snap();
  record('out-of-order firmware completion cannot overwrite newer load',
    orderedStatus.includes('build/c3/input/firmware.elf') && orderedStatus.includes('ready') &&
      orderedLog.includes('discard stale firmware build/c3/firmware.elf') && !!part(current, 'button'),
    { status: orderedStatus, staleDiscarded: orderedLog.includes('discard stale firmware build/c3/firmware.elf') });

  // A replacement input-demo HTTP failure must not commit its scene or stop the
  // old firmware, even while a Button source is held.
  await evaluate(`document.getElementById('btn-run').click(); true`);
  await waitFor(async () => (await snap()).run.status === 'running', 'old input demo running before HTTP failure');
  await mouse('mousePressed', point);
  await waitFor(async () => part(await snap(), 'button').pressed, 'held before input HTTP failure');
  const beforeHttpFailure = await snap();
  await evaluate(`document.getElementById('btn-input-example').click(); true`);
  await waitFor(() => evaluate('window.__pendingFetches.length === 1'), 'replacement input HTTP request');
  assert.ok(await resolveDeferred('/c3/input/firmware.elf', null, 500));
  await waitFor(() => evaluate(`document.getElementById('firmware-status').textContent.includes('input demo fetch failed')`), 'input HTTP failure status');
  await sleep(250);
  const afterHttpFailure = await snap();
  const httpHeld = part(afterHttpFailure, 'button').pressed;
  await mouse('mouseReleased', point);
  await evaluate(`document.getElementById('btn-pause').click(); true`);
  record('input demo HTTP failure preserves old scene firmware run and sources',
    afterHttpFailure.parts.length === beforeHttpFailure.parts.length &&
      afterHttpFailure.wires.length === beforeHttpFailure.wires.length && httpHeld &&
      afterHttpFailure.run.status === 'running' && afterHttpFailure.run.instructions > beforeHttpFailure.run.instructions,
    { before: beforeHttpFailure.run.instructions, after: afterHttpFailure.run.instructions, httpHeld, status: afterHttpFailure.run.status });

  // A fetched but invalid ELF exercises the Blood-side combined-load failure.
  await evaluate(`document.getElementById('btn-run').click(); true`);
  await waitFor(async () => (await snap()).run.status === 'running', 'old input demo running before ELF failure');
  await mouse('mousePressed', point);
  await waitFor(async () => part(await snap(), 'button').pressed, 'held before input ELF failure');
  const beforeElfFailure = await snap();
  await evaluate(`document.getElementById('btn-input-example').click(); true`);
  await waitFor(() => evaluate('window.__pendingFetches.length === 1'), 'replacement invalid ELF request');
  assert.ok(await resolveDeferred('/c3/input/firmware.elf', 'bad'));
  await waitFor(() => evaluate(`document.getElementById('firmware-status').textContent.includes('FAILED (rc=2)')`), 'combined ELF failure status');
  await sleep(250);
  const afterElfFailure = await snap();
  const elfHeld = part(afterElfFailure, 'button').pressed;
  await mouse('mouseReleased', point);
  await evaluate(`document.getElementById('btn-pause').click(); true`);
  record('input demo ELF failure is transactional across scene firmware and sources',
    afterElfFailure.parts.length === beforeElfFailure.parts.length &&
      afterElfFailure.wires.length === beforeElfFailure.wires.length && elfHeld &&
      afterElfFailure.run.status === 'running' && afterElfFailure.run.instructions > beforeElfFailure.run.instructions,
    { before: beforeElfFailure.run.instructions, after: afterElfFailure.run.instructions, elfHeld, status: afterElfFailure.run.status });

  // Patch only the ELF entry instruction to an illegal word. The first run
  // frame must latch a structured failure and cancel its own animation loop.
  await evaluate(`(() => {
    const app = window.__bloodTestAppExports;
    const originalStep = app.wb_step;
    const originalRunning = app.wb_set_running;
    window.__fatalStepCount = 0;
    window.__runWrites = [];
    app.wb_step = (...args) => { window.__fatalStepCount += 1; return originalStep(...args); };
    app.wb_set_running = (...args) => { window.__runWrites.push(String(args[1])); return originalRunning(...args); };
    return true;
  })()`);
  const fatalElf = withIllegalEntry(fs.readFileSync('../build/c3/firmware.elf'));
  assert.equal(await rawLoadFirmware(fatalElf), 0);
  await evaluate(`document.getElementById('btn-run').click(); true`);
  await waitFor(async () => (await snap()).run.failure !== null, 'fatal run failure');
  await sleep(300);
  const fatalSnapshot = await snap();
  const stoppedSteps = await evaluate('window.__fatalStepCount');
  await sleep(300);
  const laterSteps = await evaluate('window.__fatalStepCount');
  await evaluate(`document.getElementById('btn-run').click(); true`);
  await sleep(150);
  const blockedSteps = await evaluate('window.__fatalStepCount');
  const runWrites = await evaluate('window.__runWrites');
  record('fatal failure stops animation frames and blocks another run',
    fatalSnapshot.run.status === 'failed' && fatalSnapshot.run.running === false &&
      typeof fatalSnapshot.run.failure.kind === 'string' && fatalSnapshot.run.failure.kind.length > 0 &&
      typeof fatalSnapshot.run.failure.pc === 'number' && typeof fatalSnapshot.run.failure.detail === 'string' &&
      stoppedSteps === laterSteps && laterSteps === blockedSteps && runWrites[runWrites.length - 1] === '0',
    { status: fatalSnapshot.run.status, failure: fatalSnapshot.run.failure, stoppedSteps, laterSteps, blockedSteps, runWrites });

  // Replace the whole session while an old C3 request is pending. Complete the
  // new C6 request first, then the old C3 request; handle+generation tokens
  // must reject the old completion and the new session must remain healthy.
  await evaluate(`document.getElementById('btn-demo-firmware').click(); true`);
  await waitFor(() => evaluate('window.__pendingFetches.length === 1'), 'old-session deferred request');
  const oldHandle = await evaluate('String(window.__bloodTestHandle)');
  await evaluate(`(() => {
    const select = document.getElementById('chip-select');
    select.value = 'esp32-c6';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await waitFor(async () => evaluate('window.__pendingFetches.length === 2') && await evaluate('String(window.__bloodTestHandle)') !== oldHandle, 'replacement session and request');
  assert.ok(await resolveDeferred('/c6/firmware.elf', 'c6Demo'));
  await waitFor(async () => (await snap()).chip === 'esp32-c6' && evaluate(`document.getElementById('firmware-status').textContent.includes('build/c6/firmware.elf') && document.getElementById('firmware-status').textContent.includes('ready')`), 'replacement C6 completion');
  await evaluate(`document.getElementById('btn-pause').click(); true`);
  const newHandle = await evaluate('String(window.__bloodTestHandle)');
  const logBeforeOldCompletion = await evaluate(`document.getElementById('event-log').textContent`);
  assert.ok(await resolveDeferred('/c3/firmware.elf', 'c3Demo'));
  await sleep(300);
  const replacementStatus = await evaluate(`document.getElementById('firmware-status').textContent`);
  const logAfterOldCompletion = await evaluate(`document.getElementById('event-log').textContent`);
  current = await snap();
  const finalHandle = await evaluate('String(window.__bloodTestHandle)');
  record('stale completion cannot overwrite a replacement session',
    replacementStatus.includes('build/c6/firmware.elf') && replacementStatus.includes('ready') &&
      current.chip === 'esp32-c6' && current.run.failure === null && finalHandle === newHandle && newHandle !== oldHandle &&
      logAfterOldCompletion !== logBeforeOldCompletion && logAfterOldCompletion.includes('discard stale firmware build/c3/firmware.elf'),
    { status: replacementStatus, chip: current.chip, oldHandle, newHandle, finalHandle });
  // Defer diagram File.arrayBuffer() reads independently of firmware fetch.
  const diagramText = fs.readFileSync('shell_tests/fixtures/diagram_blinky.json', 'utf8');
  await evaluate(`(() => {
    window.__pendingDiagramReads = [];
    window.__originalFileArrayBuffer = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      if (this.name.startsWith('delayed-')) {
        return new Promise((resolve, reject) => {
          window.__pendingDiagramReads.push({ name: this.name, body: this.__deferredBody, resolve, reject });
        });
      }
      return window.__originalFileArrayBuffer.call(this);
    };
    return true;
  })()`);

  // An older diagram read must not import into a newer input-demo scene.
  await selectDeferredDiagram('delayed-old.json', diagramText);
  await waitFor(() => evaluate('window.__pendingDiagramReads.length === 1'), 'old diagram read pending');
  await evaluate(`document.getElementById('btn-input-example').click(); true`);
  await waitFor(() => evaluate('window.__pendingFetches.length === 1'), 'newer C6 input request');
  assert.ok(await resolveDeferred('/c6/input/firmware.elf', 'c6Input'));
  await waitFor(async () => !!part(await snap(), 'button') && evaluate(`document.getElementById('firmware-status').textContent.includes('build/c6/input/firmware.elf') && document.getElementById('firmware-status').textContent.includes('ready')`), 'newer C6 input scene');
  assert.ok(await resolveDeferredDiagram('delayed-old.json'));
  await sleep(250);
  current = await snap();
  const oldDiagramLog = await evaluate(`document.getElementById('event-log').textContent`);
  const oldDiagramStatus = await evaluate(`document.getElementById('firmware-status').textContent`);
  const oldDiagramInputCleared = await evaluate(`document.getElementById('diagram-file').files.length === 0 && document.getElementById('diagram-file').value === ''`);
  record('stale diagram read cannot overwrite a newer input demo',
    current.chip === 'esp32-c6' && !!part(current, 'button') && oldDiagramStatus.includes('ready') &&
      oldDiagramLog.includes('discard stale diagram delayed-old.json') && oldDiagramInputCleared,
    { chip: current.chip, status: oldDiagramStatus, staleDiscarded: oldDiagramLog.includes('discard stale diagram delayed-old.json'), oldDiagramInputCleared });

  // Ensure the old session has visible UART text, then replace the session
  // while another diagram read is pending. The new empty UART must clear DOM
  // immediately, and the old diagram must not import into the replacement.
  current = await stepUntil((s) => s.uart === 'PHASE3 INPUT\n', 'C6 UART before session replacement');
  await refreshUi();
  const oldUartDom = await evaluate(`document.getElementById('uart-console').textContent`);
  await selectDeferredDiagram('delayed-session.json', diagramText);
  await waitFor(() => evaluate('window.__pendingDiagramReads.length === 1'), 'session-old diagram read pending');
  const diagramOldHandle = await evaluate('String(window.__bloodTestHandle)');
  await evaluate(`(() => {
    const select = document.getElementById('chip-select');
    select.value = 'esp32-c3';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await waitFor(async () => (await snap()).chip === 'esp32-c3' && await evaluate('String(window.__bloodTestHandle)') !== diagramOldHandle, 'UART replacement session');
  const clearedSnapshot = await snap();
  const clearedDom = await evaluate(`document.getElementById('uart-console').textContent`);
  record('replacement session clears stale UART DOM immediately',
    oldUartDom.includes('PHASE3 INPUT') && clearedSnapshot.uart === '' && clearedDom === '',
    { oldUartDom, snapshotUart: clearedSnapshot.uart, clearedDom });
  assert.ok(await resolveDeferred('/c3/firmware.elf', 'c3Demo'));
  await waitFor(async () => (await snap()).chip === 'esp32-c3' && evaluate(`document.getElementById('firmware-status').textContent.includes('build/c3/firmware.elf') && document.getElementById('firmware-status').textContent.includes('ready')`), 'C3 replacement firmware');
  await evaluate(`document.getElementById('btn-pause').click(); true`);
  assert.ok(await resolveDeferredDiagram('delayed-session.json'));
  await sleep(250);
  current = await snap();
  const sessionDiagramLog = await evaluate(`document.getElementById('event-log').textContent`);
  const sessionDiagramStatus = await evaluate(`document.getElementById('firmware-status').textContent`);
  record('stale diagram read cannot overwrite a replacement session',
    current.chip === 'esp32-c3' && !part(current, 'button') && sessionDiagramStatus.includes('ready') &&
      sessionDiagramLog.includes('discard stale diagram delayed-session.json'),
    { chip: current.chip, status: sessionDiagramStatus, staleDiscarded: sessionDiagramLog.includes('discard stale diagram delayed-session.json') });

  // Two diagram reads complete in reverse order. The older red document must
  // not replace the newer blue document or clear its successful import state.
  const blueDiagram = diagramText.replace('"color": "red"', '"color": "blue"');
  await selectDeferredDiagram('delayed-a.json', diagramText);
  await selectDeferredDiagram('delayed-b.json', blueDiagram);
  await waitFor(() => evaluate('window.__pendingDiagramReads.length === 2'), 'two diagram reads pending');
  assert.ok(await resolveDeferredDiagram('delayed-b.json'));
  await waitFor(() => evaluate(`document.getElementById('event-log').textContent.includes('import-diagram delayed-b.json -> 0')`), 'newer blue diagram import');
  const blueExport = await exportDiagramText();
  assert.ok(await resolveDeferredDiagram('delayed-a.json'));
  await sleep(250);
  const afterOldDiagram = await exportDiagramText();
  const diagramOrderLog = await evaluate(`document.getElementById('event-log').textContent`);
  record('older diagram read cannot overwrite a newer diagram read',
    blueExport.includes('blue') && afterOldDiagram.includes('blue') && !afterOldDiagram.includes('red') &&
      diagramOrderLog.includes('discard stale diagram delayed-a.json'),
    { blueExport, afterOldDiagram, staleDiscarded: diagramOrderLog.includes('discard stale diagram delayed-a.json') });

  await evaluate('File.prototype.arrayBuffer = window.__originalFileArrayBuffer; window.fetch = window.__realFetch; true');

  record('no browser runtime exceptions', exceptions.length === 0, exceptions.length);
  const pass = checks.every((c) => c.ok);
  console.log(JSON.stringify({ pass, checks, screenshot: '/tmp/blood-input-pressed.png' }, null, 2));
  if (!pass) process.exitCode = 1;
} catch (error) {
  let debug = null;
  try {
    debug = await evaluate(`({
      banner: document.getElementById('mode-banner')?.textContent,
      firmware: document.getElementById('firmware-status')?.textContent,
      log: document.getElementById('event-log')?.textContent,
      hasExports: !!window.__bloodTestExports,
      hasHandle: !!window.__bloodTestHandle,
      instantiateSource: String(WebAssembly.instantiate).slice(0, 120)
    })`);
  } catch { /* page may be unavailable */ }
  console.error(JSON.stringify({ pass: false, error: String(error), checks, debug, exceptions }, null, 2));
  process.exitCode = 1;
} finally {
  if (ws) ws.close();
  chrome.kill('SIGTERM');
  await sleep(250);
  if (chrome.exitCode === null) chrome.kill('SIGKILL');
  fs.rmSync(profile, { recursive: true, force: true });
  fs.rmSync(downloadDir, { recursive: true, force: true });
}
