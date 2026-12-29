# Blood ESP32 browser workbench (`web/`)

Blood core + minimal web shell for the ESP32-C3/C6 LED vertical slice. All
workbench and simulation logic is Blood (`src/*.blood`, package
`blood_esp32_web`); `public/` holds only the HTML/CSS/JS hosting shell (DOM,
canvas drawing, pointer/file events, Wasm instantiation). See
`docs/WEB_ARCHITECTURE.md` for the approved split.

**Status: live Blood/Wasm workbench with the foundation/UI milestone.**
The shell runs the real `blood_esp32_core` machine compiled to WebAssembly
(`public/workbench.wasm`): firmware ELFs load over HTTP or file picker, the
machine steps cooperatively per animation frame, GPIO pin states drive the
Blood circuit solver, and the canvas shows live LED brightness, UART output,
run state, and GPIO events. The foundation milestone adds typed device
descriptors with per-device property snapshots, Blood-owned new-part
placement, a versioned incremental snapshot transport (protocol 2) for UART
and GPIO history, truthful snapshot-derived status labels, and three
toggleable themes (Dark graphite default, Clean hardware lab, Bright
modular) with an accessible selector and responsive layouts; the only
persisted host preference is the theme choice. Verified with 86 Blood web
tests (292 across the workspace), fresh Wasm/mock artifact comparisons, the
original 15 Wasm + 6 diagram Node groups, real-Wasm input matrices on both
chips, the foundation Node/Chrome gates, shell smoke/boundary guards, 18
existing real-time Chrome checks, and 23 input Chrome checks. No
CPU/GPIO/input-topology/circuit/diagram/placement logic exists in
JavaScript.

## Layout

```
web/
  package.blood            caps: [], test_caps: [.Fs], Dep on ../core, ffi exports
  src/
    geometry.blood         Point/Rect, distance and hit-radius helpers
    board.blood            Chip, BoardPin, PinDrive, register->drive mapping,
                           board layout and pin pad positions
    parts.blood            PartKind/Terminal/TerminalRef, Part, typed
                           DeviceDescriptor/PropertyDef schema, catalog,
                           terminal geometry, hit-testing, ref<->string
    placement.blood        Blood-owned new-part cascade placement policy
    transport.blood        Protocol-2 incremental transport: Rev53
                           fingerprints, UART/GPIO delta filters, SnapshotDelta
    workbench.blood        Workbench state: add/move/remove parts, wire
                           validation, pending-wire flow, LED/input examples
    circuit.blood          Series-circuit evaluator + diagnostics (Button-free)
    input.blood            Direct GPIO->Button->GND topology + active-low levels
    snapshot.blood         RenderSnapshot model, build_snapshot, JSON boundary
    sim.blood              Sim: core Machine + Workbench, step budgets, UART
                           RX/TX, GPIO input/events, snapshots
    diagram.blood          Wokwi diagram.json subset: import/validate/convert/
                           serialize (Blood-owned), DiagramMeta round-trip state
    wasm.blood             @export layer (wb_* functions, std.hot state handle)
    workbench_tests.blood  part movement/hit-testing, wire validation, example
    circuit_tests.blood    example circuit, orientation, ground, dimming,
                           overcurrent, loops, shorts
    snapshot_tests.blood   snapshot contents, JSON round-trip, mock codegen
    sim_tests.blood        real-ELF end-to-end via Sim + export layer natively
    diagram_tests.blood    diagram subset: fixture import, byte-stable round
                           trips, color preservation, negative matrix
    input_tests.blood      button topology/isolation, real-ELF input, Wasm API
    foundation_tests.blood descriptors/properties, placement policy, scene
                           rev, UART/GPIO/diagnostics delta transport, truthful
                           circuit status, real-ELF incremental stepping
  public/
    index.html             Blood code editor + simulation/console split,
                           accessible theme selector, truthful status labels
    style.css              three responsive themes (Dark graphite default,
                           Clean hardware lab, Bright modular) via [data-theme]
    app.js                 canvas rendering + delta transport client only;
                           forwards events to wb_* exports; theme persistence
    workbench.wasm         BUILT artifact (wasm32-unknown-unknown cdylib)
    mock_snapshot.js       GENERATED phase-1 mock (fallback only, labeled)
  shell_tests/
    smoke.mjs              node smoke test: mock data shape + pure helpers
    wasm_verify.mjs        node end-to-end verification of the built Wasm
    diagram_verify.mjs     node Wasm verification of diagram import/export
    input_verify.mjs       real Wasm button/serial/reset/FIFO verification
    boundary_verify.mjs    static Blood/JS boundary regression guard
    foundation_verify.mjs  node: real-Wasm delta transport, placement export,
                           static theme/truthful-label guarantees
    browser_verify.mjs     real-time Chrome DevTools UI verification
    input_browser_verify.mjs real pointer/keyboard/serial Chrome verification
    foundation_browser_verify.mjs Chrome: themes, persistence, responsive
                           layout, truthful labels, live delta transport
    fixtures/
      diagram_blinky.json  real-format acceptance fixture (4-element conns)
```

