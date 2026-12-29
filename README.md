# Blood ESP32

An experimental ESP32-C3/C6 emulator written in Blood, with a small browser workbench for wiring up LEDs and buttons.

It runs RV32IMC/RV32IMAC firmware with UART, GPIO, and synchronous traps. The browser workbench has three switchable themes and incremental snapshots. The browser shell only handles rendering and events; the emulator and circuit logic stay in Blood and compile to Wasm.

This is still a vertical slice. Interrupts, real hardware boot, a general Blood runtime, and most peripherals are not implemented yet.

## Try the demo

Prebuilt firmware and the browser Wasm are included. Serve the repository root:

```sh
python3 -m http.server 8000 --bind 127.0.0.1
```

Then open <http://127.0.0.1:8000/web/public/index.html>.

## Build and test

You’ll need Blood 0.0.26, Clang/LLD, LLVM utilities, and Node.js.

```sh
blood check --all-errors
BLOOD_NO_VERDICT_CACHE=1 blood test --release
```

See the [builder guide](builder/README.md) for firmware commands, the [web guide](web/README.md) for the browser API, the [XIAO notes](docs/XIAO_ESP32C6.md) for board support and its limits, and the [roadmap](docs/FULL_PORT_ROADMAP.md) for verification details. The separate [Marrow](https://github.com/whattheflukz/marrow) project experiments with a fixed-capacity Blood executor.
