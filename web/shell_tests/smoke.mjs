// Shell-only smoke test (node, no DOM): loads the phase-1 mock snapshot and
// the pure helpers from app.js in a vm sandbox and checks the data shape the
// renderer relies on. Run from web/:
//   env -u LD_LIBRARY_PATH node shell_tests/smoke.mjs
// (LD_LIBRARY_PATH is unset because the Vibe desktop environment injects a
// libstdc++ that breaks the system node.)
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const sandbox = { window: {}, console };
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync('public/mock_snapshot.js', 'utf8'), sandbox, { filename: 'mock_snapshot.js' });
vm.runInContext(fs.readFileSync('public/app.js', 'utf8'), sandbox, { filename: 'app.js' });

const pure = sandbox.WorkbenchShellPure;
assert.ok(pure, 'app.js exports pure helpers');
const mocks = sandbox.window.MOCK_SNAPSHOTS;
assert.ok(mocks, 'mock_snapshot.js sets window.MOCK_SNAPSHOTS');

// Both chip mocks exist, are labeled mock, and pass shape validation.
for (const slug of ['esp32-c3', 'esp32-c6']) {
  const s = mocks[slug];
  assert.ok(s, 'mock exists for ' + slug);
  assert.equal(s.mock, true, slug + ' is labeled mock');
  assert.equal(s.chip, slug);
  pure.validateSnapshot(s);
  assert.ok(s.pins.length > 0 && s.parts.length === 2 && s.wires.length === 3);
  assert.equal(s.catalog.length, 3);
  assert.equal(s.catalog[2].kind, 'button');
  assert.ok(Array.isArray(s.diagnostics));
  assert.equal(typeof s.uart, 'string');
  assert.equal(s.run.status, 'idle');
}
assert.equal(mocks['esp32-c3'].pins.length, 23); // 22 GPIO + GND
assert.equal(mocks['esp32-c6'].pins.length, 32); // 31 GPIO + GND

// The mock LED example: GPIO2 high, LED lit at 295 per-mille (Blood-solved).
const c3 = mocks['esp32-c3'];
const gpio2 = c3.pins.find((p) => p.id === 'gpio2');
assert.equal(gpio2.drive, 'high');
assert.equal(gpio2.ref, 'gpio2');
assert.equal(gpio2.input_level, null);
const led = c3.parts.find((p) => p.kind === 'led');
assert.equal(led.brightness, 295);
assert.equal(led.pressed, false);
assert.equal(JSON.stringify(led.terminals.map((t) => t.ref)), JSON.stringify(['part:2:anode', 'part:2:cathode']));
const resistor = c3.parts.find((p) => p.kind === 'resistor');
assert.equal(resistor.ohms, 220);

// Pure helper behavior.
assert.notEqual(pure.ledColor(0), pure.ledColor(1000));
assert.equal(pure.ledColor(1000), pure.ledColor(5000)); // clamps
assert.equal(pure.ledColor(-5), pure.ledColor(0)); // clamps
assert.ok(pure.ledLevel(295) > 0.45 && pure.ledLevel(295) < 0.60, '295/1000 has a clearly visible perceptual level');
assert.equal(pure.ledLevel(0), 0);
assert.equal(pure.ledLevel(1000), 1);
assert.equal(pure.pinColor('high'), '#ff5f56');
assert.equal(pure.pinColor('highz'), '#6b7684');
assert.throws(() => pure.validateSnapshot({}), /missing field/);
assert.throws(() => pure.validateSnapshot({ ...c3, parts: [{ brightness: 1001, terminals: [] }] }), /out of range/);
assert.throws(() => pure.validateSnapshot({ ...c3, parts: [{ ...led, pressed: 'yes' }] }), /pressed/);
assert.throws(() => pure.validateSnapshot({ ...c3, wires: [{ role: 'mains' }] }), /wire role/);
assert.deepEqual(Array.from(c3.wires.map((w) => w.role)), ['signal', 'part', 'ground']);

// Theme hosting helpers: three themes, Dark graphite default, distinct
// canvas palettes, and strict theme-name validation.
assert.equal(pure.DEFAULT_THEME, 'graphite');
assert.deepEqual(Array.from(pure.THEMES), ['graphite', 'clean', 'modular']);
assert.equal(pure.THEME_KEY, 'blood-workbench-theme');
assert.ok(pure.isThemeName('graphite') && pure.isThemeName('clean') && pure.isThemeName('modular'));
assert.ok(!pure.isThemeName('dark') && !pure.isThemeName('') && !pure.isThemeName(null));
for (const name of pure.THEMES) {
  const pal = pure.THEME_PALETTES[name];
  assert.ok(pal, 'palette exists for ' + name);
  for (const key of ['bgInner', 'bgOuter', 'grid', 'wireSignal', 'wirePart', 'pinHigh', 'pinLow', 'select', 'ledRgb']) {
    assert.ok(typeof pal[key] === 'string' && pal[key].length > 0, name + ' palette has ' + key);
  }
}
assert.notEqual(pure.THEME_PALETTES.graphite.bgOuter, pure.THEME_PALETTES.clean.bgOuter);
assert.notEqual(pure.THEME_PALETTES.clean.bgOuter, pure.THEME_PALETTES.modular.bgOuter);
assert.notEqual(pure.THEME_PALETTES.graphite.wireSignal, pure.THEME_PALETTES.modular.wireSignal);

console.log('shell smoke test: all assertions passed');