## Electrical model (Blood, `src/circuit.blood`)

- Driven GPIO: 3.3 V high / 0 V low / high-Z. A pad counts as driven only
  when output-enabled and routed to GPIO output signal 128
  (`pin_drive_from_registers`); `Sim.drive_map` maps core `GpioPinState`
  through it every frame.
- Wires join terminals into electrical nodes (union-find); each part is an
  edge between the nodes of its two terminals.
- Resistor: bidirectional, default 220 ohm (`set_resistance` changes it).
- LED: directional, 2.0 V forward drop, 20 mA rated. Forward = current enters
  the anode; a reversed LED blocks current and raises `ReverseLed`.
- The solver enumerates **simple series paths** from each high-driven GPIO to
  the GND node (DFS, cap `MAX_PATHS = 64` per pin) and computes
  `I = (V_drive - sum(LED drops)) / R_series` with a 1 ohm minimum (wire/GPIO
  impedance stand-in). Brightness = `I / 20 mA`, clamped to 1000 per-mille.
- Diagnostics (reported, never silent): `MissingGround`, `ReverseLed`,
  `InvalidLoop` (cycles, including a part shorted by a wire), `Overcurrent`,
  `ShortCircuit` (driven GPIO wired straight to GND).

Explicit limitations (not a SPICE solver): only high-driven pins are sources
(low/high-Z pins are not solved as sinks); node voltages are not computed;
parallel paths beyond the cap are not enumerated.

Button parts are not electrical sources or solver edges. Their terminals and
incident wires are excluded from graph construction entirely, so even a HIGH
host-input level cannot light an LED, create a ground short, or alter series
current. Output `drive` and input `input_level` remain separate snapshot data.

## Phase 3 input model (Blood, `src/input.blood`)

- A Button is a momentary SPST with A/B terminals. The only supported topology
  is exactly one direct board GPIO wire and one direct GND wire on opposite
  terminals; either orientation is accepted. The GPIO may not have an extra
  non-button/indirect connection.
- Released maps to HIGH and pressed to LOW under the documented workbench
  pull-up assumption. This is not a real IO_MUX or pull-up/down electrical
  model. One valid button overrides the direct host fallback on its pin.
- Missing/extra/indirect connections and multiple buttons on one GPIO produce
  Blood diagnostics. Any invalid/indirect/extra Button wire disables all
  overrides on that GPIO, including an otherwise valid Button; unrelated GPIOs
  retain their own valid overrides. Invalid buttons contribute no input level.
- Independent opaque event sources aggregate in `Workbench.button_sources`;
  derived `pressed` remains true until the last source releases. Successful
  load/reset/example/import operations clear sources, while failed operations
  preserve both Blood state and the shell's transient ownership map.
- `Sim.sync_inputs` clears previously managed pins, combines direct fallback
  levels with valid Button overrides, and reapplies the effective levels to
  the core. API errors such as FIFO overflow persist across snapshots until a
  successful input operation or reset; resolved topology diagnostics clear on
  the next synchronization.
- UART RX injection is transactional into the core's 128-byte queue and never
  appends to the TX console. Firmware must execute and echo/transmit before
  serial output appears. Successful load/reset creates a fresh machine, clears
  direct input and RX state, and releases all Buttons; failed loads leave the
  current machine and press ownership intact.
- **Load input demo** uses `Sim.load_input_demo` to build a candidate scene and
  machine and commit both only after scene construction and ELF loading succeed.
  Fetch/ELF failure preserves the old scene, firmware, running loop, press
  sources, and retry image. Success preserves the instruction budget and
  independent diagram-error channel, clears momentary sources, and starts paused.

## Simulation loop (`src/sim.blood`)

