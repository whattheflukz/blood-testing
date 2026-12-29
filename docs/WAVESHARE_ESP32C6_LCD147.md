# Waveshare ESP32-C6-LCD-1.47 Board Support

Status: **Board contract, ST7789 GPIO driver, C6 direct-boot builder/loader,
and real-image emulator acceptance are implemented. Physical hardware
validation has NOT been performed and no firmware has been flashed. The LCD
entry keeps the backlight OFF and is explicitly NOT hardware-ready.**

## 1. Scope and honest status

This milestone adds the Waveshare ESP32-C6-LCD-1.47 board contract
(`target/src/waveshare_board.blood`, namespace
`blood_esp32_target.waveshare_board`) and a core board identity
(`Board.WaveshareEsp32C6Lcd147` in `core/src/board.blood`). It is
independent of — and does not modify — the XIAO ESP32-C6 contract in
`target/src/board.blood`.

- **No physical validation has been performed.** The mapping below is
  derived from Waveshare's official documentation/schematic (audited by the
  main session); it has not been confirmed against a physical board.
- **No firmware has been flashed.** The Blood builder now produces both
  RAM-resident emulator ELFs and C6 raw direct-boot images. The core loads and
  executes the latter in the emulator; this is not a hardware boot or flashing
  approval. `core/src/esp_image.blood` separately parses/validates ESP images.
- **The LCD entry is emulator-only.** `target/src/lcd_main.blood` disables and
  read-checks TIMG0, requests GPIO latch/route levels before any ROM delay,
  initializes the panel, streams a four-bar RGB565 pattern, and enters a local
  non-returning loop on both success and failure. RWDT/super-watchdog state,
  TIMG1 handoff, live ROM-delay calibration, early-copy coherence, and LEDC
  clock/reset polarity remain hardware-readiness gates.
- **The backlight is OFF.** No software or hardware PWM option has passed the
  project's electrical safety review. The emulator verifies the color bytes
  and pixels, but visible physical illumination is not claimed.
- **Flash-size documentation discrepancy:** Waveshare's docs describe an
  **FH4/4MB** variant. The user reports an **FH8/8MB** module, and the prior
  ROM capture's `pkg=1`/`flash_cap=2` values are consistent with esptool's
  FH8/8 MiB capability mapping. This is capability evidence plus a user
  assertion, **not independent physical flash-ID/SFDP proof**; the mismatch
  with the published board documentation remains unresolved and must not be
  hidden.
- **Physical header variant unconfirmed:** base SKU **28563** versus the
  "-M" header SKU **30381** physical variant remains unconfirmed. The U2
  pinout below follows the official documentation; which physical header
  variant is on the user's board has not been verified.

Official sources audited for this contract:

- Product page: <https://www.waveshare.com/esp32-c6-lcd-1.47.htm>
- Documentation: <https://docs.waveshare.com/ESP32-C6-LCD-1.47>
- Resources and documents: <https://docs.waveshare.com/ESP32-C6-LCD-1.47/Resources-And-Documents>
- ESP-IDF guide: <https://docs.waveshare.com/ESP32-C6-LCD-1.47/ESP-IDF>
- Schematic: <https://files.waveshare.com/wiki/ESP32-C6-LCD-1.47/ESP32-C6-LCD-1.47_schemetics.pdf>

## 2. U2 external header — full 18-position table

The U2 header has 18 positions. 15 are digital (each carries one GPIO);
3 are power (no GPIO). Source: official Waveshare docs/schematic.

