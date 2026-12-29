# XIAO ESP32-C6 Board Support

Status: **Milestone 1 — board contract and emulator foundation complete.
Physical hardware validation NOT performed. No firmware flashed.**

Date: 2026-12-28
Worktree: `implement-the-first-xiao-esp32-c6`

## 1. Verified board contract

The XIAO ESP32-C6 board contract lives in
[`target/src/board.blood`](../target/src/board.blood), separate from the
generic C6 chip profile in `core/src/chip.blood`.

### Verified pad-to-GPIO mapping

Source: Seeed Studio wiki "Pin Map" table at
<https://wiki.seeedstudio.com/xiao_esp32c6_getting_started/> (retrieved
2026-12-28), cross-checked against the pin-multiplexing page at
<https://wiki.seeedstudio.com/xiao_pin_multiplexing_esp32c6/>.

| XIAO pad | GPIO | Default function | Alternate function |
|----------|------|-----------------|-------------------|
| D0 | GPIO0 | GPIO, ADC | LP_GPIO0 |
| D1 | GPIO1 | GPIO, ADC | LP_GPIO1 |
| D2 | GPIO2 | GPIO, ADC | LP_GPIO2 |
| D3 | GPIO21 | GPIO | SDIO_DATA1 |
| D4 | GPIO22 | I2C SDA | SDIO_DATA2 |
| D5 | GPIO23 | I2C SCL | SDIO_DATA3 |
| D6 | GPIO16 | UART TX | — |
| D7 | GPIO17 | UART RX | — |
| D8 | GPIO19 | SPI SCK | SPI_CLK |
| D9 | GPIO20 | SPI MISO | SPI_MISO |
| D10 | GPIO18 | SPI MOSI | SPI_MOSI |
| 5V | — | Power input/output (VBUS) | — |
| 3V3 | — | Regulated 3.3V output (700mA) | — |
| GND | — | Ground | — |

### Board-internal GPIOs (not broken out to edge pads)

Also verified from the same wiki Pin Map table:

| Function | GPIO | Notes |
|----------|------|-------|
| BOOT button | GPIO9 | Strapping pin for download boot mode |
| User light LED | GPIO15 | Onboard user LED |
| RF switch port select | GPIO14 | Antenna selection (ceramic vs UFL) |
| RF switch power | GPIO3 | RF switch power control |
| JTAG MTMS | GPIO4 | JTAG pad on board back |
| JTAG MTDI | GPIO5 | JTAG pad on board back, ADC capable |
| JTAG MTCK | GPIO6 | JTAG pad on board back, ADC capable |
| JTAG MTDO | GPIO7 | JTAG pad on board back |
| EN (reset) | CHIP_PU | Reset button, not a GPIO |

### Explicit unknowns (NOT verified)

The following are **not** verified and must not be relied upon without
further checking against the official schematic
(`XIAO-ESP32-C6_v1.0_SCH_PDF_24028.pdf`) or physical measurement:

1. **Physical pad ordering on the PCB edge.** The logical pad names (D0-D10,
   5V, 3V3, GND) and their GPIO mapping are verified, but the physical
   top-to-bottom ordering of pads on each side of the board is not encoded
   in the contract.
2. **USB serial interface details.** The ESP32-C6 has a built-in USB
   Serial/JTAG controller. The wiki confirms USB is used for programming and
   `Serial` monitor, but the exact USB-UART bridge topology (native USB vs
   external bridge chip) and its GPIO routing are not verified from the
   sources consulted.
3. **UART0 default baud rate and clock source after ROM boot.** The ROM
   bootloader configures UART0 for download mode at a specific baud; the
   application must reconfigure UART0 for its own use. The exact register
   sequence for baud rate setting on C6 is not yet implemented in the Blood
   HAL.
4. **Flash size and mapping.** The wiki states 4MB flash on the chip. The
   esp-bootloader-direct-boot reference maps 16MB of flash XIP address space
   at `0x42000000` on C6. The actual usable flash size on a specific XIAO
   board variant should be confirmed.
