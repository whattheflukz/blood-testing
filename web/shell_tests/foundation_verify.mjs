// Foundation milestone verification (node): exercises the REAL built Wasm
// artifact's versioned incremental snapshot transport (protocol 2), the
// Blood-owned placement export, and static host-shell theme/truthfulness
// guarantees. Run from web/:
//   env -u LD_LIBRARY_PATH node shell_tests/foundation_verify.mjs
import fs from 'node:fs';
import assert from 'node:assert/strict';

const { instance } = await WebAssembly.instantiate(fs.readFileSync('public/workbench.wasm'), {});
const e = instance.exports;
e.__wasm_call_ctors();
const memory = () => new Uint8Array(e.memory.buffer);

function allocBytes(bytes) {
  const ptr = e.blood_alloc(bytes.length, 16) >>> 0;
  memory().set(bytes, ptr);
  return { ptr, len: bytes.length };
}
function freeBytes(b) { e.blood_free(b.ptr, b.len); }
function withBytes(bytes, fn) {
  const b = allocBytes(bytes);
  try { return fn(b.ptr, b.len); } finally { freeBytes(b); }
}
function withString(s, fn) { return withBytes(new TextEncoder().encode(s), fn); }

// Two-call buffer protocol shared by the full and delta snapshot exports.
function callJson(fn, args) {
  const needed = fn(...args, 0, 0);
  assert.ok(needed < 0n, 'size query returns negative needed size');
  const size = Number(-needed);
  return withBytes(new Uint8Array(size), (ptr, len) => {
    const written = fn(...args, ptr, len);
    assert.equal(written, BigInt(size));
    return JSON.parse(new TextDecoder().decode(memory().subarray(ptr, ptr + size)));
  });
}
function fullSnapshot(h) { return callJson(e.wb_snapshot_json, [h, 0n, 0n]); }
function delta(h, uartOffset = 0, gpioAfter = 0, diagRev = 0) {
  return callJson(e.wb_snapshot_delta_json, [h, 0n, 0n, BigInt(uartOffset), BigInt(gpioAfter), BigInt(diagRev)]);
}
function loadFirmware(h, path) {
  const rc = withBytes(fs.readFileSync(path), (ptr, len) => e.wb_load_firmware(h, ptr, len));
  assert.equal(rc, 0, 'firmware load ok for ' + path);
}
function stepUntil(h, predicate, label, maxIter = 4000) {
  for (let i = 0; i < maxIter; i++) {
    const snap = fullSnapshot(h);
    if (predicate(snap)) return snap;
    assert.ok(!snap.run.status.startsWith('halted'), label + ': unexpected halt');
    assert.ok(e.wb_step(h, 100n) >= 0n);
  }
  throw new Error('timeout: ' + label);
}

let failures = 0;
function check(name, fn) {
  try { fn(); console.log('PASS', name); }
  catch (err) { failures++; console.log('FAIL', name, '-', err.message); }
}

// --- Blood-owned placement policy through the real Wasm export ---

check('wb_place_part applies the Blood placement policy and button selection', () => {
  const h = withString('esp32-c3', (p, n) => e.wb_new(p, n));
  assert.notEqual(h, 0n);
  const ledId = withString('led', (p, n) => e.wb_place_part(h, p, n));
  const resId = withString('resistor', (p, n) => e.wb_place_part(h, p, n));
  const btnId = withString('button', (p, n) => e.wb_place_part(h, p, n));
  assert.ok(ledId > 0n && resId > 0n && btnId > 0n);
  const snap = fullSnapshot(h);
  assert.equal(snap.parts.length, 3);
  assert.deepEqual(snap.parts.map((p) => [p.x, p.y]), [[450, 300], [590, 300], [730, 300]]);
  assert.equal(snap.selected_part, Number(btnId), 'button placement selects the button in Blood');
  const fourth = withString('led', (p, n) => e.wb_place_part(h, p, n));
  assert.ok(fourth > 0n);
  const snap2 = fullSnapshot(h);
  assert.deepEqual([snap2.parts[3].x, snap2.parts[3].y], [450, 400], 'cascade advances per placement');
  assert.equal(withString('motor', (p, n) => e.wb_place_part(h, p, n)), -2n, 'unknown kind rejected');
  assert.equal(withString('led', (p, n) => e.wb_place_part(0n, p, n)), -1n, 'bad handle rejected');
  assert.equal(e.wb_free(h), 1);
});

// --- Versioned incremental snapshot transport (protocol 2) ---

