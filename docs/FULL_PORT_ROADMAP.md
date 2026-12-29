# Full port roadmap

Status: **Phases 1–3 are implemented and verified as documented slices. The workbench foundation/UI and XIAO ESP32-C6 board-contract slices are also implemented and verified; general runtime, interrupts, physical boot, device verticals, and coverage-driven parity remain future work**. This remains an emulator-first vertical slice, not a claim of a full Blood toolchain, complete ESP32 model, general standard-library runtime, hardware boot, interrupt support, or Wokwi replacement.

## Current verified gate

The current C3/C6 blinky, freestanding fixtures, synchronous-trap/input fixtures, and Wokwi-inspired workbench have:

- **344/344 uncached workspace Blood tests passing**: 44 builder, 29 target, 164 core, 21 emulator, and 86 web;
- Phase 2 memory/reset/ABI and deliberate-trap matrices plus Phase 3 input and illegal-instruction/MRET matrices passing on **both chips at O0 and O1**;
- initialized-data and BSS poison tests, indirect calls through real linked C trampolines, a ten-scalar-argument ABI probe, clean exit 42 with `PHASE2 OK`, and exact UART trap output;
- Phase 3 binary RX echo (`00 41 80 ff` exactly once), active-low GPIO4 → GPIO2 LED transitions with `output_enable`/`func_sel` checks, and a Blood trap handler that checks cause/PC/mtval/mstatus, advances `mepc`, resumes through `mret`, and preserves a twelve-value non-leaf register/stack canary;
- shipped C3/C6 trap ELFs halting after **1,050 instructions**, with exit 42 and exact `PHASE3 OK` output;
- **15/15 original Node Wasm groups**, **6/6 diagram groups**, **9/9 foundation Node groups**, both real-Wasm input chip matrices, shell smoke/boundary guards, **18/18 existing Chrome checks**, **23/23 input Chrome checks**, and **14/14 foundation Chrome checks**;
- byte-for-byte freshness comparisons for all six shipped ELFs against fresh O1 builds, plus reproducible fresh-build/codegen comparisons for `workbench.wasm` and `mock_snapshot.js`;
- XIAO ESP32-C6 D0–D10/power-pad contract tests, 21 emulator CLI tests, matching artifact hashes, and native `--board xiao-esp32c6` versus generic-C6 UART smoke with conflicting board/chip rejection;
- native 400,000-instruction default-firmware runs on both chips producing the greeting and `LED ON → LED OFF → LED ON`, then stopping at the intended instruction limit;
- acceptance inspection for runtime definitions/host leakage plus separate LLVM inspection confirming no undefined symbols, no deliberate illegal word/`mret` in default/input images, and exactly one deliberate illegal word/`mret`/`mtvec` write/`mepc` write in each trap image;
- native and Wasm sharing `blood_esp32_core`; and
- CPU, peripherals, parts, wiring, button topology, circuit evaluation, serialization, and simulation state in Blood, with JavaScript limited to browser hosting, rendering, and event forwarding.

Every later milestone must rerun these gates and add objective acceptance tests. A demo alone is not completion: coverage matrices, real reference inputs, malformed-input tests, and regression tests are required. No implementation-time estimates are implied by the phase numbers.

## Established boundaries

### Toolchain/runtime

- Blood 0.0.26 rejects RISC-V targets. The builder still retargets wasm32 IR through a version-sensitive compatibility shim; it is not a RISC-V Blood backend or compiler fork.
- Phase 2 removes the supported fixtures' dependence on O1 deleting unresolved paths: real O0 and O1 links execute successfully, generated host wrappers are replaced by minimal trampolines to Blood bodies, and final ELFs have no undefined symbols.
- Raw and post-transform validation remain heuristic. Executable host TLS/frame/allocator calls, `llvm.trap`, floats, and varargs are rejected; dead declarations can remain with diagnostics.
- The supported entries call `runtime.reset` explicitly to copy `.data` and clear `.bss`. This is not yet automatic runtime initialization for arbitrary Blood programs.
- A heap address range is reserved, but there is no allocator, TLS setup, owned `str`, `Vec`, `Box`, or general standard-library support.
- Only fixed 32-bit scalar runtime C boundaries are implemented and tested, including one ten-argument probe. Floats, varargs, i128, large structs, and arbitrary `fastcc`/C signatures remain unsupported.
- Phase 3's additional CSR/register-frame glue is emitted only for explicit `phase3.*_main` fixture entries. The default 20-symbol runtime surface is unchanged, and default/input artifacts are tested to contain no Phase 3 glue.
- The C3 linker, MMU, and ELF loader now share one alias-aware physical map with disjoint text, data/BSS, data-LMA, heap-reservation, and stack-reservation ranges.