5. **Strapping pin states during normal (non-download) boot.** GPIO9 is the
   BOOT button, but the complete strapping pin matrix for C6 boot mode
   selection is not encoded.

### Blood tests

`target/src/board.blood` contains 19 tests covering:
- Every digital pad's GPIO mapping (forward and reverse)
- Power pads having no GPIO
- Mutual inverse consistency of pad↔GPIO mapping
- No two pads sharing a GPIO
- Default function assignments (UART/I2C/SPI/GPIO/ADC/power)
- Pad id/label strings and parsing (including rejection of invalid ids)
- Board-internal GPIO recognition
- Mapping validation (accepting correct, rejecting wrong/missing/extra
  assignments)
- Onboard constant values

## 2. Core board-profile support

[`core/src/board.blood`](../core/src/board.blood) adds a minimal generic
`Board` enum and `BoardProfile` struct:

- `Board.GenericC3`, `Board.GenericC6` — bare chip profiles (backward
  compatible with existing `--chip c3|c6` usage)
- `Board.XiaoEsp32C6` — composes the generic C6 `ChipProfile` with XIAO board
  identity (11 edge GPIO pads, pad contract present)

The emulator CLI (`emulator/src/main.blood`) now accepts `--board`:

```sh
# Board-aware invocation
blood run -- --board xiao-esp32c6 --elf ../build/c6/firmware.elf

# Backward-compatible chip invocation (unchanged behavior)
blood run -- --chip c6 --elf ../build/c6/firmware.elf

# Conflict detection: board implies c6, explicit --chip c3 is rejected
blood run -- --board xiao-esp32c6 --chip c3 --elf ...  # error
```

No changes were made to `web/**`. The web workbench continues to use its own
board model in `web/src/board.blood`.

### Board-selection limitation (important)

`--board xiao-esp32c6` currently selects **the C6 chip profile plus board
identity and diagnostic metadata only**. It does **not**:

- enforce the XIAO pad-level contract from `target/src/board.blood` (the
  emulator cannot consume target-package code);
- restrict which GPIO numbers firmware may access (the full generic C6
  GPIO register surface remains available regardless of board selection);
- model XIAO-specific peripherals (onboard user LED on GPIO15, BOOT button
  wiring on GPIO9, RF switch on GPIO3/GPIO14, USB-serial bridge topology);
- alter MMIO behavior in any way — `Board.GenericC6` and
  `Board.XiaoEsp32C6` produce byte-identical emulation results for the same
  ELF, differing only in the diagnostic banner line.

Pad-level validation in the emulator would require moving the pad contract
into `core` or a new shared package so both target firmware and the emulator
can consume it. That refactor is explicitly out of scope for this milestone.
The board contract in `target/src/board.blood` is currently consumed only by
target-package Blood tests, not by the emulator or web workbench.

## 3. Reference-ELF emulator gate (gate v1)

See [`references/README.md`](../references/README.md) for full details.

**Gate v1 is a Blood self-consistency gate, not an independent reference.**
It runs all six shipped `build/` ELFs through `blood_esp32_core.Machine` and
checks exact UART output and halt behavior. Tests live in
`builder/src/reference_gate_tests.blood`.

**Blocker for independent reference:** No Rust toolchain, no ESP-IDF, no
prebuilt esp-idf/esp-hal C6 application ELF exists in this environment, and
installing one is not authorized. See `references/README.md` section
"Independent reference ELF: BLOCKED" for the exact approvals required.

## 4. Physical reset-to-UART path review

### 4.1 What the current Blood builder produces

The existing builder produces an **emulator-first, RAM-resident ELF**:

- All sections (text, rodata, data, bss) are linked to RAM addresses
  (`0x4080_0000`+ on C6).
- Entry point is `_blood_reset`, a builder-emitted stub that sets SP from
  `_stack_top` and calls the Blood `main`.
