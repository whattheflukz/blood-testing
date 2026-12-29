# Blood ESP32 Builder

Blood-only firmware builder for the ESP32-C3/C6 emulator-first vertical slice. Project-side implementation is Blood (`.blood`); the builder invokes `blood`, Clang, LLD, and LLVM utilities as external tools. Linker scripts are configuration, and the builder emits only the approved reset/ABI assembly glue.

## Usage

```sh
cd builder
blood run -- --chip c3 --target ../target --out ../build/c3
blood run -- --chip c6 --target ../target --out ../build/c6
```

Defaults are `--chip c3 --target ../target --out ../build/<chip> --opt 1`.

Supported options:

- `--chip c3|c6`
- `--target PATH` — target Blood package directory
- `--out DIR` — artifact directory
- `--opt 0|1` — Clang optimization level; both are exercised by the Phase 2 and Phase 3 fixtures
- `--entry NAME` — explicit target entry, for example `blood_esp32_target.phase2.c3_main`, `blood_esp32_target.phase3.c3_input`, or `blood_esp32_target.phase3.c3_main`

Produced files include `firmware.elf`, `user-rv.ll`, `user-rv.o`, `link.ld`, and the frontend IR under `ir/`. The builder reports the reset entry, selected Blood main symbol, and output path.

The refreshed Phase 3 images can be reproduced with:

```sh
blood run -- --chip c3 --target ../target --entry blood_esp32_target.phase3.c3_input --out ../build/c3/input
blood run -- --chip c6 --target ../target --entry blood_esp32_target.phase3.c6_input --out ../build/c6/input
blood run -- --chip c3 --target ../target --entry blood_esp32_target.phase3.c3_main --out ../build/c3/trap
blood run -- --chip c6 --target ../target --entry blood_esp32_target.phase3.c6_main --out ../build/c6/trap
```

## Supported Blood version (compatibility contract)

**Validated against Blood 0.0.26** (`blood 0.0.26 (#6e0bc36b, store vintage #33f2e756)`).

The IR retargeting shim depends on version-specific details of wasm32 IR emission:

- the wasm32 datalayout and `target-features` formats;
- the `@export` wrapper marker (`"wasm-export-name"`);
- Blood symbol mangling (`blood$<pkg>_<entry>$<hash>`);
- shard naming and the location of global definitions;
- the `inttoptr` plus `load`/`store` raw-pointer pattern; and
- the generated wrapper's direct `fastcc` call to its Blood callee.

The builder checks `blood --version` and warns on a mismatch. A mismatch does not fail the build by itself; raw-IR validation, strict post-transform validation, and final ELF checks must still pass. Untested versions can still expose heuristic transform bugs.

### Two-stage IR validation

Raw validation rejects wasm intrinsic calls, thread-local global definitions, and `i128` outside the datalayout. It warns on dead external declarations and `available_externally` functions rather than rejecting declarations that the freestanding transform can legally remove or replace.

After transformation, executable references to host TLS, export/arena frames, wasm allocation, `blood_alloc`/`blood_free`, and `llvm.trap` are errors. Floating-point code and varargs are also rejected in the current RV32IMC/RV32IMAC subset. Dead external declarations may remain, but the final linked ELF must have no undefined symbols.

These checks are heuristic line-based scanners, not a full LLVM verifier. String payloads and comments are excluded from pattern matching. The volatile pass is likewise heuristic rather than a complete interprocedural SSA dataflow analysis.

Subprocess stdout/stderr is forwarded on both success and failure, so clang/lld warnings are not discarded. Final alias-aware ELF validation reports the concrete `ElfError` variant or `AccessFault` fields before converting the failure to the builder's generic malformed-input error.

## Pipeline

```text
blood build <entry> --emit ir --target wasm32-unknown
  → locate the shard defining the discovered Blood entry symbol
  → validate raw IR
  → harvest referenced, self-contained blame/string/empty-buffer constants
  → retarget IR and strip generated host export wrappers
  → record the exact Blood callee for each of the 20 default runtime C symbols
    (plus the one explicit Phase 3 handler only for phase3.*_main entries)
  → append _blood_reset/_blood_return and C tail trampolines as module asm
    (plus fixture-only Phase 3 CSR/register-frame glue when requested)
  → validate the freestanding IR
  → clang --target=riscv32-unknown-none-elf -march=rv32imc_zicsr|rv32imac_zicsr \
           -mabi=ilp32 -O0|-O1 -msmall-data-limit=0 -fno-builtin \
           -ffunction-sections -fdata-sections -c
  → ld.lld -T <rendered chip script> --gc-sections --no-relax
  → reject undefined symbols and validate the actual ELF with core::elf_load
```