### Emulator/hardware

- RV32I/M/C, C6 A, counter Zicsr, and the Phase 3 machine-trap CSR subset are present. Synchronous M-mode exception entry and `mret` are implemented; interrupts, nested traps, WFI, flash/ROM, production privilege modes, and production reset are not.
- FENCE and FENCE.I currently share a permissive no-op path. Single-hart FENCE can be a no-op, but legal/illegal decoding and FENCE.I semantics need explicit tests.
- ECALL/EBREAK, illegal instructions, and implemented fetch/load/store exceptions vector through `mtvec` with `mepc`/`mcause`/`mtval`/`mstatus` state. Direct and vectored synchronous exceptions enter `mtvec.BASE`; invalid vectors and nested exceptions are fatal emulator errors after state is recorded. `mepc` names the faulting PC, so a resuming handler must advance it explicitly.
- Phase 2 trap reporters still print a fixed UART record and do not return. They are separate from the new RISC-V exception-entry path.
- UART TX drains instantly; UART RX is a 128-byte host-injected transactional queue with destructive FIFO reads and chip-specific STATUS masks. GPIO input is a host-injected level with independent valid/mask state. Timers, PWM, buses, displays, radios, electrical serial timing, and other peripherals remain separate large milestones.
- The reset stub and memory map are emulator-first. No physical-hardware or QEMU boot has been run.
- The XIAO ESP32-C6 target contract maps D0–D10, power pads, and board-internal GPIOs from Seeed's published documentation. The emulator accepts `--board xiao-esp32c6`, but this currently selects C6 plus board identity/diagnostics only: it does not enforce the target-side pad mapping, restrict GPIO, or model XIAO peripherals. Reference gate v1 covers six Blood-built ELFs and is a self-consistency gate, not an independent esp-hal/ESP-IDF reference. See `docs/XIAO_ESP32C6.md` and `references/README.md`.

### Workbench

- The Blood/JS boundary is intact and the explicit diagram subset round-trips. LED, resistor, and momentary Button parts plus UART RX input are present. Typed device descriptors/property schemas, variable-terminal readiness, Blood-owned placement, and per-device snapshot properties now provide the foundation for later device verticals. Three responsive themes (Dark graphite default, Clean hardware lab, Bright modular) are toggleable; only the theme preference is persisted. Circuit persistence, an editable build workflow, bus devices, displays, motors, sensors, and a debugger remain absent.
- Buttons support only direct GPIO → button → GND, either A/B orientation, active-low with a workbench pull-up assumption. Invalid/conflicting topologies are diagnosed; button terminals/wires are excluded from the LED current solver and never become current sources. Reset/load releases momentary state.
- Button-containing diagram export fails explicitly because buttons remain outside the documented diagram subset. Protocol 2 keeps full snapshots for scene geometry/catalog/wiring and sends volatile state plus only appended UART/GPIO/diagnostic changes, with epoch/scene revision resynchronization and split-UTF-8 reset handling. Canvas redraw, bounded event windows, and larger scenes still need performance work. Status labels report the modeled subset and mark baud unmodeled rather than claiming electrical correctness.
- Wokwi compatibility must be based on real fixtures and an explicit mapping table; unknown parts, attributes, and connections must produce diagnostics rather than disappearing silently. No full Wokwi interoperability is claimed.

### Reference dependencies

Blood, Clang/LLD, LLVM utilities, and wasm-ld are installed. Rust/Cargo/rustup and RISC-V GCC are not installed, and no ready esp-hal example ELF is present. Real reference-firmware gates therefore require either an explicitly approved toolchain installation or trusted, versioned prebuilt fixtures.

## Phases

### Phase 1 — Foundation sprint (complete)

