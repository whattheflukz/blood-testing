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
];
for (const [pattern, message] of forbidden) {
  assert.doesNotMatch(app, pattern, message);
}
for (const required of [
  'wb_hit_button',
  'wb_set_button_source',
  'wb_set_selected_button_source',
  'wb_uart_rx',
]) {
  assert.ok(app.includes(required), 'missing Blood input forwarding export: ' + required);
}
console.log('shell boundary guard: all checks passed');