`Sim` owns the `blood_esp32_core.Machine` plus the `Workbench`. Per animation
frame the shell calls `wb_step(handle, budget)` (default 5000
instructions/frame, tunable in the UI via `wb_set_budget`). The demo firmware
repeats high and low phases of ~180k instructions each (20k volatile GPIO
writes), so each visible phase lasts ~0.6 s at 60 fps and the demo never halts.
Each step budget drains UART bytes (`take_uart_out`) and structured GPIO events
(`drain_gpio_events`, bounded to 256) into the Sim; `Sim.snapshot` then maps pin
states to drive states, evaluates the circuit, and builds the render snapshot
with run state (`pc`, `instructions_executed`, halt/exit code for other
firmware) and recent GPIO events. Fatal CPU errors latch structured
`run.failure` data and stop execution; later steps return zero until a
successful firmware reload, and the shell cancels its animation loop. UART
snapshots carry both lossy display text (`uart`) and exact bytes
(`uart_bytes`). Before stepping/snapshotting, `sync_inputs` recomputes
host/Button levels in Blood; snapshots also carry each Button's derived
`pressed` state separately from LED brightness. Successful `wb_reset` reloads
the last ELF, keeps the wiring, clears UART/RX/direct-input state, and releases
all Buttons. Diagram diagnostics are independent: firmware load/reset and CPU
errors do not clear `diagram_error`; only a successful diagram operation or a
fresh Sim does. Firmware and diagram async completions carry generation/handle
tokens, and stale diagram file reads are discarded before import. Stale file
cleanup is identity-based so it permits same-file retry without erasing a newer
file selection. Session replacement also forces an initial UART render, clearing
stale DOM text even when the new snapshot's UART is empty.

## Diagram subset (Blood, `src/diagram.blood`)

Blood-owned import/export of an **explicitly documented Wokwi `diagram.json`
v1 subset**. JS only provides the Import/Export file controls and forwards
bytes; all parsing, validation, ID mapping, workbench conversion, and
serialization happen in Blood. Unknown input is rejected with a
`DiagramError` diagnostic (surfaced in the diagnostics panel) and never
corrupts the current workbench — import builds a candidate `Workbench` and
only swaps it in on success.

**Schema (exact subset):**
- Top-level keys allowed: `version` (required, number == 1), `author`
  (optional string), `editor` (optional string), `parts` (required array),
  `connections` (required array), `dependencies` (optional, must be an empty
  object). Any other key is rejected.
- Part keys allowed: `type`, `id`, `top`, `left` (required), `attrs`
  (optional object), `rotate` (optional, must be 0). Any other key is rejected.
  IDs must be nonempty and cannot contain `:` (the connection-reference
  separator); violations return `InvalidPartId`.
- Board types: `wokwi-esp32-devkit-v1` (real Wokwi name, mapped onto the C3
  model as a documented approximation), `wokwi-esp32-c3-devkitm-1` (C3),
  `wokwi-esp32-c6-devkitc-1` (C6). Exactly one board part is required; its
  chip must match the session chip (`BoardChipMismatch` otherwise); board
  `attrs` must be empty (the offending key is reported).
- Part types: `wokwi-led` (attrs: optional `color` string, preserved
  verbatim), `wokwi-resistor` (attrs: optional `value` string of decimal ohms
  1..=10,000,000, default 220; alias `resistance` accepted alone and normalized
  to `value` on export). Specifying both aliases is ambiguous and rejected.
  The workbench setter, importer, and exporter enforce the same bounds;
  unknown attrs/values and invalid export endpoints are rejected.
- Board pins: `D<n>` -> GPIO<n> (real Wokwi devkit naming; n must exist on
  the session chip), `GND`/`GND.1`/`GND.2`/`GND.3` -> the single logical GND.
  Anything else is rejected (`UnsupportedBoardPin`).
- Part terminals: LED `A`->anode, `C`->cathode; resistor `1`->A, `2`->B.
  Anything else is rejected (`UnknownTerminal`).
- Connections: arrays of **exactly four** elements `[from, to, color,
  routing]` (real Wokwi format). `from`/`to` are `"id:pin"` strings (split at
  the first `:`), `color` is a string preserved verbatim, `routing` must be an
  array: empty `[]` supported, **nonempty routing (points or commands such as
  `"h0"`) rejected** (`UnsupportedRouting`). 2/3/5+-element entries are
  rejected (`BadConnection`).
- Positions: Wokwi `(left, top)` is the part's top-left corner; import places
  the center at `(left + w/2 + ORIGIN_X, top + h/2 + ORIGIN_Y)` (w/h from
  `part_size`, ORIGIN_X = BOARD_X + BOARD_W + 40, ORIGIN_Y = BOARD_Y + 20);
  export inverts this exactly (integer arithmetic).

