// Static Blood/JS boundary guard for the browser host. This is intentionally
// a narrow regression tripwire, not a proof of correctness; native/Wasm/Chrome
// tests provide the behavioral evidence. Run from web/:
//   env -u LD_LIBRARY_PATH node shell_tests/boundary_verify.mjs
import fs from 'node:fs';
import assert from 'node:assert/strict';

const app = fs.readFileSync('public/app.js', 'utf8');
const forbidden = [
  [/\bwb_set_gpio_input\s*\(/, 'shell must not bypass Button topology with direct GPIO injection'],
  [/\b(?:evaluate_circuit|PinDrive|TerminalRef|DRIVE_HIGH_MV|LED_RATED_CURRENT_UA)\b/, 'shell contains core/solver model names'],
  [/\b(?:3300|20000|20_000)\b/, 'shell contains electrical model constants'],
  [/\.(?:brightness|pressed|input_level|drive)\s*=(?!=)/, 'shell writes electrical snapshot fields'],
  // Foundation milestone: new-part placement policy is Blood-owned.
  [/\bplaceCount\b/, 'shell contains a placement counter; placement policy must live in Blood'],
  [/\bwb_add_part\s*\(/, 'shell must use the Blood-owned placement export wb_place_part, not wb_add_part'],
  [/\bPLACE_(?:ORIGIN|COLUMN|ROW|MAX|COLUMNS)\b/, 'shell contains Blood placement policy constants'],
  [/\b450\s*\+|\*\s*140\b|\*\s*100\b/, 'shell contains placement coordinate math'],
];
for (const [pattern, message] of forbidden) {
  assert.doesNotMatch(app, pattern, message);
}
for (const required of [
  'wb_hit_button',
  'wb_set_button_source',
  'wb_set_selected_button_source',
  'wb_uart_rx',
  // Foundation milestone: Blood-owned placement + versioned delta transport.
  'wb_place_part',
  'wb_snapshot_delta_json',
]) {
  assert.ok(app.includes(required), 'missing Blood forwarding export: ' + required);
}

// The only persisted localStorage key may be the theme choice; circuit and
// simulation state always live in Blood.
const storageLines = app.split('\n').filter((line) => line.includes('localStorage'));
assert.ok(storageLines.length > 0, 'theme persistence should use localStorage');
for (const line of storageLines) {
  assert.ok(
    line.includes('blood-workbench-theme') || line.includes('THEME_KEY') || line.trim().startsWith('//'),
    'localStorage may remember only the theme choice: ' + line.trim(),
  );
}
assert.ok(app.includes("const THEME_KEY = 'blood-workbench-theme'"), 'theme key constant missing');

console.log('shell boundary guard: all checks passed');
