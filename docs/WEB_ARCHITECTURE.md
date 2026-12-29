# Browser workbench architecture

## Approved scope

The browser app uses a **Blood core + minimal web shell**. The RISC-V emulator, ELF loader, chip models, board/parts/wiring state, circuit evaluation, and simulation stepping are Blood and compile to WebAssembly. A small HTML/CSS/JavaScript shell handles only browser hosting: DOM, canvas drawing, pointer/file events, and Wasm instantiation. This mirrors Blood's own `ui.web` architecture.

The current release is an **LED blinky + interactive-input vertical slice**: ESP32-C3/C6 board, firmware upload, draggable LED/resistor/Button parts, pin-to-pin wiring, run/pause/single-step/reset controls, a repeating live LED, synchronous-trap fixtures, host-injected GPIO/UART input, and a UART serial console with RX submission. The browser opens with a Wokwi-inspired Blood source/simulation split, a devkit and colored wires, a perceptual LED glow, and momentary Button rendering. Motor and speaker models are deliberately future work; they need PWM/timer and audio models.

The browser and native CLI must call the same `blood_esp32_core` package. Do not implement a second CPU or peripheral simulator in JavaScript.

## Responsibilities

| Blood / Wasm | Minimal web shell |
| --- | --- |
| ELF32 parsing and validation | File picker and `ArrayBuffer` transfer |
| CPU instruction execution | Animation-frame scheduling |
| UART/GPIO chip models, including host RX/input state | Canvas and DOM rendering |
| Board pins and separate drive/input snapshots | Forward pointer/keyboard events |
| Parts catalog, typed device descriptors/properties, positions, Button state, hit-testing | Draw parts, Button pressed state, and selection highlights |
| New-part placement policy (cascade grid) and Button selection on placement | Forward catalog clicks (`wb_place_part`); no coordinate math |
| Wire graph, connection validation, Button input topology | Draw wires and pending connections; forward serial bytes |
| LED/resistor electrical model; Button exclusion from current paths | Map brightness to canvas colors |
| Run state, latched fatal failure, instruction budget, UART RX/TX buffers and exact output bytes | Run/pause/step/reset buttons, animation-loop cancellation, and lossy console rendering |
| Versioned snapshot transport: full scene snapshots plus incremental UART/GPIO/diagnostics deltas (protocol 2) | Acknowledge transport marks; fetch full scenes only on epoch/scene-rev change or truncation |
| Truthful status data: modeled-subset circuit summary, explicit unmodeled baud | Render snapshot-derived labels; never hard-code electrical claims |
| — (host preference only) | Three-theme selector (Dark graphite default); localStorage remembers only the theme choice |

## Cooperative simulation

`Machine.run` is insufficient for visualization because it executes until halt. The shared core exposes a single-instruction step API, instruction count, PC/register inspection, per-pin GPIO state, and structured GPIO transition events. The web workbench executes a configurable instruction budget per animation frame, then evaluates the external circuit and emits a render snapshot. Before stepping and snapshotting, Blood recomputes effective GPIO input from direct host fallback levels and valid Button overrides; JavaScript only forwards raw press/release and serial-byte events. Fatal execution errors latch structured `run.failure` state in Blood and cancel the JS animation loop. UART snapshots retain exact `uart_bytes` alongside lossy `uart` display text, and generation/handle tokens prevent stale async host completions from replacing newer firmware, diagrams, or sessions. Input-demo replacement is a Blood candidate commit: scene construction and ELF loading must both succeed before the current scene/machine are swapped, so failure leaves the old running demo and press sources intact.

The target firmware repeats GPIO2 high and low phases with 20,000 volatile `OUT_W1TS`/`OUT_W1TC` writes per phase. This keeps both states observable without changing the emulator's transition semantics or using a JavaScript timer. The default 5,000-instruction frame budget produces a roughly 0.6-second phase at 60 fps; the firmware intentionally never returns.

## Snapshot transport (protocol 2)