**Round-trip guarantees (tested):**
- `export -> import -> export` is **byte-stable** (canonical compact form is
  a fixed point), both for imported diagrams (string ids, types, colors,
  wire colors, board info, version/editor/author preserved in `DiagramMeta`)
  and for generated exports (synthesized ids `U1`, `P<n>`; default wire
  colors: black for ground wires, green otherwise).
- `import(real file) -> export` **normalizes** (exact losses): whitespace and
  key order (board part emitted first), `GND`/`GND.2`/`GND.3` canonicalized
  to `GND.1`, `resistance` alias canonicalized to `value`, `rotate: 0`
  dropped, routing arrays canonicalized to `[]`. Semantic content (parts,
  string ids, positions, resistor values, LED colors, wire colors,
  connections) is preserved — verified by semantic round-trip tests.
- Metadata lifecycle: a successful import stores `DiagramMeta` on the
  `Workbench`; any scene mutation (add/move/remove part, `set_resistance`,
  add/remove wire, load example) clears it, and export then generates a fresh
  canonical diagram with synthesized ids. Selection, pending-wire begin, and
  transient Button press/release keep the metadata; actual scene mutations
  clear it.
- Buttons are deliberately outside this diagram subset. Import rejects unknown
  part types, and export preflight returns `UnsupportedExportPart`,
  `InvalidExportResistance`, or `InvalidExportEndpoint` before any type,
  terminal, or `"?"` fallthrough. `wb_export_diagram` returns -2, records the
  reason in diagnostics, and produces no downloadable document.

Acceptance fixture: `shell_tests/fixtures/diagram_blinky.json` (real
`wokwi-esp32-devkit-v1`, `D2`, `GND.1`, LED `A`/`C`, resistor `1`/`2`,
four-element connections with `green`/`black` colors).

## Render snapshot model (`src/snapshot.blood`)

`build_snapshot(workbench, drives, inputs, cursor, run, uart, mock)` evaluates
the circuit and produces a `RenderSnapshot` with everything the canvas and DOM
need for one frame:

| Field | Meaning |
| --- | --- |
| `mock` | true only for the phase-1 fallback mock; the shell labels it |
| `chip` | `"esp32-c3"` / `"esp32-c6"` |
| `board` | `{label,x,y,w,h}` board outline in canvas pixels |
| `pins[]` | `{id,ref,label,x,y,drive,input_level}`; `drive` is `high`/`low`/`highz`/`gnd`; `input_level` is boolean only for managed inputs, otherwise null |
| `parts[]` | `{id,kind,label,x,y,w,h,ohms,brightness,pressed,properties[],terminals[]}`; kind is `led`/`resistor`/`button`, brightness is per-mille 0..1000, pressed is transient Button state, and `properties[]` is the typed per-device state from the kind's descriptor schema (`{key,kind,label,value,text}`) |
| `parts[].terminals[]` | `{part_id,terminal,ref,x,y}`; `terminal` is `anode`/`cathode`/`a`/`b` |
| `wires[]` | `{id,x1,y1,x2,y2,role}` endpoint pixels; `role` is `signal`/`part`/`ground` for cable rendering |
| `selected_part` | part id, 0 = none |
| `pending_wire` | `{from_x,from_y,cursor_x,cursor_y}` or null |
| `catalog[]` | `{kind,name,description}` parts palette entries |
| `run` | `{status,running,pc,instructions,failure}`; status `idle`/`running`/`paused`/`failed`/`halted (exit N)`; failure is null or `{kind,pc,cause,detail}` latched until successful reload |
| `uart` | lossy UTF-8 console text accumulated since load/reset |
| `uart_bytes` | exact accumulated UART bytes, including NUL and invalid UTF-8 |
| `uart_seq` | total accumulated UART bytes; the incremental transport offset mark |
| `diagnostics[]` | human-readable circuit + simulator/diagram diagnostic strings |
| `diag_rev` | diagnostics fingerprint for change-driven incremental transport |
| `circuit` | `{summary,issue_count,model}` truthful modeled-subset status (never a general electrical OK) |
| `uart_baud` | configured baud rate, or null when the core UART model configures none (the shell labels it `baud unmodeled`, never guesses) |
| `gpio_events[]` | recent `{seq,pin,high}` transitions drained from the core |
| `gpio_seq` | next expected GPIO event sequence (0 when none retained) |
| `transport` | snapshot transport protocol version (2) |
| `epoch` | firmware epoch; increments on every successful load/reset |
| `scene_rev` | scene fingerprint; changes only when chip/parts/wiring change |