1. **Toolchain shim hardening** (`builder/`): inventory unsupported IR patterns, add compatible validation, document the Blood 0.0.26 contract, and add pipeline/disassembly regressions.
2. **Minimal Zicsr counters** (`core/`): implement all six CSR opcodes for `mcycle`, `minstret`, their high halves, and read-only `mhartid`, including explicit-write precedence over retirement increments.
3. **Diagram subset** (`web/`): Blood-owned import/export for the documented Wokwi `diagram.json` devkit/LED/resistor subset, with transactional diagnostics and minimal JS file/download hosting.

**Exit gate: met at Phase 1.** Phase 2 intentionally changed the firmware layout and hashes, then reran the native, Wasm, and Chrome behavioral gates listed above. Phase 1 did not claim general runtime support, machine traps, or real Wokwi interoperability.

### Phase 2 — Freestanding memory and runtime foundations (complete)

#### Implemented and verified scope

- **Shared memory map:** `core/src/chip.blood` is the canonical profile for linker rendering, MMU alias handling, and ELF validation. C3's `0x70_0000` IRAM/DRAM view difference is normalized to physical offsets; C6 uses unified RAM.
- **Transactional ELF loading:** the loader preflights all segments before mutation, handles split LMA/VMA data footprints separately, rejects alias-aware overlaps and invalid entries, and retains a loader-side BSS-zero fallback. Reset poison tests prove that firmware initialization does not merely rely on that fallback.
- **Reset/return path:** minimal module assembly establishes the stack and preserves the incoming return address. Supported Blood entries call `runtime.reset` to copy initialized data, zero BSS, and verify/install runtime state words. The emulator sentinel remains a documented fallback.
- **Freestanding algorithms:** Blood implements `memcpy`, `memmove`, `memset`, `memcmp`, `strlen`, fixed trap reporting, `_exit`, blame reporting, and an ABI probe. Twenty explicit C symbols use minimal tail trampolines to the exact harvested Blood callees; generated host TLS/arena wrappers are not linked.
- **Constant and validation support:** referenced self-contained blame/string/empty-buffer constants can be harvested from frontend shards. Strict post-transform checks and final undefined-symbol/ELF-loading gates reject unsupported executable paths rather than relying on optimization to erase them.
- **Review regressions:** PHI incoming values now propagate raw-pointer volatility with SSA-name boundaries, and tracking is cleared at every function definition. Trap UART polling uses the exact C3 ten-bit/C6 eight-bit mask after reset and directly threads the chip mask through reset-internal failures; a STATUS count of `0x100` has a focused C3 regression test.
- **ISA regression:** compressed `C.ADDI4SPN` immediate bits 2/3 were corrected; parcel `0x0854` now decodes and executes as `sp+20`, with a regression test.

#### Acceptance evidence

- The memory/reset/ABI fixture passes on C3 and C6 at O0 and O1 after both runtime state words are poisoned post-load. It checks zero-length operations, memory results, both overlap directions, comparisons, string length, reset state, and ten scalar C arguments; it prints `PHASE2 OK` and halts cleanly with exit code 42.
- The deliberate-trap fixture passes on both chips at both optimization levels with exactly `Blood trap kind=0x00000004 a=0x00001234 b=0x00005678`, followed by the expected nonreturning instruction-limit path.
- Default C3/C6 blinky behavior passes natively at 400,000 instructions and through the real Wasm/Node and Chrome workbench gates.
- Acceptance ELFs are inspected with LLVM utilities for symbols, physical ranges, trampolines, host/TLS leakage, recursive memory calls, and unexpected trap instructions.

#### Remaining limits (not hidden by the Phase 2 label)

- No general allocator/TLS/runtime, owned strings/collections, floats, varargs, i128, arbitrary struct ABI, or automatic initialization for arbitrary entries.
- No machine-trap vectoring, interrupts, production reset, flash/clock setup, hardware boot, or physical-hardware validation.
- Public C trap entries expect reset to have installed the chip UART mask. Calling them before reset uses a conservative ten-bit fallback, not a chip-exact C6 mask; reset-internal failures already use the exact supplied mask.
- The IR/volatile/wrapper/constant transforms remain heuristic and Blood-version-sensitive.
- Phase 2 memory/trap fixtures execute in the native Blood-core acceptance matrix; the browser regression fixture is the default blinky and diagram circuit, not a separate Phase 2 fixture suite.

