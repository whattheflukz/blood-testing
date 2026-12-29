// Real Wasm Phase 3 input verification. Run from web/:
//   env -u LD_LIBRARY_PATH node shell_tests/input_verify.mjs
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
function snapshot(h) {
  const needed = e.wb_snapshot_json(h, 0n, 0n, 0, 0);
  assert.ok(needed < 0n);
  const size = Number(-needed);
  return withBytes(new Uint8Array(size), (ptr, len) => {
    const written = e.wb_snapshot_json(h, 0n, 0n, ptr, len);
    assert.equal(written, BigInt(size));
    return JSON.parse(new TextDecoder().decode(memory().subarray(ptr, ptr + size)));
  });
}
function stepUntil(h, predicate, label) {
  for (let i = 0; i < 1000; i++) {
    const snap = snapshot(h);
    if (predicate(snap)) return snap;
    assert.ok(!snap.run.status.startsWith('halted'), label + ': unexpected halt');
    assert.ok(e.wb_step(h, 100n) >= 0n);
  }
  throw new Error('timeout: ' + label);
}
const part = (snap, kind) => snap.parts.find((p) => p.kind === kind);
const pin = (snap, id) => snap.pins.find((p) => p.id === id);

for (const [slug, dir] of [['esp32-c3', 'c3'], ['esp32-c6', 'c6']]) {
  const h = withString(slug, (ptr, len) => e.wb_new(ptr, len));
  assert.notEqual(h, 0n);
  const inputRc = withBytes(fs.readFileSync(`../build/${dir}/input/firmware.elf`),
    (ptr, len) => e.wb_load_input_demo(h, ptr, len));
  assert.equal(inputRc, 0, `transactional input demo load for ${dir}`);
  let snap = stepUntil(h, (s) => s.uart === 'PHASE3 INPUT\n' && pin(s, 'gpio2').drive === 'low', slug + ' greeting/released LOW');
  assert.equal(part(snap, 'led').brightness, 0);
  assert.equal(part(snap, 'button').pressed, false);
  assert.equal(pin(snap, 'gpio4').input_level, true);
  assert.deepEqual(snap.diagnostics, []);
  const buttonId = BigInt(part(snap, 'button').id);
  assert.equal(e.wb_hit_button(h, 500n, 340n), buttonId);
  assert.equal(e.wb_hit_button(h, 710n, 140n), 0n);

  // Paused press changes input state only; firmware execution changes the LED.
  const oldDrive = pin(snap, 'gpio2').drive;
  const keySource = 0x2000000000000020n;
  assert.equal(e.wb_set_selected_button_source(h, keySource, 1n), 1);
  snap = snapshot(h);
  assert.equal(part(snap, 'button').pressed, true);
  assert.equal(pin(snap, 'gpio4').input_level, false);
  assert.equal(pin(snap, 'gpio2').drive, oldDrive);
  assert.equal(part(snap, 'led').brightness, 0);
  snap = stepUntil(h, (s) => pin(s, 'gpio2').drive === 'high', slug + ' pressed LED HIGH');
  assert.equal(part(snap, 'led').brightness, 295);

  // RX injection has no host-side echo and appears only after execution.
  const oldUart = snap.uart;
  assert.equal(withString('AZ', (ptr, len) => e.wb_uart_rx(h, ptr, len)), 0);
  assert.equal(snapshot(h).uart, oldUart);
  snap = stepUntil(h, (s) => s.uart === oldUart + 'AZ', slug + ' UART echo');
  assert.equal(snap.uart, 'PHASE3 INPUT\nAZ');

  // Binary RX is preserved exactly in uart_bytes; lossy text keeps prior output.
  const binary = [0x00, 0x41, 0x80, 0xff];
  const binaryStart = snap.uart_bytes.length;
  assert.equal(withBytes(new Uint8Array(binary), (ptr, len) => e.wb_uart_rx(h, ptr, len)), 0);
  assert.equal(snapshot(h).uart_bytes.length, binaryStart);
  snap = stepUntil(h, (s) => s.uart_bytes.length === binaryStart + binary.length, slug + ' binary UART echo');
  assert.deepEqual(Array.from(snap.uart_bytes.slice(-binary.length)), binary);
  assert.ok(snap.uart.includes('PHASE3 INPUT'));
  assert.ok(!snap.uart.includes('not valid utf-8'));

  // Release likewise leaves the old LED state until the firmware steps.
  assert.equal(e.wb_set_selected_button_source(h, keySource, 0n), 1);
  snap = snapshot(h);
  assert.equal(part(snap, 'button').pressed, false);
  assert.equal(pin(snap, 'gpio4').input_level, true);
  assert.equal(part(snap, 'led').brightness, 295);
  snap = stepUntil(h, (s) => pin(s, 'gpio2').drive === 'low', slug + ' released LED LOW');
  assert.equal(part(snap, 'led').brightness, 0);

  // Independent sources aggregate in Blood, and a failed load preserves both
  // press state and the ability to release each source independently.
  const sourceA = 0x2000000000000001n;
  const sourceB = 0x2000000000000002n;
  assert.equal(e.wb_set_selected_button_source(h, sourceA, 1n), 1);
  assert.equal(e.wb_set_selected_button_source(h, sourceB, 1n), 1);
  assert.equal(part(snapshot(h), 'button').pressed, true);
  assert.equal(withBytes(new Uint8Array([0]), (ptr, len) => e.wb_load_firmware(h, ptr, len)), 2);
  assert.equal(withBytes(new Uint8Array([0]), (ptr, len) => e.wb_load_input_demo(h, ptr, len)), 2);
  assert.equal(part(snapshot(h), 'button').pressed, true);
  assert.equal(e.wb_set_selected_button_source(h, sourceA, 0n), 1);
  snap = snapshot(h);
  assert.equal(part(snap, 'button').pressed, true);
  assert.equal(pin(snap, 'gpio4').input_level, false);
  assert.equal(e.wb_set_selected_button_source(h, sourceB, 0n), 1);
  snap = snapshot(h);
  assert.equal(part(snap, 'button').pressed, false);
  assert.equal(pin(snap, 'gpio4').input_level, true);

  // Reset releases momentary state and clears RX/TX accumulation.
  assert.equal(e.wb_set_button_source(h, buttonId, 0x1000000000000003n, 1n), 1);
  assert.equal(withString('Q', (ptr, len) => e.wb_uart_rx(h, ptr, len)), 0);
  assert.equal(e.wb_reset(h), 0);
  snap = snapshot(h);
  assert.equal(part(snap, 'button').pressed, false);
  assert.equal(pin(snap, 'gpio4').input_level, true);
  assert.equal(snap.uart, '');

  // Button scenes are outside the diagram subset and fail explicitly.
  assert.equal(e.wb_export_diagram(h, 0, 0), -2n);
  snap = snapshot(h);
  assert.equal(snap.parts.length, 3);
  assert.equal(snap.wires.length, 5);
  assert.ok(snap.diagnostics.some((d) => d.includes('not supported by this export subset')));

  // FIFO rejection is transactional and surfaced by Blood diagnostics.
  assert.equal(withBytes(new Uint8Array(128).fill(0x41), (ptr, len) => e.wb_uart_rx(h, ptr, len)), 0);
  assert.equal(withString('B', (ptr, len) => e.wb_uart_rx(h, ptr, len)), 2);
  assert.ok(snapshot(h).diagnostics.some((d) => d.includes('FIFO full')));
  assert.equal(e.wb_load_input_demo(0n, 0, 0), -1);
  assert.equal(e.wb_free(h), 1);
  console.log('PASS', slug + ': real Wasm button, serial, reset, diagram, and FIFO checks');
}

assert.equal(e.wb_set_button_pressed(0n, 3n, 1n), -1);
assert.equal(e.wb_set_selected_button_pressed(0n, 1n), -1);
assert.equal(e.wb_set_button_source(0n, 3n, 1n, 1n), -1);
assert.equal(e.wb_set_selected_button_source(0n, 1n, 1n), -1);
assert.equal(e.wb_hit_button(0n, 0n, 0n), -1n);
assert.equal(e.wb_uart_rx(0n, 0, 0), -1);
console.log('input wasm verification: all checks passed');
