// End-to-end Wasm verification (node): instantiates the REAL built artifact
// public/workbench.wasm, loads the REAL builder firmware ELFs, steps the
// machine through the exported API, and asserts on the snapshot JSON.
// Run from web/:
//   env -u LD_LIBRARY_PATH node shell_tests/wasm_verify.mjs
import fs from 'node:fs';
import assert from 'node:assert/strict';

const wasmBytes = fs.readFileSync('public/workbench.wasm');
const { instance } = await WebAssembly.instantiate(wasmBytes, {});
const e = instance.exports;
e.__wasm_call_ctors();

const memory = () => new Uint8Array(e.memory.buffer);

function allocBytes(bytes) {
  const ptr = e.blood_alloc(bytes.length, 16) >>> 0;
  memory().set(bytes, ptr);
  return { ptr, len: bytes.length };
}
function freeBytes(b) { e.blood_free(b.ptr, b.len); }
function withString(s, fn) {
  const b = allocBytes(new TextEncoder().encode(s));
  try { return fn(b.ptr, b.len); } finally { freeBytes(b); }
}

// Two-call snapshot protocol: empty out -> negated needed size, then fetch.
function snapshotJson(h, cursorX = 0, cursorY = 0) {
  const needed = e.wb_snapshot_json(h, BigInt(cursorX), BigInt(cursorY), 0, 0);
  assert.ok(needed < 0n, 'size query returns negative needed size');
  const size = Number(-needed);
  const buf = allocBytes(new Uint8Array(size));
  try {
    const written = e.wb_snapshot_json(h, BigInt(cursorX), BigInt(cursorY), buf.ptr, buf.len);
    assert.equal(written, BigInt(size));
    return JSON.parse(new TextDecoder().decode(memory().subarray(buf.ptr, buf.ptr + size)));
  } finally {
    freeBytes(buf);
  }
}

function loadFirmware(h, path) {
  const data = fs.readFileSync(path);
  const b = allocBytes(data);
  try {
    const rc = e.wb_load_firmware(h, b.ptr, b.len);
    assert.equal(rc, 0, 'wb_load_firmware ok for ' + path);
  } finally {
    freeBytes(b);
  }
}

// wb_hit_terminal buffer protocol: (0,0) probe -> null | ref string.
function hitTerminal(h, x, y) {
  const r = e.wb_hit_terminal(h, BigInt(x), BigInt(y), 0, 0);
  if (r === 0n) return null;
  assert.ok(r < -1n, 'expected too-small code, got ' + r);
  const needed = Number(-r - 1n);
  const buf = allocBytes(new Uint8Array(needed));
  try {
    const w = e.wb_hit_terminal(h, BigInt(x), BigInt(y), buf.ptr, buf.len);
    assert.equal(w, BigInt(needed));
    return new TextDecoder().decode(memory().subarray(buf.ptr, buf.ptr + needed));
  } finally {
    freeBytes(buf);
  }
}

let failures = 0;
function check(name, fn) {
  try { fn(); console.log('PASS', name); }
  catch (err) { failures++; console.log('FAIL', name, '-', err.message); }
}