### Phase 3 — Real traps and interactive input (implemented slice; not a full-port completion claim)

#### Implemented and verified scope

- **Synchronous machine traps:** `mstatus`, `mtvec`, `mscratch`, `mepc`, `mcause`, and `mtval` join the existing counter CSRs. Implemented causes are instruction-fetch 0/1, illegal instruction 2, breakpoint 3, load 4/5, store 6/7, and M-mode ECALL 11. Direct/vectored synchronous exceptions enter `mtvec.BASE`; `mret` returns to `mepc`. Invalid vectors and nested exceptions are fatal after recording state. WFI and reserved SYSTEM encodings remain illegal.
- **Explicit fixture glue:** Clang uses `rv32imc_zicsr`/`rv32imac_zicsr` and matching target features. Only `phase3.*_main` entries emit the additional install/illegal/CSR/register-frame assembly. The Blood handler owns trap policy and validation; the frame saves/restores 30 integer registers, calls the harvested Blood body, and executes `mret`. Default and input builds retain the original 20-symbol runtime surface and contain no Phase 3 glue.
- **Interactive core input:** GPIO IN is readable at offset `0x3c` with independent host level/valid/mask state. UART FIFO reads destructively pop a 128-byte RX ring; injection is all-or-nothing and STATUS uses the C3 ten-bit/C6 eight-bit RX masks. Low-level ELF reset preserves peripherals, while `Sim.load_firmware` creates a fresh machine and clears host input/RX state.
- **Blood-owned workbench input:** a momentary Button supports either A/B orientation only in a direct GPIO → button → GND topology, released HIGH/pressed LOW under the workbench pull-up assumption. Invalid, indirect, extra-GPIO, and conflicting-button topologies produce diagnostics and disable all overrides on the affected GPIO. Button nodes/wires/edges are excluded from the LED solver. Snapshot `pressed` and `input_level` are separate from output drive/brightness. Independent opaque press sources aggregate in Blood until the last release; successful reset/load clears them, while failed operations preserve ownership.
- **Transactional input demo:** `Sim.load_input_demo` builds a candidate input scene and machine beside the current Sim and commits both only after scene construction and ELF loading succeed. Fetch/ELF failure preserves the old scene, firmware, run state, press sources, and retry image; success preserves the instruction budget and independent diagram-error channel and starts paused.
- **Minimal JS hosting:** pointer and Space/Enter press/release, pointer cancel/capture loss, canvas/window blur, and exact UTF-8 serial-form submission only forward events/bytes to `wb_*` exports. There is no local serial echo and no JavaScript input-topology or electrical decision. JS retains only transient source ownership and generation/handle tokens for async operations; Blood owns effective input and latched fatal state, and JS stops scheduling after `run.failure`.

#### Acceptance evidence

- Real C3/C6 input and trap fixtures pass at O0 and O1. Input tests prove binary RX echo exactly once, active-low button/LED behavior, and persistent `output_enable`/signal-128 routing. Trap tests prove clean exit 42, exact `PHASE3 OK`, independent final `mcause=2`, `mtval=0xffffffff`, `mepc=illegal+4`, `mtvec=handler`, MPP=M, MIE=0, and preservation of twelve non-leaf live values.
- The refreshed shipped trap ELFs each halt after 1,050 instructions with exit 42 and exact `PHASE3 OK`. Default/input ELFs still pass their native, Node Wasm, and Chrome regressions. Every shipped ELF is byte-identical to its fresh O1 acceptance build.
- Real-Wasm input matrices pass on both chips, including transactional input-demo loads, exact `uart_bytes`, lossy console text, no host-side echo, FIFO overflow diagnostics, failed-load source ownership, reset clearing/release, and explicit button-diagram rejection. Real Chrome passes 23/23 input checks: actual pointer/Space/Enter/form/file events, paused `0 → 295 → 0` LED transitions only after stepping, all release paths, multi-source failed-load ownership, binary UART rendering, fatal-loop cancellation, transactional HTTP/ELF failure with the old firmware still advancing, out-of-order firmware/diagram/session rejection, stale file-input cleanup, immediate UART DOM clearing, no download on rejected export, and no runtime exceptions.
- At the Phase 3 gate, the uncached workspace suite passed 281/281, fresh Wasm/mock artifact comparisons passed, and the static shell-boundary guard found no direct GPIO injection, solver constants, or JavaScript writes to electrical snapshot fields.