- `runtime.reset()` copies `.data` from its LMA (also in RAM) and zeroes
  `.bss`.
- There is no flash image header, no bootloader, no partition table, no clock
  configuration, no cache/MMU setup.

This image **cannot boot on physical hardware**. The ESP32-C6 ROM bootloader
expects either:

1. A standard ESP-IDF image (magic byte `0xE9` at flash offset 0x0, segment
   headers, entry point in the image header) loaded by the ROM + 2nd-stage
   bootloader, or
2. A direct-boot image (ESP32-C6 supports ROM direct boot with magic at
   flash offset 0x0, flash XIP-mapped at `0x42000000`).

### 4.2 Minimal physical boot path: direct boot (proposed)

The simplest physical boot path for the ESP32-C6 is **ROM direct boot**,
as demonstrated by the `esp-bootloader-direct-boot` crate (read-only
reference at `/tmp/esp-hal-upstream/esp-bootloader-direct-boot/`).

Key facts from that reference (ESP32-C6):

| Item | Value |
|------|-------|
| Magic offset in flash | `0x0` |
| Flash XIP base (instruction + data) | `0x42000000` |
| Flash XIP length mapped by ROM | 16 MB (`0x1000000`) |
| RAM base | `0x40800000` |
| RAM end | `0x4087E610` (matches existing C6 profile) |
| RTC fast memory | `0x50000000`, 16 KB |
| IRAM/DRAM alias offset | 0 (unified RAM, matches existing profile) |

The direct-boot entry stub (which the ROM jumps to) must:

1. Be located at the flash XIP address corresponding to flash offset 0x8
   (magic is at 0x0, entry at magic+8).
2. Copy read-write sections from their flash LMA to their RAM VMA using a
   linker-generated copy table (no stack available yet).
3. Set up the stack pointer.
4. Jump to the application entry point.

Read-only code and data can execute in place (XIP) from flash at
`0x42000000`+.

### 4.3 Gap analysis: what is missing for physical boot

| Component | Status | Notes |
|-----------|--------|-------|
| Board pad contract | **Done** | `target/src/board.blood` |
| Core board profile | **Done** | `core/src/board.blood` |
| Emulator `--board` flag | **Done** | `emulator/src/main.blood` |
| Emulator gate v1 | **Done** | `builder/src/reference_gate_tests.blood` |
| UART0 polled TX HAL | **Exists** | `target/src/hal/uart.blood` (emulator-validated only) |
| GPIO HAL | **Exists** | `target/src/hal/gpio.blood` (emulator-validated only) |
| Direct-boot linker script | **Not started** | Needs flash XIP + RAM regions, copy table |
| Direct-boot entry stub | **Not started** | Needs flash-resident copy loop + SP setup |
| Direct-boot magic header | **Not started** | Magic value at flash offset 0x0 |
| UART0 baud rate/clock config | **Not started** | ROM leaves UART in download-mode config |
| CPU clock/PLL configuration | **Not started** | ROM sets a default; application may need more |
| Flash-to-binary conversion | **Not started** | Needs objcopy + write at offset 0x0 |
| Flashing tool | **Not available** | `espflash`/`esptool.py` not installed; not authorized |

### 4.4 What was implemented natively (this milestone)

Only the portion that can be built and tested without flashing:

1. **Board contract** with full Blood test coverage (deliverable 1).
2. **Core/target board-profile support** usable from the emulator CLI
   (deliverable 2).
3. **Versioned emulator gate** running shipped ELFs (deliverable 3, with
   independent-reference blocker documented).

No flash-image generation, no entry stub, no clock configuration was
implemented. These require either hardware testing or additional tooling
that is not yet authorized.

### 4.5 Proposed image (NOT built, NOT flashed, requires approval)

If the direct-boot path is approved, the proposed image would be:

