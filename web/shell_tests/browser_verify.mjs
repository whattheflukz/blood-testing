// Real-time Chrome verification of the actual workbench UI and built Wasm.
// Requires the repository-root HTTP server on 127.0.0.1:8000. Run from web/:
//   env -u LD_LIBRARY_PATH node shell_tests/browser_verify.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const profile = `/tmp/blood-cdp-${process.pid}`;
const downloadDir = `/tmp/blood-diagram-download-${process.pid}`;
const diagramFixture = new URL('./fixtures/diagram_blinky.json', import.meta.url).pathname;
const chrome = spawn('google-chrome-stable', [
  '--headless=new', '--disable-gpu', '--no-sandbox',
  '--remote-debugging-port=9222', `--user-data-dir=${profile}`,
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
const screenshots = {};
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
    try { if (await fn()) return; } catch { /* navigation can briefly destroy the context */ }
    await sleep(50);
  }
  throw new Error('timeout: ' + label);
}
async function capture(path) {
  const result = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path, Buffer.from(result.data, 'base64'));
}
const count = (text, needle) => text.split(needle).length - 1;

async function exportDownload() {
  const before = new Set(fs.readdirSync(downloadDir));
  await evaluate(`document.getElementById('btn-export-diagram').click(); true`);
  let downloaded = null;
  await waitFor(() => {
    const fresh = fs.readdirSync(downloadDir).filter((name) => name.endsWith('.json') && !before.has(name));
    if (fresh.length === 0) return false;
    downloaded = fresh[0];
    return true;
  }, 'diagram export download');
  const path = `${downloadDir}/${downloaded}`;
  const text = fs.readFileSync(path, 'utf8');
  fs.rmSync(path, { force: true });
  return text;
}

async function importDiagramFixture() {
  const doc = await call('DOM.getDocument', { depth: 0 });
  const input = await call('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#diagram-file' });
  if (!input.nodeId) throw new Error('diagram file input not found');
  await call('DOM.setFileInputFiles', { nodeId: input.nodeId, files: [diagramFixture] });
}