#### Remaining limits

- No interrupts, nested-trap support, WFI, production privilege modes, interrupt controller, timer, hardware boot, or physical/QEMU validation is claimed.
- GPIO/UART input is host-injected state, not pad electrical modeling or serial timing. Real IO_MUX and pull-up/down behavior remain unmodeled; the Button's pull-up is a documented workbench assumption.
- The trap assembly is explicit Phase 3 fixture glue, not a general Blood runtime/ABI or arbitrary firmware trap runtime. Buttons remain outside the diagram import/export subset and fail export explicitly.

### Phase 3a — Workbench foundation and XIAO board contract (implemented slices)

- **Workbench foundation:** typed Blood device descriptors and properties, variable-terminal readiness, explicit solver eligibility, Blood-owned catalog placement, protocol-2 incremental snapshots, truthful status labels, and three responsive accessible themes with Dark graphite default. The toolstrip wraps without wide/narrow horizontal overflow, and JavaScript remains limited to hosting/rendering/event forwarding.
- **XIAO foundation:** a tested target-side D0–D10/power-pad and internal-GPIO contract, generic core board identities, `--board` CLI parsing/conflict handling, and a versioned gate over all six shipped Blood-built ELFs with recorded SHA-256 hashes.

**Acceptance evidence:** the combined uncached workspace suite passes 344/344; all original and foundation Node/Wasm/diagram/input/artifact gates pass; real Chrome passes 18/18 existing, 23/23 input, and 14/14 foundation checks; native XIAO and generic-C6 runs produce byte-identical UART and conflicting board/chip selection is rejected. Fresh Wasm/mock comparisons still match byte-for-byte.

**Remaining limits:** XIAO board selection currently changes identity/diagnostics only and does not enforce the target-side pad contract. Gate v1 is not an independent reference. No direct-boot image, toolchain installation, serial flashing, physical-hardware validation, or new display/motor/sensor vertical is claimed.

### Phase 4 — General single-threaded Blood runtime

- Define single-hart TLS layout and initialize `tp` before any runtime call, or replace TLS-dependent runtime paths with explicit single-threaded state.
- Replace wasm allocation with a Blood-written freestanding allocator over the defined heap; add allocation-failure behavior.
- Enable owned `str`, `Vec`, and `Box` vertical slices, then expand the standard library by documented conformance groups.
- Continue the compatibility shim only while its validation and version tests are reliable; evaluate an upstream/proper RISC-V backend as a separate architecture milestone. A compiler fork requires explicit scope approval.

**Acceptance:** real Blood programs using allocation and owned strings run on both chips without relying on optimizer-erased symbols; allocation failure and runtime traps are tested; unsupported standard-library areas remain explicit.

### Phase 5 — Timers, interrupts, and real reference firmware

- Add timer/counter MMIO and the appropriate C3 interrupt matrix and C6 PLIC/CLINT models, with cooperative interrupt injection between instructions.
- Add production reset/flash/clock initialization only against a reviewed hardware reference.
- Establish versioned real firmware fixtures or an approved Rust/esp-hal toolchain.

**Acceptance:** a timer interrupt toggles GPIO at a measured rate; an unmodified reference esp-hal or equivalent real firmware ELF boots far enough to produce its documented UART/GPIO behavior on C3 and C6 in native and Wasm. Hardware or QEMU validation is claimed only if actually run.

### Phase 6 — Workbench expansion

1. Save/share and workbench-only persistence after diagram serialization.
2. PWM/analog, motors, and speakers after timer/LEDC/ADC models.
3. I2C/SPI devices and OLED framebuffers after bus controller models.
4. Logic analyzer, register dumps, breakpoints, and trace export using core APIs.
5. Editable source and build workflow after a browser-accessible toolchain or explicitly approved build service exists.
6. More boards, keyboard-only wiring, further accessibility, binary snapshots, and large-state persistence. Responsive layouts, three themes, Blood-owned placement, and protocol-2 deltas are already implemented in the Phase 3a foundation slice.

**Acceptance:** each feature has a real firmware-driven browser test, a malformed-input test where applicable, and a boundary check proving that JavaScript contains no peripheral, wiring, or circuit model.