check('full snapshot carries transport marks and truthful status fields', () => {
  const h = withString('esp32-c3', (p, n) => e.wb_new(p, n));
  assert.equal(e.wb_load_led_example(h), 0);
  const snap = fullSnapshot(h);
  assert.equal(snap.transport, 2);
  assert.equal(typeof snap.scene_rev, 'number');
  assert.equal(typeof snap.epoch, 'number');
  assert.equal(snap.uart_seq, snap.uart_bytes.length);
  assert.equal(typeof snap.diag_rev, 'number');
  assert.equal(typeof snap.gpio_seq, 'number');
  assert.equal(snap.uart_baud, null, 'baud is explicit null, never a guessed number');
  assert.equal(snap.circuit.model, 'series-path');
  assert.equal(snap.circuit.issue_count, 0);
  assert.equal(snap.circuit.summary, 'no diagnostics in modeled subset');
  // Typed per-device property state rides on each part snapshot.
  const resistor = snap.parts.find((p) => p.kind === 'resistor');
  assert.deepEqual(resistor.properties.map((p) => [p.key, p.value]), [['ohms', 220]]);
  const led = snap.parts.find((p) => p.kind === 'led');
  assert.deepEqual(led.properties.map((p) => p.key), ['forward_mv', 'rated_current_ua', 'brightness_per_mille']);
  assert.equal(led.properties[0].value, 2000);
  assert.equal(led.properties[1].value, 20000);
  assert.equal(led.properties[2].value, led.brightness, 'typed state mirrors the solved brightness');
  // All marks stay below 2^53 for exact JSON/BigInt round-trips.
  for (const v of [snap.scene_rev, snap.diag_rev, snap.gpio_seq, snap.uart_seq]) {
    assert.ok(v < 2 ** 53, 'mark fits in a JSON number: ' + v);
  }
  assert.equal(e.wb_free(h), 1);
});

check('delta transport resends nothing once marks are acknowledged', () => {
  const h = withString('esp32-c3', (p, n) => e.wb_new(p, n));
  assert.equal(e.wb_load_led_example(h), 0);
  loadFirmware(h, '../build/c3/firmware.elf');
  stepUntil(h, (s) => s.uart.includes('LED ON\n'), 'first UART output');
  const d1 = delta(h, 0, 0, 0);
  assert.equal(d1.transport, 2);
  assert.equal(d1.uart_reset, false);
  assert.ok(d1.uart_delta.length > 0, 'zero offset carries the full history once');
  assert.equal(d1.uart_seq, d1.uart_delta_bytes.length);
  const d2 = delta(h, d1.uart_seq, d1.gpio_seq, d1.diag_rev);
  assert.equal(d2.uart_delta, '', 'acknowledged UART history is not resent');
  assert.equal(d2.uart_delta_bytes.length, 0);
  assert.deepEqual(d2.gpio_events, [], 'acknowledged GPIO history is not resent');
  assert.equal(d2.diagnostics, null, 'unchanged diagnostics are not resent');
  assert.equal(d2.scene_rev, d1.scene_rev);
  assert.equal(d2.epoch, d1.epoch);
  assert.equal(e.wb_free(h), 1);
});

check('delta transport delivers only appended UART bytes and new GPIO events', () => {
  const h = withString('esp32-c3', (p, n) => e.wb_new(p, n));
  assert.equal(e.wb_load_led_example(h), 0);
  loadFirmware(h, '../build/c3/firmware.elf');
  stepUntil(h, (s) => s.uart.includes('LED ON\n'), 'first UART output');
  const d1 = delta(h, 0, 0, 0);
  const before = fullSnapshot(h);
  stepUntil(h, (s) => s.uart.length > before.uart.length + 3, 'more UART output');
  const d2 = delta(h, d1.uart_seq, d1.gpio_seq, d1.diag_rev);
  const now = fullSnapshot(h);
  assert.ok(d2.uart_seq > d1.uart_seq);
  assert.ok(d2.uart_delta.length > 0 && d2.uart_delta.length < now.uart.length,
    'delta is a suffix, not the full history');
  assert.ok(now.uart.endsWith(d2.uart_delta), 'appended suffix rebuilds the exact full text');
  assert.equal(d2.uart_delta_bytes.length, d2.uart_seq - d1.uart_seq);
  for (const ev of d2.gpio_events) {
    assert.ok(ev.seq >= d1.gpio_seq, 'only events newer than the acknowledged mark');
  }
  // Acknowledging again: nothing new without execution.
  const d3 = delta(h, d2.uart_seq, d2.gpio_seq, d2.diag_rev);
  assert.equal(d3.uart_delta, '');
  assert.deepEqual(d3.gpio_events, []);
  assert.equal(e.wb_free(h), 1);
});