The per-frame payload is split into a **full snapshot** (`wb_snapshot_json`: scene geometry, catalog, wiring, and the high-water marks `uart_seq`/`gpio_seq`/`diag_rev`/`scene_rev`/`epoch`) and an incremental **delta snapshot** (`wb_snapshot_delta_json`: volatile pin/part state plus only the UART bytes, GPIO events, and diagnostics appended since the shell's acknowledged marks). The shell refetches a full scene only on boot, session replacement, epoch change (firmware load/reset), scene-rev change (mutation), or GPIO truncation; unchanged history payloads are never resent. UART deltas append an exact suffix of Blood's full lossy text, with a `uart_reset` full-text fallback when a split UTF-8 sequence makes the lossy prefix unstable, so the rendered console can never diverge from Blood. All marks stay below 2^53 for exact JSON/BigInt round-trips. Device state is typed: each kind has a Blood `DeviceDescriptor` (variable-length terminals, explicit solver eligibility, property schema) and each part snapshot carries typed per-device `properties[]`. New-part placement policy lives in Blood (`wb_place_part`); the shell forwards catalog clicks only.

## Initial electrical model

The initial solver handles simple series circuits rather than general SPICE simulation:

```text
ESP32 GPIO (3.3 V / 0 V / high-Z) → wire → resistor → LED anode
LED cathode → wire → ESP32 GND
```

- Wires join electrical nodes.
- A resistor is bidirectional and has a configurable resistance (default 220 ohms).
- An LED is directional, with a forward-voltage model (default 2.0 V).
- GPIO output is considered driven only when output-enabled and routed to GPIO output signal 128.
- The solver follows simple paths from a driven GPIO to GND, checks LED orientation, and computes brightness from the remaining voltage and series resistance.
- Invalid loops, missing ground, reverse LEDs, and overcurrent are reported as circuit diagnostics rather than silently ignored.

Button input is deliberately outside this current model. Only direct GPIO → Button → GND is accepted, with released HIGH/pressed LOW under a workbench pull-up assumption. Button terminals, incident wires, and edges are excluded from graph construction, so Button input never becomes an LED current source. Invalid or conflicting topologies are Blood diagnostics and disable all overrides on the affected GPIO. Independent pointer/keyboard sources aggregate in Blood until the last release; failed loads/resets preserve ownership, while successful operations clear it. `pressed` and `input_level` snapshots are separate from output drive and brightness.

The part and pin interfaces are intended to accept later PWM motor and speaker models without changing the CPU API.

## User workflow

1. Open the page: it loads the GPIO2 → 220 Ω resistor → LED → GND example, fetches the matching builder-produced C3 `firmware.elf`, and starts the repeating blinky.
2. Select ESP32-C3 or ESP32-C6 to load that chip's demo, or use **Open ELF** / **Load demo ELF** for firmware loading.
3. Optionally add parts from the catalog, drag them, and click two terminals to wire them; **Load blinky** restores the example.
4. Run, pause, reset, or single-step. Inspect PC, instruction count, GPIO events, UART output, and circuit diagnostics while the LED and its halo alternate between bright and dark.
5. Choose **Load input demo** for the paused GPIO2 LED + GPIO4 Button + UART-echo fixture. Hold the Button by pointer or with Space/Enter on the focused canvas; release on pointer up/cancel/capture loss or blur. Submit exact UTF-8 through the serial form. Input and `pressed` state change immediately, but LED/UART output changes only when firmware executes.

The canvas glow is a display-only perceptual mapping of Blood's brightness value; JavaScript does not calculate current, brightness, wiring, input topology, or pin state.

## Verification boundaries

- Core: uncached Blood tests plus real C3/C6 builder ELFs on the native CLI.
- Web Blood logic: uncached tests for ELF loading, stepping, parts/wires, LED orientation, missing ground, resistor brightness, and overcurrent.
- Wasm: build the actual browser artifact and call its exported API with Node or a browser; do not infer Wasm compatibility from native tests.
- Browser: serve the project over HTTP, load the real Wasm and firmware, and use real-time Chrome DevTools verification to sample lit/dark LED and halo pixels, capture screenshots, require repeated UART/GPIO cycles, and check pause/resume. The 23-check input suite additionally drives real pointer/Space/Enter/serial-form/file events, checks paused input versus post-step LED/UART behavior, exercises every release path, verifies multi-source failed-load ownership and exact binary UART output, proves fatal-loop cancellation and transactional input-demo HTTP/ELF failure with the old firmware advancing, rejects stale firmware/diagram/session completions, checks stale file cleanup and immediate UART DOM clearing, and rejects Button diagram export without a download.
- Artifacts: `shell_tests/artifact_verify.mjs` compares the shipped Wasm and mock with fresh Blood build/codegen output; builder acceptance tests byte-compare all six shipped ELFs with fresh O1 builds.
- Boundary: `shell_tests/boundary_verify.mjs` guards against direct GPIO injection, solver constants, placement math/counters in the shell, JavaScript writes to electrical snapshot fields, and localStorage keys other than the theme choice; behavioral Wasm/Chrome tests remain necessary because a static grep is not a correctness proof. Foundation gates: `shell_tests/foundation_verify.mjs` (real-Wasm delta transport, placement export, static theme/truthful-label checks) and `shell_tests/foundation_browser_verify.mjs` (Chrome: theme default/switching/persistence, responsive layouts, truthful labels, live delta transport).