| Pos | Silkscreen | GPIO | Notes |
|-----|-----------|------|-------|
| 1 | BOOT | GPIO9 | Strapping pin, active-low boot button |
| 2 | IO18 | GPIO18 | General purpose |
| 3 | IO19 | GPIO19 | General purpose |
| 4 | IO20 | GPIO20 | General purpose |
| 5 | IO23 | GPIO23 | General purpose |
| 6 | USB_N | GPIO12 | Native USB D- |
| 7 | USB_P | GPIO13 | Native USB D+ |
| 8 | RXD | GPIO17 | UART0 RX |
| 9 | TXD | GPIO16 | UART0 TX |
| 10 | VCC_5V | — | 5V power input (no GPIO) |
| 11 | GND | — | Ground (no GPIO) |
| 12 | 3V3 | — | Regulated 3.3V (no GPIO) |
| 13 | IO0 | GPIO0 | General purpose |
| 14 | IO1 | GPIO1 | General purpose |
| 15 | IO2 | GPIO2 | General purpose |
| 16 | IO3 | GPIO3 | General purpose |
| 17 | IO4 | GPIO4 | Shared with TF_CS (TF-card chip select) |
| 18 | IO5 | GPIO5 | Shared with TF_MISO (TF-card MISO) |

RESET is **CHIP_PU**, not a GPIO — it is not on this header as a GPIO.

## 3. Internal peripherals (not on the U2 header)

| Peripheral | GPIO | Notes |
|-----------|------|-------|
| LCD MOSI (ST7789) | GPIO6 | Shared with TF MOSI |
| LCD SCLK (ST7789) | GPIO7 | Shared with TF SCLK |
| LCD CS | GPIO14 | Dedicated LCD chip select |
| LCD DC | GPIO15 | Data/command select |
| LCD RST | GPIO21 | LCD reset |
| LCD backlight (BL) | GPIO22 | **Must stay <=50% duty** (see safety) |
| RGB WS2812B data | GPIO8 | RMT/precise timing required; NOT plain GPIO |
| TF MOSI | GPIO6 | Shared with LCD MOSI |
| TF SCLK | GPIO7 | Shared with LCD SCLK |
| TF MISO | GPIO5 | On U2 pos 18 (IO5) |
| TF CS | GPIO4 | On U2 pos 17 (IO4); separate from LCD CS |

LCD panel: **172x320 ST7789** (`LCD_WIDTH=172`, `LCD_HEIGHT=320`).

The LCD and TF card **share the SPI bus** (MOSI GPIO6, SCLK GPIO7) but have
**separate chip selects** (LCD CS GPIO14, TF CS GPIO4). At most one device may
be selected at a time; both may be deselected. `is_shared_lcd_tf_spi_gpio()` in the contract
recognizes the shared pins explicitly.

Internal/not-on-U2 GPIOs: **6, 7, 8, 14, 15, 21, 22**
(`is_board_internal_gpio()`). GPIO4, GPIO5, and GPIO9 have board-level
functions but ARE on the U2 header, so they are not "internal".

## 4. Safety notes

- **Project backlight policy <=50%:** the LCD backlight (GPIO22) must stay at
  or below 50% duty during this project's bring-up. The contract encodes that
  conservative policy as `LCD_BACKLIGHT_MAX_PERMILLE = 500` with
  `backlight_per_mille_is_safe()`. The vendor reference API accepts 0-100%;
  the 50% cap is this project's deliberate safety policy, not a claim about
  the panel's absolute hardware maximum.
- **TF-card formatting safety:** the TF socket shares the SPI bus with the
  LCD. Do not format, partition, or write the TF card during bring-up, and
  never drive both chip selects simultaneously — incorrect CS handling on
  the shared bus can corrupt card data. Treat the card as read-only. The
  emulator checks register-level arbitration only in its fresh-reset model;
  held/stale-pad and electrical arbitration are not proven.
- **RGB LED (GPIO8)** needs precise (RMT-style) timing; bit-banging it as a
  plain GPIO will not produce valid WS2812B frames.

## 5. Core board profile — identity/diagnostics only (limitation)

`core/src/board.blood` adds `Board.WaveshareEsp32C6Lcd147`:

- chip: ESP32-C6 (`Chip.C6`)
- canonical slug: `waveshare-esp32c6-lcd-1.47`
- underscore alias: `waveshare_esp32c6_lcd_1_47`
- human name: `Waveshare ESP32-C6-LCD-1.47`
- `edge_gpio_count()` = 15, `has_pad_contract()` = true

