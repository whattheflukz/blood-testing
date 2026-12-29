# Reference ELF Gate

This directory documents the versioned reference-ELF emulator gate and the
status of independent (non-Blood) reference artifacts.

## Gate version 1 (current)

The gate is implemented as Blood tests in
[`builder/src/reference_gate_tests.blood`](../builder/src/reference_gate_tests.blood).
Run it with:

```sh
blood test --release
```

### What gate v1 covers

Gate v1 runs every shipped `build/` ELF through `blood_esp32_core.Machine`
and checks exact UART output and halt behavior:

| Artifact | Chip | Expected UART prefix | Halt behavior |
|---|---|---|---|
| `build/c3/firmware.elf` | C3 | `hello from Blood on ESP32-C3\nLED ON\n` | Runs to instruction limit (blinky never returns) |
| `build/c6/firmware.elf` | C6 | `hello from Blood on ESP32-C6\nLED ON\n` | Runs to instruction limit |
| `build/c3/input/firmware.elf` | C3 | `PHASE3 INPUT\n` | Runs to instruction limit (polled loop) |
| `build/c6/input/firmware.elf` | C6 | `PHASE3 INPUT\n` | Runs to instruction limit |
| `build/c3/trap/firmware.elf` | C3 | `PHASE3 OK\n` (exact) | Clean halt, exit code 42 |
| `build/c6/trap/firmware.elf` | C6 | `PHASE3 OK\n` (exact) | Clean halt, exit code 42 |

Additionally, gate v1 verifies that the C6 default ELF loads and runs
identically under the `Board.XiaoEsp32C6` board profile (which composes the
generic C6 `ChipProfile`).

### What gate v1 is NOT

Gate v1 is a **Blood self-consistency gate**. All six ELFs are built by the
Blood builder from Blood source in `target/`. The gate detects regressions in
the builder, linker, runtime, and emulator, but it cannot detect systematic
errors shared by all three (for example, a wrong UART register offset that is
consistently used by the HAL, the emulator MMU, and the trap reporter).

## Independent reference ELF: BLOCKED

An independent reference ELF — one compiled from esp-idf, esp-hal, or another
non-Blood toolchain — would catch systematic errors that a self-consistency
gate cannot. No such artifact is available in this environment:

| Requirement | Status |
|---|---|
| Rust toolchain (`rustc`, `cargo`) | Not installed |
| `espup` / esp-rs toolchain | Not installed |
| ESP-IDF (`idf.py`) | Not installed |
| Prebuilt esp-idf/esp-hal C6 ELF | None found in `/tmp/esp-hal-upstream`, `/tmp/esp-pacs-upstream`, or the repository |
| Authorization to install a toolchain | **Not granted** |

The reference checkouts at `/tmp/esp-hal-upstream` and `/tmp/esp-pacs-upstream`
contain only source code and unrelated test fixtures (a ULP co-processor ELF
and ESP-IDF bootloader image partitions). None is a runnable ESP32-C6
application ELF suitable as an emulator reference.

### Exact approvals required to unblock

Any one of the following would enable an independent reference gate:

1. **Provide a prebuilt ELF**: The user supplies an ESP32-C6 application ELF
   (e.g. an esp-hal `hello_world` or ESP-IDF `blink` compiled for
   `riscv32imac-unknown-none-elf`) along with its expected UART output. The
   gate can then run it without any toolchain installation.
2. **Authorize toolchain installation**: The user explicitly approves
   installing either the Rust esp-rs toolchain (via `espup`) or ESP-IDF, and
   authorizes compiling a minimal reference application. This is a
   hardware-unchanging but system-changing action that requires explicit
   approval.
3. **Authorize use of an external reference ELF**: The user identifies an
   existing approved ELF artifact (with provenance and expected output) that
   can be added to `references/`.

Until one of these approvals is granted, the gate remains a self-consistency
check and this blocker stands. No reference result is fabricated.

## Physical hardware validation: NOT PERFORMED

No physical hardware testing has been performed. The XIAO ESP32-C6 board
contract in `target/src/board.blood` is verified against Seeed Studio's
published documentation (wiki Pin Map table), not against the physical board.
No firmware has been flashed to any device. See `docs/XIAO_ESP32C6.md` for
the proposed (unapproved) hardware validation procedure.
