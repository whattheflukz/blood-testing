// Real Chrome foundation-milestone verification: three-theme selector with
// Dark graphite default, theme-only localStorage persistence, responsive
// layouts, truthful snapshot-derived status labels, and the live incremental
// delta transport end to end. Requires the repository-root HTTP server on
// 127.0.0.1:8000. Run from web/:
//   env -u LD_LIBRARY_PATH node shell_tests/foundation_browser_verify.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const profile = `/tmp/blood-foundation-cdp-${process.pid}`;
const chrome = spawn('google-chrome-stable', [
  '--headless=new', '--disable-gpu', '--no-sandbox',
  '--remote-debugging-port=9224', `--user-data-dir=${profile}`,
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

try {
  await waitFor(async () => {
    try { return (await fetch('http://127.0.0.1:9224/json/version')).ok; } catch { return false; }
  }, 'Chrome DevTools endpoint');
  const targets = await (await fetch('http://127.0.0.1:9224/json')).json();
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
  // Test-only instrumentation captures the opaque Wasm handle for exact
  // snapshot comparisons against the live DOM (same pattern as the input
  // suite); all UI interaction below uses real DOM events.
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const original = WebAssembly.instantiate;
    WebAssembly.instantiate = async (...args) => {
      const result = await original(...args);
      const target = result.instance.exports;
      window.__bloodTestExports = target;
      const wrapped = Object.create(null);
      for (const key of Object.getOwnPropertyNames(target)) wrapped[key] = target[key];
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
  // Test hooks must be (re)installed after every navigation; the instantiate
  // instrumentation above persists, the page-context functions do not.
  async function installTestHooks() {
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
      return true;
    })()`);
  }
  await installTestHooks();

  // --- Theme default, switching, and persistence ---

  const initial = await evaluate(`({
    theme: document.documentElement.dataset.theme,
    selector: document.getElementById('theme-select').value,
    stored: window.localStorage.getItem('blood-workbench-theme'),
    keys: Object.keys(window.localStorage),
  })`);
  record('Dark graphite is the default theme on a fresh profile',
    initial.theme === 'graphite' && initial.selector === 'graphite' && initial.stored === null && initial.keys.length === 0,
    initial);

  await evaluate(`(() => {
    const select = document.getElementById('theme-select');
    select.value = 'clean';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  const clean = await evaluate(`({
    theme: document.documentElement.dataset.theme,
    stored: window.localStorage.getItem('blood-workbench-theme'),
    keys: Object.keys(window.localStorage),
    bodyBg: getComputedStyle(document.body).backgroundColor,
  })`);
  record('theme selector switches to Clean hardware lab and stores only the theme',
    clean.theme === 'clean' && clean.stored === 'clean' && clean.keys.length === 1 && clean.keys[0] === 'blood-workbench-theme',
    clean);

  await call('Page.navigate', { url: 'http://127.0.0.1:8000/web/public/index.html' });
  await waitFor(() => evaluate(`document.getElementById('mode-banner')?.textContent.includes('LIVE') && !!window.__bloodTestHandle`), 'reload after theme change');
  await installTestHooks();
  const reloaded = await evaluate(`({
    theme: document.documentElement.dataset.theme,
    selector: document.getElementById('theme-select').value,
    keys: Object.keys(window.localStorage),
  })`);
  record('theme choice persists across reload and nothing else is stored',
    reloaded.theme === 'clean' && reloaded.selector === 'clean' && reloaded.keys.length === 1,
    reloaded);

  await evaluate(`(() => {
    const select = document.getElementById('theme-select');
    select.value = 'modular';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  const modular = await evaluate(`({
    theme: document.documentElement.dataset.theme,
    stored: window.localStorage.getItem('blood-workbench-theme'),
  })`);
  record('theme selector switches to Bright modular',
    modular.theme === 'modular' && modular.stored === 'modular', modular);

  // Switch back to graphite for the remaining live checks.
  await evaluate(`(() => {
    const select = document.getElementById('theme-select');
    select.value = 'graphite';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);

  // --- Truthful snapshot-derived status labels ---

  const labels = await evaluate(`({
    baud: document.getElementById('uart-baud').textContent,
    header: document.querySelector('.console-header').textContent,
    summary: document.getElementById('circuit-summary').textContent,
    diagAfter: getComputedStyle(document.getElementById('diagnostics'), '::after').content,
  })`);
  record('baud label is truthful (no hard-coded 115200 claim)',
    !labels.header.includes('115200') && labels.baud.length > 0, labels);
  record('circuit summary is Blood-derived modeled-subset text, not an electrical OK',
    labels.summary.includes('modeled subset') && !labels.summary.includes(' OK') &&
      (labels.diagAfter === 'none' || labels.diagAfter === '""' || labels.diagAfter === 'normal'),
    labels);

  // --- Responsive layout with the theme selector still accessible ---

  const wide = await evaluate(`(() => {
    const editor = document.getElementById('editor-panel').getBoundingClientRect();
    const sim = document.getElementById('simulation-panel').getBoundingClientRect();
    return { stacked: editor.bottom <= sim.top + 1, sideBySide: editor.right <= sim.left + 1 };
  })()`);
  await call('Emulation.setDeviceMetricsOverride', { width: 800, height: 1000, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  const narrow = await evaluate(`(() => {
    const editor = document.getElementById('editor-panel').getBoundingClientRect();
    const sim = document.getElementById('simulation-panel').getBoundingClientRect();
    const picker = document.getElementById('theme-select').getBoundingClientRect();
    const style = getComputedStyle(document.getElementById('theme-select'));
    return {
      stacked: editor.bottom <= sim.top + 1,
      pickerVisible: picker.width > 0 && picker.height > 0 && style.display !== 'none' && style.visibility !== 'hidden',
    };
  })()`);
  await call('Emulation.clearDeviceMetricsOverride');
  await sleep(300);
  record('responsive layout: side-by-side wide, stacked narrow, theme selector always visible',
    wide.sideBySide && !wide.stacked && narrow.stacked && narrow.pickerVisible,
    { wide, narrow });

  // --- Toolstrip overflow regression (wide + narrow) ---
  // The toolbar must wrap into grouped rows: no horizontal toolbar scrolling
  // and every control (especially Export diagram) fully inside the strip and
  // the viewport. Narrow layouts must not overflow the page horizontally;
  // intentional internal scrollers (code editor, statusbar) are fine.
  async function toolstripMetrics() {
    return evaluate(`(() => {
      const strip = document.getElementById('toolstrip');
      const stripRect = strip.getBoundingClientRect();
      const controls = Array.from(strip.querySelectorAll('button, .file-button, .catalog-entry'));
      const outside = controls.filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width === 0 || r.left < stripRect.left - 1 || r.right > stripRect.right + 1 ||
          r.top < stripRect.top - 1 || r.bottom > stripRect.bottom + 1 ||
          r.right > window.innerWidth + 1;
      }).map((el) => el.id || el.textContent.trim().slice(0, 24));
      const exportBtn = document.getElementById('btn-export-diagram').getBoundingClientRect();
      const doc = document.documentElement;
      return {
        scrollWidth: strip.scrollWidth,
        clientWidth: strip.clientWidth,
        overflow: strip.scrollWidth > strip.clientWidth + 1,
        outside,
        exportInside: exportBtn.width > 0 &&
          exportBtn.left >= stripRect.left - 1 && exportBtn.right <= stripRect.right + 1 &&
          exportBtn.top >= stripRect.top - 1 && exportBtn.bottom <= stripRect.bottom + 1 &&
          exportBtn.right <= window.innerWidth + 1,
        pageOverflow: doc.scrollWidth > doc.clientWidth + 1,
        innerWidth: window.innerWidth,
        controlCount: controls.length,
      };
    })()`);
  }
  const wideStrip = await toolstripMetrics();
  record('wide toolstrip wraps: no horizontal overflow, every control incl. Export diagram fully visible',
    !wideStrip.overflow && wideStrip.outside.length === 0 && wideStrip.exportInside &&
      !wideStrip.pageOverflow && wideStrip.controlCount >= 9,
    wideStrip);
  await call('Emulation.setDeviceMetricsOverride', { width: 800, height: 1000, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  const narrowStrip = await toolstripMetrics();
  await call('Emulation.clearDeviceMetricsOverride');
  await sleep(300);
  record('narrow layout: no page-level or toolstrip horizontal overflow, Export diagram still visible',
    !narrowStrip.overflow && narrowStrip.outside.length === 0 && narrowStrip.exportInside && !narrowStrip.pageOverflow,
    narrowStrip);

  // --- Live incremental delta transport end to end ---

  // Pause the auto-running blinky, then step raw and refresh through the
  // real Step button: the DOM console must exactly match Blood's full lossy
  // UART text even though the shell only ever receives appended deltas.
  await evaluate(`document.getElementById('btn-pause').click(); true`);
  await waitFor(() => evaluate(`document.getElementById('run-status').textContent === 'paused'`), 'paused');
  let current = await evaluate('window.__testSnap()');
  for (let i = 0; i < 2000 && !current.uart.includes('LED ON\n'); i++) {
    await evaluate('window.__testStep(200)');
    current = await evaluate('window.__testSnap()');
  }
  await evaluate(`document.getElementById('btn-step').click(); true`);
  const domAfterStep = await evaluate(`document.getElementById('uart-console').textContent`);
  current = await evaluate('window.__testSnap()');
  record('live delta transport keeps the UART DOM exactly equal to Blood full text',
    domAfterStep === current.uart && current.uart.includes('LED ON\n'),
    { domLength: domAfterStep.length, snapshotLength: current.uart.length });

  // Catalog clicks go through the Blood-owned placement export: the new part
  // appears at the Blood policy position with no shell-side coordinate math.
  const beforeParts = (await evaluate('window.__testSnap()')).parts.length;
  await evaluate(`(() => {
    const entry = document.querySelector('.catalog-entry[data-kind="resistor"]');
    entry.click();
    return true;
  })()`);
  await waitFor(async () => (await evaluate('window.__testSnap()')).parts.length === beforeParts + 1, 'catalog placement');
  const placed = await evaluate('window.__testSnap()');
  const placedPart = placed.parts[placed.parts.length - 1];
  record('catalog click places parts via the Blood placement policy',
    placedPart.kind === 'resistor' && Number.isInteger(placedPart.x) && Number.isInteger(placedPart.y),
    { x: placedPart.x, y: placedPart.y, kind: placedPart.kind });

  // Theme switches re-render the live canvas without runtime exceptions.
  for (const name of ['clean', 'modular', 'graphite']) {
    await evaluate(`(() => {
      const select = document.getElementById('theme-select');
      select.value = '${name}';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await sleep(150);
  }
  const finalTheme = await evaluate(`document.documentElement.dataset.theme`);
  record('live canvas survives theme switches', finalTheme === 'graphite', { finalTheme });

  record('no browser runtime exceptions', exceptions.length === 0, exceptions.length);

  const pass = checks.every((c) => c.ok);
  console.log(JSON.stringify({ pass, checks }, null, 2));
  if (!pass) process.exitCode = 1;
} catch (error) {
  console.error(JSON.stringify({ pass: false, error: String(error), checks, exceptions }, null, 2));
  process.exitCode = 1;
} finally {
  if (ws) ws.close();
  chrome.kill('SIGTERM');
  await sleep(250);
  if (chrome.exitCode === null) chrome.kill('SIGKILL');
  fs.rmSync(profile, { recursive: true, force: true });
}