Boundary conventions: enum-ish values are plain strings (JS never sees Blood
enum encodings); positions are integer pixels; brightness is per-mille u64;
`pressed` and `input_level` are render/input state, never output-drive current;
`ref` strings (`gpio2`, `gnd`, `part:3:anode`) are echoed by the shell in event
payloads and parsed in Blood with `parse_terminal_ref`.

The shell applies a gamma-like perceptual mapping only when drawing the LED and
its halo. This makes the real 295/1000 example brightness clearly visible; it
does not alter the snapshot value or the electrical calculation.

## Device descriptors and placement policy (Blood)

Every placeable kind has a typed `DeviceDescriptor` (`src/parts.blood`): name,
description, a **variable-length** terminal list, explicit series-solver
eligibility (`edge_terminals`, None for the input-only Button), and a
`PropertyDef` schema. `terminals_for` returns the descriptor's `Vec<Terminal>`
so future N-terminal devices are representable; the circuit solver includes a
part only when its descriptor declares `edge_terminals`, never by assuming
exactly two terminals. The parts catalog is derived from the descriptors, and
each `PartSnapshot` carries typed per-device `properties[]` state (resistor
`ohms`; LED `forward_mv`/`rated_current_ua`/`brightness_per_mille`; Button
`pressed`).

New-part placement is Blood-owned (`src/placement.blood`): a three-column
cascade grid right of the board, clamped to the canvas. The shell forwards
catalog clicks to `wb_place_part(handle, kind)` and never computes
coordinates; Blood also selects a freshly placed Button (keyboard press needs
a selection). The placement counter is session-scoped Sim state, matching the
previous shell behavior.

## Incremental snapshot transport (protocol 2, `src/transport.blood`)

Per-frame payloads are split into two Blood-produced documents:

- **Full snapshot** (`wb_snapshot_json`): scene geometry, catalog, wiring, and
  the high-water marks `uart_seq`, `gpio_seq`, `diag_rev`, `scene_rev`,
  `epoch`. Existing consumers (node Wasm/diagram/input gates, test
  instrumentation) keep using it unchanged.
- **Delta snapshot** (`wb_snapshot_delta_json(h, cx, cy, uart_offset,
  gpio_after, diag_rev, out)`): volatile pin/part state plus **only** the
  UART bytes, GPIO events, and diagnostics appended since the shell's
  acknowledged marks. Unchanged history is never resent.

The shell fetches a full snapshot only on boot, session replacement, or when
a delta reports a changed `epoch` (firmware load/reset restart sequences),
changed `scene_rev` (scene mutation), or `gpio_truncated` (retained history
no longer covers the acknowledged mark). UART deltas append an exact suffix
of Blood's full lossy text; when a multi-byte UTF-8 sequence straddles the
acknowledged offset (unstable lossy prefix) or the offset is ahead of the
buffer, Blood sends `uart_reset` with the full text so the shell can never
diverge from Blood's rendering. Diagnostics ride along only when their
fingerprint changed (`diagnostics: null` means "unchanged"). All marks stay
below 2^53 so they round-trip exactly through JSON numbers and BigInt wasm
parameters.

## Themes (host shell)

Three toggleable themes via the accessible `#theme-select` selector (wrapping
label + aria-label, focus-visible outlines, visible at all widths):

- **Dark graphite** (default): charcoal panels, restrained teal/amber
  accents, minimal glow, high contrast.
- **Clean hardware lab**: off-white background, white cards, navy text, teal
  accent, subtle grid, generous spacing.
- **Bright modular**: light gray workspace, compact device tiles, controlled
  signal (blue) / device (amber) colors.

DOM colors live in `style.css` under `[data-theme]` custom properties; canvas
colors live in the shell's `THEME_PALETTES` rendering data. The static
`<html data-theme="graphite">` default prevents a first-paint flash. The only
localStorage key the shell persists is `blood-workbench-theme` (the theme
choice); circuit and simulation state always live in Blood. Layouts are
responsive: side-by-side editor/simulation above 850px, stacked below, with
the theme selector always visible. The simulation toolbar (`#toolstrip`) wraps
into grouped rows (`flex-wrap` + `flex-shrink: 0`) instead of scrolling
horizontally, so every control — including Export diagram — stays fully
visible at the default 1440px layout and in the narrow stacked layout.