Only the entry shard and explicitly harvested constant definitions are compiled. The upstream Blood `rt.ll` and standard-library shards are not generally retargeted or linked.

### IR retargeting

| wasm32/frontend IR | Freestanding RV32 treatment |
|---|---|
| `target datalayout` | `e-m:e-p:32:32-i64:64-n32-S128` |
| `target triple` | `riscv32-unknown-none-elf` |
| `target-features` | `+m,+c,+zicsr` (C3) or `+m,+a,+c,+zicsr` (C6) |
| raw-pointer `load`/`store` | volatile access, using the documented heuristic tracker |
| `@llvm.used` | stripped; linker `EXTERN` directives are the explicit GC roots |
| generated `@export` wrappers | stripped, including their host TLS/arena frames |
| allowed runtime wrappers | exact Blood callee recorded for a frameless C tail trampoline |
| `available_externally` definitions | emitted as internal definitions for O0 links |
| Blood runtime/Phase 3 bodies referenced only by module asm | hidden external definitions so O1 cannot delete them |
| referenced `.fn_*`, `.blame_*`, `__blood_buf_empty` declarations | replaced only by self-contained definitions harvested from frontend shards |

The volatile transform tracks selected `inttoptr`-derived values through `getelementptr`, `bitcast`, `addrspacecast`, `phi`, and `select`. It can miss pointers passed through calls, stored and reloaded, or hidden in complex PHI networks. It can also mark non-MMIO raw-pointer accesses volatile. These are explicit compatibility-shim limits, not a general LLVM pass.

Constant harvesting is intentionally narrow. Initializers that reference other globals are not recursively harvested; unresolved dependencies fail validation or the final undefined-symbol check. This is not a general implementation of every Blood blame/string path.

## Linker memory map

`builder/src/linker.blood` renders each script from `blood_esp32_core.ChipProfile`, the same profile used by the MMU and ELF loader. Physical partitions are disjoint after C3 IRAM/DRAM alias normalization:

1. text: 128 KiB;
2. data/BSS, including read-only data placed in the data window: remaining RAM;
3. initialized-data LMA: 64 KiB;
4. heap reservation: 16 KiB; and
5. stack reservation: 16 KiB.

The C3 IRAM base `0x4038_0000` and DRAM base `0x3fc8_0000` differ by `0x70_0000`; equal window-relative offsets denote the same physical bytes. C6 uses one unified RAM window. These are emulator-first direct-boot partitions, not a flash/bootloader memory map.

Both scripts define `_data_load`, `_data_start`, `_data_end`, `_bss_start`, `_bss_end`, `_heap_start`, `_heap_end`, `_stack_start`, and `_stack_top`, check region overflow and contiguity, and root all 20 runtime symbols explicitly. The heap symbols reserve address space only; no allocator is implemented.

## Emulator-first reset and halt (NOT hardware boot)

The ELF entry is `_blood_reset`, emitted as minimal module assembly. It establishes `sp` from `_stack_top`, preserves the incoming `ra`, and enters the selected Blood main through `_blood_return`.

Supported Blood entries explicitly call `blood_esp32_target.runtime.reset(tx_mask)`. That Blood body:

- copies `.data` from its actual LMA to its VMA;
- zeroes `.bss`;
- verifies the initialized runtime magic word; and
- verifies that the BSS UART-mask word was cleared, then installs the chip-specific mask.

The emulator still seeds SP and `ra = 0xffffffff` before entering an ELF for compatibility with legacy raw images. `_blood_return` restores that incoming address, so the sentinel halt remains a fallback rather than the required main-return convention. A returned `a0 & 0xff` becomes the emulator exit code.

This is not hardware boot. There is no reset vector, flash image, cache/MMU setup, clock/PLL configuration, or automatic general-purpose Blood runtime startup. Arbitrary new entries must explicitly use the supported reset path.

## Freestanding runtime surface

`target/src/runtime.blood` implements the algorithms in Blood. The builder replaces generated host wrappers with 20 explicit RV32 C-symbol trampolines:

- `memcpy`, `memmove`, `memset`, `memcmp`, and `strlen`;
- `_exit` and `__blood_blame`;
- the listed Blood assertion/overflow/requires/shift/arena/heap/UTF-8 trap reporters; and
- `_blood_abi_probe`.

Public runtime entry points use fixed 32-bit scalar arguments and results for RV32 ILP32. The ABI fixture calls through the actual linked C symbols, including ten scalar arguments with arguments 9 and 10 passed on the C stack. This does not establish a general `fastcc`/C ABI for floats, varargs, large structs, or arbitrary signatures.