**Limitation (unchanged from the XIAO milestone):** core board selection is
**identity/diagnostics only**. Selecting `--board
waveshare-esp32c6-lcd-1.47` in the emulator selects the generic C6
`ChipProfile` plus board identity metadata. It does **not** enforce the
target package's pad contract, does **not** restrict which GPIOs firmware
may access, and does **not** model board peripherals (LCD, RGB, TF socket,
backlight). `Board.GenericC6`, `Board.XiaoEsp32C6`, and
`Board.WaveshareEsp32C6Lcd147` produce byte-identical emulation results for
the same ELF, differing only in the diagnostic banner. The pad contract in
`target/src/waveshare_board.blood` is consumed only by target-package Blood
tests, not by the emulator or web workbench.

Emulator usage:

```sh
# Board-aware invocation (C6 implied)
blood run -- --board waveshare-esp32c6-lcd-1.47 --elf ../build/c6/firmware.elf

# Underscore alias also accepted
blood run -- --board waveshare_esp32c6_lcd_1_47 --elf ../build/c6/firmware.elf

# Conflict detection: board implies c6, explicit --chip c3 is rejected
blood run -- --board waveshare-esp32c6-lcd-1.47 --chip c3 --elf ...  # error
```

## 6. LCD driver and executed emulator evidence

The allocation-free target driver uses mode-0, MSB-first GPIO bit-banging with
a conservative 5 µs half-period. That is an engineering choice, **not** a
validated equivalent of the vendor's nominal 12 MHz hardware SPI. The init
sequence matches the inspected Waveshare driver, including the one-byte D0
command, initial empty RAMWR, final MADCTL 0x48, and DISPON. ROM delay calls
are synthetic emulator requests, not physical timing evidence.

The test image draws four 16-row bars (red, green, blue, white), 172 pixels
wide at Y=128..191. Controller coordinates are X=34..205, Y=128..191. The
acceptance decoder checks:

- 67 init bytes + 11 pattern-header bytes + 22,016 pixel bytes = **22,094**
  decoded GPIO-latch protocol bytes;
- **11,008** exact RGB565 pixels and every expected decoded protocol byte;
- **353,530** ROM delay requests totaling **1,887,635 µs**;
- TF_CS GPIO4 HIGH after configuration and never low afterward, LCD_CS GPIO14
  as the only asserted chip select, and backlight GPIO22 LOW throughout;
- the exact four-write TIMG0 unlock/clear/commit/relock journal and final
  enable/flashboot readback mask;
- per-instruction manual GPIO route and IO_MUX checks after each pin is
  configured, plus effective TF_CS-high/backlight-low checks on every high SCLK;
- unchanged PCR words, evidence that all three PCR words were read, and ROM
  frequency update/readback at 160 MHz;
- the actual non-inlined halt symbol in the final ELF, an exact repeating PC
  cycle of at least two periods, and a fresh decoder snapshot after the soak.

These checks are limited to the **fresh-reset register model**. Pad hold,
stale peripheral ownership, analog behavior, and failure at each configuration
step are not modeled. “Safe” pin wording here means requested latch/route state
after `configure_pins`, not proof for held or stale hardware.

`builder/src/lcd_acceptance_tests.blood` builds and executes the real
`blood_esp32_target.lcd_main.main` direct-boot entry at O1 and O0. The
unsupported-clock run must observe all three PCR reads, enter the non-inlined
failure wrapper, and then prove the same halt-cycle property with zero ROM
updates, delays, or display bytes. Final register state has TF_CS/LCD_CS high,
backlight low, and panel reset low. These are emulator results only.

### Gates remaining before any hardware write

1. A separately approved hardware procedure must address held/stale pads and
   partial configuration failure. Before any hardware safety claim, clear and
   read back hold/route/enable/level for TF_CS, backlight, and every bus pin.
   The current entry does not establish that boundary and must not be treated
   as safe on such a handoff.