```
File:    xiao-esp32c6-direct-boot.bin
Format:  Raw binary (objcopy -O binary from ELF), no ESP-IDF image header
Flash:   Written at offset 0x0 via espflash write-bin or esptool.py
Layout:  +0x0000  Direct-boot magic (4 bytes, value TBD from ROM docs)
         +0x0008  Entry stub (_blood_direct_boot_entry)
         +0x0100+ Read-only code/rodata (XIP at 0x42000000+)
         ...      Copy table for RW sections
         ...      RW data LMA (copied to RAM at boot)
```

**Expected UART observation** (if UART0 is configured for 115200 8N1 on
GPIO16/GPIO17, or via the USB Serial/JTAG controller):

```
hello from Blood on ESP32-C6
LED ON
LED OFF
LED ON
...
```

**This output is predicted from the emulator, not observed on hardware.**

### 4.6 Proposed serial port discovery and commands (NOT executed)

```sh
# 1. Discover the serial port (read-only)
ls /dev/ttyACM* /dev/ttyUSB* 2>/dev/null
ls /dev/serial/by-id/ 2>/dev/null

# 2. Enter download boot mode (physical action on the board):
#    - Hold the BOOT button
#    - Connect USB cable (or press RESET while holding BOOT)
#    - Release BOOT

# 3. Verify the port appears, then flash (REQUIRES EXPLICIT APPROVAL)
#    espflash write-bin 0x0 xiao-esp32c6-direct-boot.bin
#    OR
#    esptool.py --port /dev/ttyACM0 write-flash 0x0 xiao-esp32c6-direct-boot.bin

# 4. Monitor UART output (read-only)
#    espflash monitor
#    OR
#    screen /dev/ttyACM0 115200
#    OR
#    cat /dev/ttyACM0
```

### 4.7 Rollback and safety notes

1. **No erase, flash, or firmware download has been performed.** The board's
   existing firmware (if any) is untouched.
2. **Direct boot can be permanently disabled** via the `DIS_DIRECT_BOOT`
   eFuse. This fuse **must not be burned**. The proposed procedure does not
   touch eFuses.
3. **Rollback**: If a direct-boot image is flashed and fails to boot, the
   board can be recovered by entering download mode (hold BOOT, press RESET)
   and flashing a known-good image (e.g. an Arduino blink sketch via Arduino
   IDE, or `espflash erase-flash` followed by a standard ESP-IDF image).
4. **Flash wear**: Repeated flashing cycles consume flash write endurance.
   Minimize flash cycles during bring-up.
5. **The BOOT button (GPIO9) and user LED (GPIO15) have board-level
   functions.** Firmware should not reconfigure these GPIOs without
   understanding the board-level impact.
6. **RF switch GPIOs (GPIO3, GPIO14)** control the antenna path. Driving
   these incorrectly could affect RF performance but is unlikely to damage
   hardware.

## 5. Test results

All tests run from the repository root on 2026-12-28:

```sh
blood check --all-errors          # ok: check
BLOOD_NO_VERDICT_CACHE=1 blood test --release
# ok: 310 passed, 0 failed (baseline before changes: 281)
```

New tests added: 29 (19 board contract + 6 core board profile + 4 gate v1).

Emulator CLI manually verified:
- `--board xiao-esp32c6` loads and runs the C6 blinky ELF, producing the
  expected UART greeting.
- `--chip c6` (backward compatibility) works identically.
- `--board xiao-esp32c6 --chip c3` correctly rejects the conflict.

## 6. Approvals needed next

| # | Action | Why |
|---|--------|-----|
| 1 | Review and approve the board contract mapping against the physical board | Confirm wiki-sourced mapping matches the actual hardware |
| 2 | Approve independent reference ELF path (provide prebuilt ELF, or authorize toolchain installation) | Unblock the independent reference gate |
| 3 | Approve direct-boot image development (linker script + entry stub in Blood) | Enable physical boot path implementation |
| 4 | Approve flashing tool installation (`espflash` or `esptool.py`) | Required for any hardware validation |
| 5 | Approve specific flash/erase operations on the physical board | Hardware-changing action; main session reviews image + port with user first |
