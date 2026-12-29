// Diagram subset Wasm verification (node): drives the REAL built artifact
// public/workbench.wasm through wb_import_diagram / wb_export_diagram with the
// real-format acceptance fixture, checking byte-stable round trips, color
// preservation, and that bad input never corrupts the workbench.
// Run from web/:
//   env -u LD_LIBRARY_PATH node shell_tests/diagram_verify.mjs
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
function withBytes(bytes, fn) {
  const b = allocBytes(bytes);
  try { return fn(b.ptr, b.len); } finally { freeBytes(b); }
}
// wb_export_diagram / wb_snapshot_json protocol: (0,0) probe -> negated needed.
function callJson(exportFn, h, ...args) {
  const needed = exportFn(h, ...args, 0, 0);
  assert.ok(needed < 0n, 'size probe returns negative needed size');
  const size = Number(-needed);
  const buf = allocBytes(new Uint8Array(size));
  try {
    const written = exportFn(h, ...args, buf.ptr, buf.len);
    assert.equal(written, BigInt(size));
    return new TextDecoder().decode(memory().subarray(buf.ptr, buf.ptr + size));
  } finally {
    freeBytes(buf);
  }
}
const exportDiagram = (h) => callJson(e.wb_export_diagram, h);
const snapshot = (h) => JSON.parse(callJson(e.wb_snapshot_json, h, 0n, 0n));
const importDiagram = (h, text) => withString(text, (p, n) => e.wb_import_diagram(h, p, n));

const fixture = fs.readFileSync('shell_tests/fixtures/diagram_blinky.json', 'utf8');

let failures = 0;
function check(name, fn) {
  try { fn(); console.log('PASS', name); }
  catch (err) { failures++; console.log('FAIL', name, '-', err.message); }
}

const h = withString('esp32-c3', (p, n) => e.wb_new(p, n));
assert.notEqual(h, 0n, 'wb_new returns a nonzero opaque handle');

check('fixture imports via wasm (real wokwi-esp32-devkit-v1, D2, GND.1, colors)', () => {
  assert.equal(importDiagram(h, fixture), 0n);
  const s = snapshot(h);
  assert.equal(s.parts.length, 2);
  assert.equal(s.wires.length, 3);
  const resistor = s.parts.find((p) => p.kind === 'resistor');
  assert.equal(resistor.ohms, 220);
  assert.equal(s.diagnostics.length, 0);
});

check('export-import-export byte stable with colors preserved', () => {
  const e1 = exportDiagram(h);
  assert.ok(e1.includes('"type":"wokwi-esp32-devkit-v1"'));
  assert.ok(e1.includes('"id":"U1"'));
  assert.ok(e1.includes('"id":"R1"'));
  assert.ok(e1.includes('"id":"LED1"'));
  assert.ok(e1.includes('U1:D2'));
  assert.ok(e1.includes('U1:GND.1'));
  assert.ok(e1.includes('"green"'));
  assert.ok(e1.includes('"black"'));
  assert.ok(e1.includes(',"green",[]]'));
  assert.ok(e1.includes(',"black",[]]'));
  assert.equal(importDiagram(h, e1), 0n);
  const e2 = exportDiagram(h);
  assert.equal(e1, e2, 'byte-stable round trip');
});

check('imported circuit lights the LED with the real demo firmware', () => {
  const fw = fs.readFileSync('../build/c3/firmware.elf');
  assert.equal(withBytes(fw, (p, n) => e.wb_load_firmware(h, p, n)), 0);
  let lit = false;
  let s = null;
  for (let i = 0; i < 3000 && !lit; i++) {
    e.wb_step(h, 200n);
    s = snapshot(h);
    const g2 = s.pins.find((p) => p.id === 'gpio2');
    if (g2.drive === 'high') lit = true;
    if (s.run.status.startsWith('halted')) break;
  }
  assert.ok(lit, 'GPIO2 high observed');
  const led = s.parts.find((p) => p.kind === 'led');
  assert.equal(led.brightness, 295);
  assert.ok(s.uart.includes('hello from Blood on ESP32-C3'));
});

check('generated export (load blinky) is byte stable', () => {
  assert.equal(e.wb_load_led_example(h), 0);
  const g1 = exportDiagram(h);
  assert.ok(g1.includes('"id":"P1"'));
  assert.ok(g1.includes('"id":"P2"'));
  assert.ok(g1.includes('"green"'));
  assert.ok(g1.includes('"black"'));
  assert.equal(importDiagram(h, g1), 0n);
  const g2 = exportDiagram(h);
  assert.equal(g1, g2);
});

check('bad input rejected without corrupting the workbench', () => {
  assert.equal(e.wb_load_led_example(h), 0);
  const before = exportDiagram(h);
  const beforeSnap = snapshot(h);
  assert.equal(importDiagram(h, '{ not json'), -2n);
  assert.equal(importDiagram(h, '{"version":1,"parts":[{"type":"wokwi-motor","id":"M1","top":1,"left":1}],"connections":[]}'), -2n);
  assert.equal(importDiagram(h, '{"version":1,"parts":[{"type":"wokwi-esp32-devkit-v1","id":"U1","top":0,"left":0},{"type":"wokwi-led","id":"LED1","top":1,"left":1}],"connections":[["U1:D2","LED1:A","green"]]}'), -2n); // 3 elements
  assert.equal(importDiagram(h, '{"version":1,"parts":[{"type":"wokwi-esp32-devkit-v1","id":"U1","top":0,"left":0},{"type":"wokwi-led","id":"LED1","top":1,"left":1}],"connections":[["U1:D2","LED1:A","green",["h0"]]]}'), -2n); // routing cmd
  // Read the rejection before a successful diagram operation clears its
  // independent error lifetime.
  const afterSnap = snapshot(h);
  assert.equal(afterSnap.parts.length, beforeSnap.parts.length);
  assert.equal(afterSnap.wires.length, beforeSnap.wires.length);
  assert.ok(afterSnap.diagnostics.some((d) => d.startsWith('diagram:') || d.startsWith('simulator: diagram:')));
  const after = exportDiagram(h);
  assert.equal(after, before, 'workbench unchanged after failed imports');
});

check('bad handle rejected', () => {
  assert.equal(e.wb_import_diagram(0n, 0, 0), -1n);
  assert.equal(e.wb_export_diagram(0n, 0, 0), -1n);
});

assert.equal(e.wb_free(h), 1);

if (failures > 0) {
  console.error(failures + ' check(s) failed');
  process.exit(1);
}
console.log('diagram wasm verification: all checks passed');