## JS boundary (implemented)

- Blood -> JS: `wb_snapshot_json(handle, cursor_x, cursor_y, out)` returns the
  snapshot JSON byte count, or the negated needed size when `out` is too small
  (call once with `(0, 0)` to size the buffer). JS allocates with the exported
  `blood_alloc(n, 16)` and frees with `blood_free(ptr, n)`.
- JS -> Blood: `public/app.js` calls the `wb_*` exports below. It performs no
  hit-testing, validation, input-topology decisions, or solving of its own —
  even hit-testing goes through `wb_hit_part` / `wb_hit_button` /
  `wb_hit_terminal`. Its `activeButtonSources` map is only transient event
  ownership; effective pressed state is derived in Blood. Generation/handle
  tokens merely discard stale async host completions. Blood latches fatal run
  state, and JS responds by cancelling animation-frame scheduling.
- Conventions: `[u8]` params are `(ptr, len)` pairs (`(0, 0)` = empty); u64/i64
  params and returns are BigInt in JS; strings cross as UTF-8 in
  caller-allocated buffers; `wb_hit_terminal` returns `>0` bytes written,
  `0` no hit, `-1` bad handle, `<= -2` too small (needed = `-ret - 1`).

| Export | Purpose |
| --- | --- |
| `wb_new(chip) -> u64` | create a Sim handle (0 = bad chip slug) |
| `wb_free(h) -> i32` | drop the handle (1 ok, 0 invalid) |
| `wb_load_firmware(h, bytes) -> i32` | load ELF + reset (0 ok, 2 failed, -1 bad handle) |
| `wb_step(h, budget) -> i64` | execute up to `budget` instructions |
| `wb_snapshot_json(h, cx, cy, out) -> i64` | render snapshot JSON (see above) |
| `wb_snapshot_delta_json(h, cx, cy, uart_offset, gpio_after, diag_rev, out) -> i64` | incremental delta snapshot, protocol 2 (same buffer protocol; marks below 2^53) |
| `wb_add_part(h, kind, x, y) -> i64` | add part at explicit coordinates, returns id (-2 bad kind) |
| `wb_place_part(h, kind) -> i64` | Blood-owned catalog placement: cascade position policy + Button selection in Blood (-2 bad kind, -1 bad handle) |
| `wb_move_part / wb_remove_part / wb_set_resistance(h, id, ...) -> i32` | part ops (1 ok, 0 not found/wrong kind/out-of-range resistance) |
| `wb_select(h, id) -> i32` | select part (0 clears) |
| `wb_begin_wire(h, ref) -> i32` / `wb_complete_wire(h, ref) -> i64` / `wb_cancel_wire(h) -> i32` | wiring (-2 bad ref, -3 validation) |
| `wb_load_led_example(h) -> i32` | one-click GPIO2 -> R -> LED -> GND example |
| `wb_load_input_example(h) -> i32` | one-click LED + direct GPIO4 Button example; firmware is loaded separately |
| `wb_load_input_demo(h, bytes) -> i32` | transactional input scene + firmware commit (0 ok, 2 either failed with current state preserved, -1 bad handle) |
| `wb_reset(h) -> i32` | reload last ELF, keep wiring, clear input/RX, release Buttons |
| `wb_set_running(h, 0/1) -> i32` / `wb_set_budget(h, n) -> i32` | run flag / frame budget |
| `wb_set_gpio_input(h, pin, high) -> i32` | direct host fallback level (1 ok, 0 invalid/missing machine) |
| `wb_set_button_pressed(h, id, pressed) -> i32` | transient Button state using direct source 0 (1 ok, 0 unknown/non-button) |
| `wb_set_button_source(h, id, source, pressed) -> i32` | source-aware Button state; opaque sources aggregate in Blood until last release |
| `wb_set_selected_button_pressed(h, pressed) -> i32` | keyboard-oriented selected-Button variant using source 0; non-button selection returns 0 without a diagnostic |
| `wb_set_selected_button_source(h, source, pressed) -> i32` | source-aware selected-Button variant for independent pointer/keyboard owners |
| `wb_uart_rx(h, bytes) -> i32` | transactional UART RX injection (0 ok, 2 full/missing machine); never locally echoes TX |
| `wb_hit_part(h, x, y) -> i64` | part id at point (0 = none) |
| `wb_hit_button(h, x, y) -> i64` | Button-only hit test used for pointer routing |
| `wb_hit_terminal(h, x, y, out) -> i64` | terminal ref string at point |
| `wb_import_diagram(h, bytes) -> i64` | import diagram.json subset (0 ok, -2 rejected with reason in diagnostics, -1 bad handle; workbench untouched on failure) |
| `wb_export_diagram(h, out) -> i64` | export canonical diagram.json (bytes written, negated needed size, -2 unsupported scene such as Button, -1 bad handle) |