2. A separately approved read-only hardware gate must establish the live
   TIMG1/RWDT/super-watchdog, PCR/ROM-clock, and LEDC state. TIMG0 register
   readback alone does not prove watchdog cessation.
3. The final link map and early-copy/coherence requirements must be reviewed;
   no RTC-fast executable copy, cache/PMA change, or flash unlock is approved
   by this slice.
4. Backlight requires a new safety review and physical duty/fault validation.
   The current entry deliberately does not implement PWM.
5. Only after those gates can an exact image SHA-256, port, offset,
   prepared/wire sizes, erase/write/verify range, and rollback plan be presented
   for fresh explicit flashing approval. No board access is authorized by this
   document.

## 7. Tests

- `builder/src/lcd_acceptance_tests.blood`: 3 tests. Two long-running native
  tests build the actual LCD entry at O1/O0 and check register-level protocol,
  pixels, routes, PCR evidence, and exact halt cycles; O1 also executes the
  unsupported-clock failure path. The helper test rejects noncycles and bad
  routes. `builder/src/direct_boot_tests.blood` separately rejects corrupted
  entry/text/gap/appended bytes and oversized hex metadata.
- `target/src/hal/st7789.blood`, `gpio.blood`, `clocks.blood`, and `timg.blood`:
  pure geometry/color/cap arithmetic, GPIO route algebra, fail-closed clock
  decoding, and watchdog transforms/addresses. ROM bindings are exercised by
  the real-image tests; `core/src/rom_services.blood` contains the ROM-service
  tests. Core models add pin decoding, PCR-read journals, and bounded TIMG
  write-journal coverage.
- `target/src/waveshare_board.blood`: 24 tests covering every pad mapping
  (forward/reverse), power pads having no GPIO, position numbers 1-18,
  mutual round-trip, no duplicate digital GPIOs, 18 positions / 15 digital,
  id/label/parse, internal peripheral constants, LCD 172x320 dimensions,
  backlight max <= 500 per-mille, shared LCD/TF SPI pins with separate chip
  selects, internal-GPIO recognition, and `validate_contract()`.
- `core/src/board.blood`: extended existing tests plus a new Waveshare
  board-profile composition test (existing tests unchanged).
- `emulator/src/cli_tests.blood`: 5 new tests (canonical slug, equals form,
  underscore alias, matching C6, conflicting C3 rejection).
- `builder/src/reference_gate_tests.blood`: 1 new additive test proving the
  existing Blood C6 ELF runs identically under
  `BoardProfile.for_board(WaveshareEsp32C6Lcd147)` with the expected UART
  greeting (`hello from Blood on ESP32-C6\nLED ON\n`). This is emulator
  self-consistency only, **not** hardware/reference validation.
- `core/src/esp_image.blood`: 29 synthetic parser/validator tests. A temporary
  Blood host harness also validated the official factory app, the existing
  backup app, and the existing backup bootloader, including checksum and
  SHA-256 metadata; no reference firmware was executed.
- `builder/src/esp_image_fixture_tests.blood` and
  `references/fixtures/c6-ram.esp`: 2 permanent tests using a small
  esptool-5.7.0-generated C6 image, with independent checksum/digest
  provenance and corruption rejection. See `references/README.md`.

## 8. What is explicitly NOT done

- No physical hardware validation, visible-backlight claim, or flashing.
- No held/stale-pad, analog, or per-step partial-configuration safety model;
  the fresh-reset register evidence must not be presented as those proofs.
- No emulator enforcement of the pad contract (core is identity-only; see
  section 5).
- No RGB, wireless, or TF-card functionality. TF_CS is held HIGH in the
  register model to protect the shared bus; the card remains out of scope.
- No hardware-ready watchdog/clock/LEDC initialization and no real write
  driver. The direct-boot path is emulator-validated only.
- The FH4/4MB documentation versus the user-reported FH8/8MB module and
  capability-consistent `flash_cap=2` evidence remains unresolved without
  physical flash-ID/SFDP detection; the physical header variant (SKU 28563
  vs 30381) is also unconfirmed.