### Phase 7 — Coverage-driven parity

Remaining peripherals and capabilities (flash controller, USB/JTAG, TWAI, I2S, RMT, ADC/DAC, deep sleep/RTC, radios, LP core/multi-core, debug module, and remaining standard library) are tracked individually in a coverage matrix. “Full port” is used only when the matrix has explicit implemented/tested/deferred status and no unsupported item is hidden by a broad claim.

## Cross-track release checklist

The following is the **current combined foundation gate**; every later phase must rerun and extend it rather than treating these checks as permanent evidence.

- [x] Uncached workspace Blood tests, including new negative and boundary cases (344/344: 44 builder, 29 target, 164 core, 21 emulator, 86 web).
- [x] Real C3 and C6 Phase 2/3 ELFs built at O0/O1 and inspected for undefined symbols and alias-aware segment overlap.
- [x] The same default C3/C6 blinky ELFs executed natively and through Wasm with the shared core; shipped trap ELFs exit 42 after 1,050 instructions with exact output.
- [x] Node Wasm API tests and real-time Chrome interaction tests pass (15 original groups, 6 diagram groups, 9 foundation Node groups, both input chip matrices, 18 existing browser checks, 23 input browser checks, and 14 foundation browser checks).
- [x] Browser boundary preserved: CPU/peripheral/wiring/button-topology/circuit state remains in Blood; the static shell guard and real input events verify the boundary.
- [x] Default/input artifacts contain no Phase 3 trap glue; each trap artifact has exactly one deliberate illegal word, the expected CSR/MRET instructions, and the non-leaf register-canary fixture.
- [x] All six shipped ELFs match fresh O1 builds byte-for-byte; Wasm and mock artifacts match fresh Blood build/codegen output.
- [x] XIAO pad-contract and CLI tests pass, manifest hashes match, native XIAO/generic-C6 UART output is identical, and board/chip conflicts are rejected. The identity-only board-selection limitation is explicit.
- [x] Fatal loops stop, independent Button sources survive failed operations until last release, input-demo scene+firmware commits are transactional, and stale firmware/diagram completions cannot overwrite newer operations or sessions.
- [x] Independent read-only re-review found no remaining blocking/major issue; its final low file-input cleanup finding was fixed and independently confirmed resolved.
- [x] Main review independently reran the combined gates and resolved the XIAO CLI/documentation findings and the web toolstrip overflow before integration; fresh screenshots of all three themes were inspected.
- [x] Documentation lists exact supported behavior, fixtures, versions, artifact hashes, and remaining deferrals.
- [x] No claim of Phase 3/full-port completion, interrupts, real-hardware boot, full standard-library support, general ABI coverage, nested traps, or full Wokwi compatibility without executed evidence.

## Current artifact SHA-256

Recorded after the final 344/344 native suite, fresh artifact comparisons, static ELF inspection, native XIAO/generic-C6 smoke, and 18/18 + 23/23 + 14/14 Chrome runs:

| Artifact | SHA-256 |
| --- | --- |
| `build/c3/firmware.elf` | `99a2f2d2691783034ac05bf890bfd96ebb292fc8d1cd7917538ba904fbdb2aea` |
| `build/c6/firmware.elf` | `e6c18766e9e1ae09269604a097dfe34e7e4d57d08e7e778b80880f74dcb28f81` |
| `build/c3/input/firmware.elf` | `65ca25b46b8f06e439f4f99467ac21c74d2c41c629aed398974ae460ea3897a4` |
| `build/c6/input/firmware.elf` | `81fa953c15e065893d6dcdba83833b9a623e22f034cd00fb324b372396226796` |
| `build/c3/trap/firmware.elf` | `6372c3791bd01700a8f50658151f15cf40f1959ebaa7ce6a71b92431da6c8b9f` |
| `build/c6/trap/firmware.elf` | `dc2304c39edfa30b23b30fb5b2b2d4e71f7bb57d169d717d3364a123570fb449` |
| `web/public/workbench.wasm` | `1b3d7bf1352df3f7a9ed82e7c7a82a5838f1984353dcd610fefa4e07656708eb` |
| `web/public/mock_snapshot.js` | `b9392a2378d21eb2741803684cc463af408bf50e4da1f650326e0f75135bb408` |
