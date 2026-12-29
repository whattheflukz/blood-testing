# Blood ESP32 vertical slice

All implementation source in this repository must be Blood (`.blood`) except for the explicitly approved browser host shell under `web/public/` and test-only Node scripts under `web/shell_tests/`. Do not add Rust, C, Python, or shell implementations. The installed Blood compiler, Clang, LLD, and LLVM binary utilities are external build tools, not project source.

## Browser host-shell exception

The user approved a Blood core + minimal web shell. HTML/CSS/JavaScript is allowed under `web/public/` only for DOM, canvas rendering, pointer/file events, and WebAssembly instantiation. Test-only Node scripts are allowed under `web/shell_tests/` to exercise that host boundary and the real browser UI. The emulator, ELF loader, board/parts/wiring state, circuit evaluation, and simulation stepping must remain in Blood and compile to Wasm. Do not implement a second simulator, electrical model, wiring model, or workbench state in JavaScript anywhere. See `docs/WEB_ARCHITECTURE.md`.

Each directory with `package.blood` is a Blood package. Run `blood check` and `blood test` in the package after edits. Use `blood guide`, `blood guide std`, and `blood guide language` for the installed Blood 0.0.26 syntax and APIs.

## Scope

This is an emulator-first vertical slice, not a full Blood compiler fork or a complete esp-hal/PAC port. The target subset is allocation-free and uses the official Blood frontend plus a Blood-written LLVM IR retargeting/build tool. Document unsupported runtime and hardware-boot limitations rather than hiding them.

## Hardware facts

- ESP32-C3: RV32IMC; UART0 `0x6000_0000`; GPIO `0x6000_4000`.
- ESP32-C6: RV32IMAC; UART0 `0x6000_0000`; GPIO `0x6009_1000`.
- UART FIFO offset `0x00`, STATUS offset `0x1c`; TX FIFO count is bits 16+ (10 bits on C3, 8 on C6).
- GPIO OUT_W1TS `0x08`, OUT_W1TC `0x0c`, ENABLE_W1TS `0x24`; output function select starts at `0x554` and is indexed by pin.
- C3 IRAM `0x4038_0000` and DRAM `0x3fc8_0000` alias the same SRAM by equal window-relative offset (`IRAM_DRAM_OFFSET = 0x700000`, derived from the bases).
- C6 RAM starts at `0x4080_0000` and has no IRAM/DRAM alias offset.

Reference checkouts used during investigation are in `/tmp/blood-upstream`, `/tmp/esp-hal-upstream`, and `/tmp/esp-pacs-upstream`; treat them as read-only references.