Trap reporters emit a fixed allocation-free UART record and then remain in a nonreturning polling loop. `__blood_blame` reports and returns. Polling uses the installed C3 ten-bit or C6 eight-bit TX-count mask; reset-internal failures pass the chip mask directly, and a regression covers C3 count `0x100`. Public C trap entries expect the supported reset path to have run. If called before reset, they use a conservative ten-bit fallback rather than a chip-exact C6 mask. These are emulator-first diagnostics, not RISC-V machine-trap vectoring. Arena/heap trap names do not imply that an allocator exists.

## Phase 3 fixture-only trap glue

The default 20-symbol runtime surface is unchanged. An additional `blood_esp32_rt_phase3_handler` mapping is accepted only for the explicit Phase 3 handler, and `phase3_glue` is emitted only when the entry prefix contains `.phase3.` and ends in `_main$`. Input entries and default/Phase 2 entries do not emit or require it.

For those trap entries only, module assembly provides `_blood_phase3_install`, one deliberate `_blood_phase3_illegal` word (`0xffffffff`) followed by a resume path, fixed one-scalar CSR helpers, and `_blood_phase3_handler`. The handler uses a 128-byte frame to save/restore the 30 integer registers other than x0/sp, calls the exact harvested Blood body, then executes `mret`. The Blood body records cause/PC/mtval/mstatus, advances `mepc` by four, and checks the resumed result. This is narrow fixture/reset/trap/ABI glue, not a general runtime or arbitrary C ABI.

## Verification

From the repository root:

```sh
blood check --all-errors
BLOOD_NO_VERDICT_CACHE=1 blood test --release
```

`builder/src/phase2_acceptance_tests.blood` builds and executes real ELFs through `blood_esp32_core.Machine`:

- C3 and C6, at O0 and O1, for memory/reset/ABI and deliberate-trap matrices;
- initialized-data and BSS words poisoned after ELF loading and before the first instruction;
- indirect calls through the linked C trampolines, overlapping moves, zero-length edges, and the ten-argument ABI probe;
- `PHASE2 OK\n` followed by a clean sentinel halt with exit code 42 for the memory/reset/ABI fixture;
- exact `Blood trap kind=0x00000004 a=0x00001234 b=0x00005678\n` output followed by the expected nonreturning instruction-limit path for the trap fixture; and
- the default C3/C6 blinky as a regression fixture.

`builder/src/phase3_input_acceptance_tests.blood` and `phase3_trap_acceptance_tests.blood` extend the same real-build/real-machine matrix:

- C3 and C6 at O0/O1 echo binary RX `[00, 41, 80, ff]` exactly once and map released/pressed GPIO4 to GPIO2 LOW/HIGH output, with host assertions for persistent `output_enable` and signal-128 `func_sel`;
- the deliberate illegal instruction enters the Blood handler and resumes through `mret`, with exact `PHASE3 OK\n` and exit 42;
- host-side checks independently inspect final `mcause`, `mepc`, `mtval`, `mtvec`, and `mstatus`, while a non-leaf Blood fixture preserves twelve distinct live register/stack values across the trap;
- default and input artifacts are explicitly checked for absence of all `_blood_phase3_*` symbols; and
- every shipped default/input/trap ELF is byte-compared with its fresh O1 acceptance build to reject stale artifacts.

The acceptance tests inspect every linked artifact for undefined symbols, exactly one definition of each default runtime symbol, and absence of host export/arena/TLS definitions. Separate LLVM inspection of the refreshed images confirms no undefined symbols, no deliberate illegal word/`mret` in default/input images, and exactly one deliberate illegal word/`mret`/`mtvec` write/`mepc` write plus the expected `tp` save/restore pair in each trap image.

## Remaining limitations

- No general allocator, TLS, owned `str`, `Vec`, `Box`, or standard-library runtime. A heap reservation and allocation-failure trap names are not allocator support.
- No floats, varargs, i128, or arbitrary large-argument/struct C ABI support. Unsupported executable paths are rejected rather than silently emulated.
- Phase 3 supports synchronous M-mode traps and host-injected UART RX/GPIO input only. Interrupts, nested traps, WFI, timers, flash/ROM, production reset, electrical input timing, and real-hardware boot remain unimplemented.
- The Phase 3 trap glue is restricted to explicit fixture entries; it is not a general Blood trap runtime or arbitrary ABI.
- The IR transform, volatile tracking, wrapper discovery, and constant harvesting remain Blood-version-sensitive heuristics.
- UART trap reporting, host input, and the memory map are emulator-first; they have not been validated on physical ESP32 hardware.