check('delta transport resets cleanly across firmware reload epochs', () => {
  const h = withString('esp32-c3', (p, n) => e.wb_new(p, n));
  assert.equal(e.wb_load_led_example(h), 0);
  loadFirmware(h, '../build/c3/firmware.elf');
  stepUntil(h, (s) => s.uart.includes('LED ON\n'), 'first UART output');
  const d1 = delta(h, 0, 0, 0);
  assert.equal(e.wb_reset(h), 0);
  const d2 = delta(h, d1.uart_seq, d1.gpio_seq, d1.diag_rev);
  assert.notEqual(d2.epoch, d1.epoch, 'epoch bump tells the shell to resync');
  const full = fullSnapshot(h);
  assert.equal(full.epoch, d2.epoch);
  assert.equal(full.uart, '', 'reset cleared the UART history');
  assert.equal(e.wb_free(h), 1);
});

check('delta transport falls back to reset on split UTF-8 boundaries', () => {
  // The input demo echoes RX bytes; splitting a multi-byte character across
  // two echoes makes the lossy prefix unstable, which must trigger a reset
  // with the full text instead of a diverging append.
  const h = withString('esp32-c3', (p, n) => e.wb_new(p, n));
  const rc = withBytes(fs.readFileSync('../build/c3/input/firmware.elf'),
    (ptr, len) => e.wb_load_input_demo(h, ptr, len));
  assert.equal(rc, 0);
  stepUntil(h, (s) => s.uart === 'PHASE3 INPUT\n', 'input greeting');
  const d1 = delta(h, 0, 0, 0);
  assert.equal(withBytes(new Uint8Array([0xC3]), (ptr, len) => e.wb_uart_rx(h, ptr, len)), 0);
  stepUntil(h, (s) => s.uart_bytes.length === d1.uart_seq + 1, 'first byte echoed');
  const d2 = delta(h, d1.uart_seq, d1.gpio_seq, d1.diag_rev);
  assert.equal(d2.uart_reset, false);
  assert.equal(d2.uart_seq, d1.uart_seq + 1);
  assert.equal(withBytes(new Uint8Array([0xA9]), (ptr, len) => e.wb_uart_rx(h, ptr, len)), 0);
  stepUntil(h, (s) => s.uart_bytes.length === d2.uart_seq + 1, 'second byte echoed');
  const d3 = delta(h, d2.uart_seq, d2.gpio_seq, d2.diag_rev);
  assert.equal(d3.uart_reset, true, 'split UTF-8 sequence forces a full-text reset');
  const full = fullSnapshot(h);
  assert.equal(d3.uart_text, full.uart, 'reset text equals Blood full lossy rendering');
  assert.ok(full.uart.endsWith('é'), 'the split sequence decoded as one character');
  assert.equal(e.wb_free(h), 1);
});

check('delta export rejects bad handles', () => {
  assert.equal(e.wb_snapshot_delta_json(0n, 0n, 0n, 0n, 0n, 0n, 0, 0), -1n);
});

// --- Static host-shell guarantees (theme, truthful labels, boundary) ---

check('host shell ships three themes with Dark graphite default', () => {
  const html = fs.readFileSync('public/index.html', 'utf8');
  const css = fs.readFileSync('public/style.css', 'utf8');
  const app = fs.readFileSync('public/app.js', 'utf8');
  assert.ok(html.includes('data-theme="graphite"'), 'static default theme is Dark graphite');
  for (const value of ['graphite', 'clean', 'modular']) {
    assert.ok(html.includes(`value="${value}"`), 'theme option present: ' + value);
    assert.ok(css.includes(`[data-theme="${value}"]`), 'theme CSS block present: ' + value);
  }
  assert.ok(html.includes('id="theme-select"'), 'accessible theme selector present');
  assert.ok(/<label class="theme-picker">Theme\s*<select id="theme-select" aria-label="Color theme">/.test(html),
    'theme selector has a wrapping label and aria-label');
  assert.ok(app.includes("const DEFAULT_THEME = 'graphite'"), 'script default is Dark graphite');
  assert.ok(app.includes("const THEMES = ['graphite', 'clean', 'modular']"), 'three themes registered');
});

check('host shell makes no misleading static status claims', () => {
  const html = fs.readFileSync('public/index.html', 'utf8');
  const css = fs.readFileSync('public/style.css', 'utf8');
  assert.ok(!html.includes('115200'), 'no hard-coded baud claim in the HTML');
  assert.ok(html.includes('id="uart-baud"'), 'baud label is snapshot-driven');
  assert.ok(!css.includes('LED forward current OK'), 'no fake electrical OK in CSS');
  assert.ok(!/#diagnostics:empty::after/.test(css), 'no empty-diagnostics OK pseudo-content');
  assert.ok(html.includes('id="circuit-summary"'), 'circuit summary is snapshot-driven');
});

if (failures > 0) {
  console.error(failures + ' check(s) failed');
  process.exit(1);
}
console.log('foundation verification: all checks passed');