for (const [slug, elf, greeting] of [
  ['esp32-c3', '../build/c3/firmware.elf', 'hello from Blood on ESP32-C3'],
  ['esp32-c6', '../build/c6/firmware.elf', 'hello from Blood on ESP32-C6'],
]) {
  const h = withString(slug, (p, n) => e.wb_new(p, n));
  assert.notEqual(h, 0n, 'wb_new returns a nonzero opaque handle for ' + slug);

  check(slug + ': led example + firmware load', () => {
    assert.equal(e.wb_load_led_example(h), 0);
    loadFirmware(h, elf);
  });

  check(slug + ': steps and GPIO2 high interval lights the LED', () => {
    let lit = false;
    let snap = null;
    for (let i = 0; i < 3000 && !lit; i++) {
      const n = e.wb_step(h, 200n);
      assert.ok(n >= 0n);
      snap = snapshotJson(h);
      const gpio2 = snap.pins.find((p) => p.id === 'gpio2');
      if (gpio2.drive === 'high') lit = true;
      if (snap.run.status.startsWith('halted')) break;
    }
    assert.ok(lit, 'GPIO2 observed high');
    const led = snap.parts.find((p) => p.kind === 'led');
    assert.equal(led.brightness, 295, 'LED brightness during high interval');
    assert.deepEqual(snap.diagnostics, []);
    assert.equal(snap.mock, false);
    assert.ok(snap.uart.includes(greeting), 'UART greeting in snapshot: ' + JSON.stringify(snap.uart));
    assert.ok(snap.run.instructions > 0);
    assert.ok(snap.gpio_events.some((ev) => ev.pin === 2 && ev.high), 'GPIO2 high event drained');
  });

  check(slug + ': repeats LOW then HIGH without halting', () => {
    let snap = snapshotJson(h);
    let sawLow = false;
    let sawSecondHigh = false;
    for (let i = 0; i < 4000 && !sawSecondHigh; i++) {
      const n = e.wb_step(h, 200n);
      assert.ok(n > 0n, 'infinite blinky keeps executing');
      snap = snapshotJson(h);
      assert.ok(!snap.run.status.startsWith('halted'), 'demo must not halt: ' + snap.run.status);
      const drive = snap.pins.find((p) => p.id === 'gpio2').drive;
      const led = snap.parts.find((p) => p.kind === 'led');
      if (drive === 'low') {
        sawLow = true;
        assert.equal(led.brightness, 0, 'LED dark during LOW phase');
      } else if (sawLow && drive === 'high') {
        sawSecondHigh = true;
        assert.equal(led.brightness, 295, 'LED lights again during second HIGH phase');
      }
    }
    assert.ok(sawLow, 'observed LOW after the first HIGH');
    assert.ok(sawSecondHigh, 'observed a second HIGH after LOW');
    e.wb_step(h, 500n); // finish the second HIGH UART message
    snap = snapshotJson(h);
    assert.ok(snap.run.instructions > 200000, 'instruction count: ' + snap.run.instructions);
    assert.ok(snap.uart.includes(greeting));
    assert.ok(snap.uart.includes('LED ON\nLED OFF\nLED ON\n'), 'repeating UART messages: ' + JSON.stringify(snap.uart));
    const events = snap.gpio_events.filter((ev) => ev.pin === 2);
    assert.ok(events.length >= 3, 'at least three GPIO2 transitions');
    assert.equal(events[0].high, true);
    assert.equal(events[1].high, false);
    assert.equal(events[2].high, true);
  });

  check(slug + ': reset reloads and keeps wiring', () => {
    assert.equal(e.wb_reset(h), 0);
    const snap = snapshotJson(h);
    assert.equal(snap.run.status, 'paused');
    assert.equal(snap.uart, '');
    assert.equal(snap.wires.length, 3);
    assert.equal(e.wb_step(h, 4000n) > 0n, true);
  });

  check(slug + ': workbench ops through wasm', () => {
    assert.equal(e.wb_reset(h), 0);
    // remove the example, rebuild manually via exports
    const snap0 = snapshotJson(h);
    for (const p of snap0.parts) assert.equal(e.wb_remove_part(h, BigInt(p.id)), 1);
    let s = snapshotJson(h);
    assert.equal(s.parts.length, 0);
    assert.equal(s.wires.length, 0);
    const rId = withString('resistor', (p, n) => e.wb_add_part(h, p, n, 420n, 140n));
    const lId = withString('led', (p, n) => e.wb_add_part(h, p, n, 580n, 140n));
    assert.ok(rId > 0n && lId > 0n);
    assert.equal(e.wb_move_part(h, rId, 400n, 160n), 1);
    assert.equal(e.wb_set_resistance(h, rId, 1000n), 1);
    assert.equal(withString('gpio2', (p, n) => e.wb_begin_wire(h, p, n)), 0);
    const w1 = withString('part:' + rId + ':a', (p, n) => e.wb_complete_wire(h, p, n));
    assert.ok(w1 > 0n, 'wire gpio2 -> resistor a');
    assert.equal(withString('part:' + rId + ':b', (p, n) => e.wb_begin_wire(h, p, n)), 0);
    assert.ok(withString('part:' + lId + ':anode', (p, n) => e.wb_complete_wire(h, p, n)) > 0n);
    assert.equal(withString('part:' + lId + ':cathode', (p, n) => e.wb_begin_wire(h, p, n)), 0);
    assert.ok(withString('gnd', (p, n) => e.wb_complete_wire(h, p, n)) > 0n);
    // duplicate wire rejected
    assert.equal(withString('gpio2', (p, n) => e.wb_begin_wire(h, p, n)), 0);
    assert.equal(withString('part:' + rId + ':a', (p, n) => e.wb_complete_wire(h, p, n)), -3n);
    assert.equal(e.wb_cancel_wire(h), 0);
    // bad refs rejected
    assert.equal(withString('bogus', (p, n) => e.wb_begin_wire(h, p, n)), -2);
    // selection
    assert.equal(e.wb_select(h, lId), 0);
    s = snapshotJson(h);
    assert.equal(s.selected_part, Number(lId));
    assert.equal(s.wires.length, 3);
    const resistor = s.parts.find((p) => p.kind === 'resistor');
    assert.equal(resistor.ohms, 1000);
    assert.equal(resistor.x, 400);
    assert.equal(e.wb_select(h, 0n), 0);
  });

  check(slug + ': hit-testing through wasm', () => {
    assert.equal(e.wb_reset(h), 0);
    assert.equal(e.wb_load_led_example(h), 0);
    const s = snapshotJson(h);
    const led = s.parts.find((p) => p.kind === 'led');
    // part body hit
    assert.equal(e.wb_hit_part(h, BigInt(led.x), BigInt(led.y)), BigInt(led.id));
    assert.equal(e.wb_hit_part(h, 5n, 5n), 0n);
    // terminal hit returns the ref string via the buffer protocol
    const anode = led.terminals.find((t) => t.terminal === 'anode');
    const ref = hitTerminal(h, anode.x, anode.y);
    assert.equal(ref, 'part:' + led.id + ':anode');
    const g2 = s.pins.find((p) => p.id === 'gpio2');
    assert.equal(hitTerminal(h, g2.x, g2.y), 'gpio2');
    assert.equal(hitTerminal(h, 5, 5), null);
    assert.equal(e.wb_hit_part(0n, 0n, 0n), -1n);
  });

  check(slug + ': bad handle rejected', () => {
    assert.equal(e.wb_step(0n, 1n), -1n);
    assert.equal(e.wb_load_led_example(0n), -1);
    assert.equal(e.wb_snapshot_json(0n, 0n, 0n, 0, 0), -1n);
  });

  assert.equal(e.wb_free(h), 1);
  assert.equal(e.wb_free(h), 0);
}

check('wb_new rejects unknown chip', () => {
  assert.equal(withString('esp32-h2', (p, n) => e.wb_new(p, n)), 0n);
});

if (failures > 0) {
  console.error(failures + ' check(s) failed');
  process.exit(1);
}
console.log('wasm verification: all checks passed');