State lives in `std.hot` behind the opaque u64 handle (`try_box_new` /
`try_with_box_mut` / `try_box_drop`); there are no mutable globals. The handle
is opaque: a generation-tagged u64 can appear as a **negative** JavaScript
BigInt when its high bit is set. Compare it only with `0n`; never require
`h > 0n` or convert it to a Number.

## Commands

```sh
cd web
blood check                                                   # type/borrow check
BLOOD_NO_VERDICT_CACHE=1 blood test --release blood_esp32_web # 86 web tests
BLOOD_NO_VERDICT_CACHE=1 blood test --release                 # whole workspace (292)

# refresh generated Wasm/mock artifacts after Blood changes, then verify that
# both match a fresh build/codegen byte-for-byte:
env -u LD_LIBRARY_PATH node shell_tests/artifact_verify.mjs --update
env -u LD_LIBRARY_PATH node shell_tests/artifact_verify.mjs

# verify the built artifact from node (real ELFs, both chips):
env -u LD_LIBRARY_PATH node shell_tests/wasm_verify.mjs
env -u LD_LIBRARY_PATH node shell_tests/diagram_verify.mjs
env -u LD_LIBRARY_PATH node shell_tests/input_verify.mjs
env -u LD_LIBRARY_PATH node shell_tests/foundation_verify.mjs
env -u LD_LIBRARY_PATH node shell_tests/smoke.mjs
env -u LD_LIBRARY_PATH node shell_tests/boundary_verify.mjs
env -u LD_LIBRARY_PATH node --check public/app.js

# serve and open in a browser (repo root so /build/*.elf is reachable):
cd .. && python3 -m http.server 8000 --bind 127.0.0.1
# then open http://127.0.0.1:8000/web/public/index.html

# with that server still running, verify the actual UI in another terminal:
cd web
env -u LD_LIBRARY_PATH node shell_tests/browser_verify.mjs
env -u LD_LIBRARY_PATH node shell_tests/input_browser_verify.mjs
env -u LD_LIBRARY_PATH node shell_tests/foundation_browser_verify.mjs
```

(`env -u LD_LIBRARY_PATH` works around the Vibe desktop environment injecting
a libstdc++ that breaks the system node.)

Workflow in the browser: the page automatically chooses **Load blinky**, fetches
`/build/c3/firmware.elf`, and starts running. Pick the board selector to load
the matching C3/C6 demo. **Load demo ELF** or **Open ELF** loads another image;
**Run** / **Pause** / **Step** / **Reset** control execution. Drag parts to move
them; click two terminals to wire them; watch the glowing LED, UART console,
GPIO events, and circuit diagnostics live.

**Load input demo** loads the LED + GPIO4 Button scene and matching
`build/<chip>/input/firmware.elf`, paused. Hold the Button by pointer or focus
the canvas and hold Space/Enter; release on pointer up/cancel/capture loss or
canvas/window blur. The LED changes only when firmware steps. The serial form
sends exact UTF-8 to RX without local echo. Button-containing diagram export
is rejected with a diagnostic and no download.

### Regenerating the mock and Wasm artifact

```sh
cd web
env -u LD_LIBRARY_PATH node shell_tests/artifact_verify.mjs --update
env -u LD_LIBRARY_PATH node shell_tests/artifact_verify.mjs
```

The update mode rebuilds `public/workbench.wasm` and extracts the JSON between
the `MOCK_C3_JSON_*` / `MOCK_C6_JSON_*` markers printed by the Blood `mock
snapshot codegen` test into `public/mock_snapshot.js`. Check-only mode compares
both shipped files with fresh output. The mock is used only when `workbench.wasm`
fails to load; the banner then reads "WASM UNAVAILABLE · phase 1 mock" and the
canvas is labeled as layout-only.

## Verification summary (executed, not inferred)