try {
  await waitFor(async () => {
    try { return (await fetch('http://127.0.0.1:9222/json/version')).ok; } catch { return false; }
  }, 'Chrome DevTools endpoint');
  const targets = await (await fetch('http://127.0.0.1:9222/json')).json();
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
  await call('Page.navigate', { url: 'http://127.0.0.1:8000/web/public/index.html' });
  await waitFor(async () => evaluate(`document.getElementById('mode-banner')?.textContent.includes('LIVE')`), 'live Wasm boot');
  record('live Wasm boot', true, await evaluate(`document.getElementById('mode-banner').textContent`));
  await waitFor(async () => evaluate(`document.getElementById('firmware-status')?.textContent.includes('ready')`), 'automatic demo firmware');
  record('demo firmware auto-loaded', true, await evaluate(`document.getElementById('firmware-status').textContent`));
  await waitFor(async () => evaluate(`document.getElementById('run-status')?.textContent === 'running'`), 'automatic run');
  record('blinky auto-starts', true, 'run status is running');

  const layout = await evaluate(`(() => {
    const editor = document.getElementById('editor-panel').getBoundingClientRect();
    const sim = document.getElementById('simulation-panel').getBoundingClientRect();
    const canvas = document.getElementById('board-canvas').getBoundingClientRect();
    return {
      editorLeft: editor.left, editorRight: editor.right, simLeft: sim.left,
      canvasWidth: canvas.width, canvasHeight: canvas.height,
      codeLines: document.querySelectorAll('.code-line').length,
      consoleHeight: document.getElementById('console-panel').getBoundingClientRect().height
    };
  })()`);
  record('Wokwi-inspired split layout', layout.editorRight <= layout.simLeft && layout.codeLines >= 20, layout);
  record('large simulation and serial console', layout.canvasWidth >= 500 && layout.canvasHeight >= 300 && layout.consoleHeight >= 120, layout);

  // Blood's example places the LED body center at (710,140). Sample the dome
  // and a nearby halo pixel; these are canvas pixels, not simulated state.
  const sampleExpression = `(() => {
    const ctx = document.getElementById('board-canvas').getContext('2d');
    const pixel = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data);
    return {
      status: document.getElementById('run-status').textContent,
      uart: document.getElementById('uart-console').textContent,
      instructions: Number(document.getElementById('status-instructions').textContent),
      events: document.getElementById('gpio-events').textContent,
      center: pixel(710, 140),
      glow: pixel(765, 136)
    };
  })()`;

  let minCenterR = 255;
  let maxCenterR = 0;
  let minGlowR = 255;
  let maxGlowR = 0;
  let sawHigh = false;
  let sawLow = false;
  let final = null;
  let capturedLit = false;
  let capturedDark = false;
  const start = Date.now();
  while (Date.now() - start < 15000) {
    await sleep(50);
    final = await evaluate(sampleExpression);
    const centerR = final.center[0];
    const glowR = final.glow[0];
    minCenterR = Math.min(minCenterR, centerR);
    maxCenterR = Math.max(maxCenterR, centerR);
    minGlowR = Math.min(minGlowR, glowR);
    maxGlowR = Math.max(maxGlowR, glowR);
    if (final.events.includes('GPIO2 -> HIGH')) sawHigh = true;
    if (final.events.includes('GPIO2 -> LOW')) sawLow = true;
    if (!capturedLit && centerR >= 160 && count(final.uart, 'LED ON\n') >= 1) {
      await capture('/tmp/blood-after-lit.png');
      screenshots.lit = '/tmp/blood-after-lit.png';
      capturedLit = true;
    }
    if (capturedLit && !capturedDark && centerR <= 100 && count(final.uart, 'LED OFF\n') >= 1) {
      await capture('/tmp/blood-after-dark.png');
      screenshots.dark = '/tmp/blood-after-dark.png';
      capturedDark = true;
    }
    if (capturedLit && capturedDark && count(final.uart, 'LED ON\n') >= 3 && count(final.uart, 'LED OFF\n') >= 2) break;
  }

  const onCount = count(final?.uart || '', 'LED ON\n');
  const offCount = count(final?.uart || '', 'LED OFF\n');
  record('GPIO2 high and low events', sawHigh && sawLow, final?.events);
  record('visible LED bright and dark phases', maxCenterR >= 160 && minCenterR <= 100 && maxCenterR - minCenterR >= 80,
    { minCenterR, maxCenterR, centerRGBA: final?.center });
  record('visible LED halo changes', maxGlowR - minGlowR >= 5, { minGlowR, maxGlowR, glowRGBA: final?.glow });
  record('lit and dark screenshots captured', capturedLit && capturedDark, screenshots);
  record('repeated blinky UART cycles', onCount >= 3 && offCount >= 2, { onCount, offCount, uart: final?.uart });
  record('UART greeting', final?.uart.includes('hello from Blood on ESP32-C3'), final?.uart);
  record('firmware keeps running', final?.status === 'running' && final?.instructions > 200000,
    { status: final?.status, instructions: final?.instructions });

  await evaluate(`document.getElementById('btn-pause').click(); true`);
  await waitFor(async () => evaluate(`document.getElementById('run-status').textContent === 'paused'`), 'pause');
  const pausedAt = await evaluate(`Number(document.getElementById('status-instructions').textContent)`);
  await sleep(350);
  const pausedAfter = await evaluate(`Number(document.getElementById('status-instructions').textContent)`);
  record('pause stops instruction execution', pausedAt === pausedAfter, { pausedAt, pausedAfter });
  await evaluate(`document.getElementById('btn-run').click(); true`);
  await waitFor(async () => evaluate(`Number(document.getElementById('status-instructions').textContent) > ${pausedAfter}`), 'resume');
  record('run resumes the same firmware', true, { pausedAfter });

  // Exercise the real diagram file controls, not just the Wasm exports.
  fs.mkdirSync(downloadDir, { recursive: true });
  await call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  await call('DOM.enable');
  const generatedText = await exportDownload();
  const generated = JSON.parse(generatedText);
  const generatedOk = generated.version === 1 && generated.parts.length === 3 &&
    generated.connections.length === 3 && generated.connections.every((c) =>
      c.length === 4 && typeof c[0] === 'string' && typeof c[1] === 'string' &&
      typeof c[2] === 'string' && Array.isArray(c[3]) && c[3].length === 0) &&
    generated.connections.some((c) => c[2] === 'black');
  record('browser export downloads real four-element diagram', generatedOk,
    { bytes: generatedText.length, parts: generated.parts.length, connections: generated.connections });

  const beforeImport = await evaluate(`Number(document.getElementById('status-instructions').textContent)`);
  await importDiagramFixture();
  await waitFor(async () => evaluate(`document.getElementById('event-log').textContent.includes('import-diagram') && document.getElementById('event-log').textContent.includes('-> 0')`), 'browser diagram import');
  await waitFor(async () => evaluate(`Number(document.getElementById('status-instructions').textContent) > ${beforeImport}`), 'firmware continues after diagram import');
  const importDiagnostics = await evaluate(`document.getElementById('diagnostics').textContent`);
  record('browser import replaces scene and keeps firmware running', importDiagnostics === '',
    { beforeImport, diagnostics: importDiagnostics });

  const importedText = await exportDownload();
  const imported = JSON.parse(importedText);
  const ids = imported.parts.map((p) => p.id);
  const importedOk = imported.parts.some((p) => p.type === 'wokwi-esp32-devkit-v1') &&
    ['U1', 'R1', 'LED1'].every((id) => ids.includes(id)) && imported.connections.length === 3 &&
    imported.connections.every((c) => c.length === 4 && Array.isArray(c[3])) &&
    imported.connections.some((c) => c[2] === 'green') && imported.connections.some((c) => c[2] === 'black');
  record('browser export preserves imported ids and wire colors', importedOk,
    { bytes: importedText.length, ids, connections: imported.connections });

  record('no browser runtime exceptions', exceptions.length === 0, exceptions.length);

  const pass = checks.every((c) => c.ok);
  console.log(JSON.stringify({ pass, checks, screenshots }, null, 2));
  if (!pass) process.exitCode = 1;
} catch (error) {
  console.error(JSON.stringify({ pass: false, error: String(error), checks, screenshots }, null, 2));
  process.exitCode = 1;
} finally {
  if (ws) ws.close();
  chrome.kill('SIGTERM');
  await sleep(250);
  if (chrome.exitCode === null) chrome.kill('SIGKILL');
  fs.rmSync(profile, { recursive: true, force: true });
  fs.rmSync(downloadDir, { recursive: true, force: true });
}