- `blood check --all-errors`: ok at the workspace root.
  `BLOOD_NO_VERDICT_CACHE=1 blood test --release`: **292/292 workspace tests** —
  40 builder, 8 target, 158 core, and 86 web. This includes real C3/C6 O0/O1
  Phase 2 and Phase 3 firmware matrices, binary RX echo, active-low Button/LED
  behavior with output-enable/routing checks, illegal-instruction entry/MRET
  resume with a non-leaf register canary, malformed topologies, FIFO overflow,
  reset/release, diagram rejection, shipped-ELF freshness comparisons, and the
  foundation milestone tests (descriptors/properties, placement policy, scene
  revisions, UART/GPIO/diagnostics delta transport incl. split-UTF-8 reset,
  truthful circuit status, real-ELF incremental stepping).
- Native emulator with both refreshed default ELFs at `--max-instructions
  400000`: each chip printed its exact greeting and `LED ON/OFF/ON`, then
  stopped at the intentional limit for the infinite demo. Each refreshed trap
  ELF printed exactly `PHASE3 OK` and halted after 1,050 instructions with exit
  code 42.
- `node shell_tests/artifact_verify.mjs`: `public/workbench.wasm` matched a
  fresh Blood build byte-for-byte and `public/mock_snapshot.js` matched fresh
  Blood codegen exactly.
- `node shell_tests/wasm_verify.mjs` against the rebuilt `public/workbench.wasm`
  and default C3/C6 ELFs: **15/15 original check groups** passed for firmware
  load, repeated high/low/high transitions, LED 295 → 0 → 295, UART output,
  reset, workbench operations, hit-testing, and bad-handle rejection.
- `node shell_tests/diagram_verify.mjs`: **6/6 groups** passed for real-format
  fixture import, byte-stable colored round trips, generated documents,
  malformed-input non-corruption, bad handles, and firmware-driven LED behavior.
- `node shell_tests/input_verify.mjs`: both real-Wasm chip matrices passed for
  paused Button input, firmware-driven LED 0 → 295 → 0, no local serial echo,
  echo after execution, exact binary `uart_bytes` with lossy text, independent
  source ownership through failed loads, reset/release, explicit diagram
  rejection, and FIFO diagnostics. `node shell_tests/foundation_verify.mjs`
  passed for the Blood placement export (policy positions, Button selection,
  bad kind/handle), full-snapshot transport marks and truthful status fields,
  delta no-resend after acknowledgement, suffix-only UART/GPIO delivery,
  epoch reset across reloads, split-UTF-8 reset with real firmware echo, and
  the static theme/truthful-label guarantees. `smoke.mjs` and
  `boundary_verify.mjs` also passed; the boundary guard rejects direct GPIO
  injection, solver constants, placement math/counters in the shell, JS writes
  to electrical snapshot fields, and any localStorage key other than the
  theme choice.
- `node shell_tests/browser_verify.mjs`: **18/18 existing real-time headless
  Chrome checks** passed, including auto-running blinky, lit/dark canvas pixels,
  pause/resume, and diagram import/export. `input_browser_verify.mjs`: **23/23
  input checks** passed using actual pointer, Space/Enter, serial-form, and file
  events, including every release path, exact paused input/brightness behavior,
  pointer+keyboard aggregation through a failed load, exact binary UART bytes
  and matching lossy DOM text, fatal animation-loop cancellation, transactional
  HTTP/ELF input-demo failures with the old firmware still advancing, rejection
  of out-of-order firmware/diagram/session completions, stale file-input cleanup,
  immediate UART DOM clearing, no download on Button export rejection, and no
  browser runtime exceptions. `foundation_browser_verify.mjs`: **14/14
  foundation checks** passed — Dark graphite default on a fresh profile,
  theme switching with theme-only localStorage persistence across reload,
  truthful baud/circuit labels, responsive side-by-side/stacked layouts with
  the selector always visible, wide toolstrip wrapping with no horizontal
  overflow and every control (incl. Export diagram) fully inside the strip
  and viewport, no page-level horizontal overflow in the narrow layout, live
  delta transport keeping the UART DOM exactly equal to Blood's full text,
  Blood-policy catalog placement, and exception-free canvas theme switches.
- LLVM inspection of all six refreshed default/input/trap ELFs found no
  undefined symbols. Default/input images contain no deliberate illegal word or
  `mret`; each trap image contains exactly one deliberate illegal word, one
  `mret`, one `mtvec` write, one `mepc` write, the expected `tp` save/restore
  pair, and the non-leaf register-canary fixture. These are fixture-inspection
  results, not a claim of complete ISA or hardware parity.
