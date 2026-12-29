/* ESP32-C6 Blood emulator-first memory layout.
 *
 * Tokens are rendered by builder/src/linker.blood from core ChipProfile.
 * C6 has one unified RAM window with no IRAM/DRAM alias. Text, data/BSS,
 * DATA_LMA, HEAP, and STACK are disjoint physical ranges.
 *
 * This is not a hardware flash/boot image. _blood_reset is emitted by the
 * Blood builder and preserves the emulator's sentinel-return fallback.
 */
ENTRY(_blood_reset)

/* Explicit GC roots for the Blood freestanding runtime. */
EXTERN(_blood_reset)
EXTERN(memcpy)
EXTERN(memmove)
EXTERN(memset)
EXTERN(memcmp)
EXTERN(strlen)
EXTERN(_exit)
EXTERN(__blood_blame)
EXTERN(__blood_trap_assertion_failed)
EXTERN(__blood_trap_assertion_failed_id)
EXTERN(__blood_trap_integer_overflow)
EXTERN(__blood_trap_integer_overflow_id)
EXTERN(__blood_trap_overflow_among)
EXTERN(__blood_trap_requires_violation)
EXTERN(__blood_trap_requires_violation_id)
EXTERN(__blood_trap_shift_out_of_bounds)
EXTERN(__blood_trap_shift_out_of_bounds_id)
EXTERN(__blood_trap_arena_out_of_memory)
EXTERN(__blood_trap_heap_budget_exceeded)
EXTERN(__blood_trap_utf8_boundary)
EXTERN(_blood_abi_probe)

/* ESP32-C6 mask-ROM services (esp-rom-sys esp32c6.rom.ld). */
PROVIDE(ets_delay_us = 0x40000040);
PROVIDE(ets_get_cpu_frequency = 0x40000044);
PROVIDE(ets_update_cpu_frequency = 0x40000048);

MEMORY {
    IRAM (rx)     : ORIGIN = __TEXT_BASE__,      LENGTH = __TEXT_SIZE__
    DATA (rw)     : ORIGIN = __DATA_BASE__,      LENGTH = __DATA_SIZE__
    DATA_LMA (r)  : ORIGIN = __DATA_LMA_BASE__,  LENGTH = __DATA_LMA_SIZE__
    HEAP (rw)     : ORIGIN = __HEAP_BASE__,      LENGTH = __HEAP_SIZE__
    STACK (rw)    : ORIGIN = __STACK_BASE__,     LENGTH = __STACK_SIZE__
}

PHDRS {
    text PT_LOAD FLAGS(5);
    rodata PT_LOAD FLAGS(4);
    data PT_LOAD FLAGS(6);
    bss PT_LOAD FLAGS(6);
}

SECTIONS {
    .text : {
        _text_start = .;
        KEEP(*(.text.reset))
        *(.text .text.*)
        _text_end = .;
    } > IRAM :text

    .rodata : {
        _rodata_start = .;
        *(.rodata .rodata.*)
        *(.srodata .srodata.*)
        _rodata_end = .;
    } > DATA :rodata

    .data : {
        _data_start = .;
        *(.data .data.*)
        *(.sdata .sdata.*)
        *(.got .got.*)
        *(.got.plt .got.plt.*)
        . = ALIGN(4);
        _blood_runtime_magic = .;
        LONG(0x42554c46)
        _data_end = .;
    } > DATA AT> DATA_LMA :data

    .bss (NOLOAD) : AT(ADDR(.bss)) {
        _bss_start = .;
        *(.bss .bss.*)
        *(.sbss .sbss.*)
        *(COMMON)
        . = ALIGN(4);
        _blood_runtime_tx_mask = .;
        . += 4;
        _bss_end = .;
    } > DATA :bss

    _data_load = LOADADDR(.data);
    _data_lma_end = _data_load + SIZEOF(.data);
    _heap_start = ORIGIN(HEAP);
    _heap_end = ORIGIN(HEAP) + LENGTH(HEAP);
    _stack_start = ORIGIN(STACK);
    _stack_top = ORIGIN(STACK) + LENGTH(STACK);
    _ram_start = ORIGIN(DATA) - LENGTH(IRAM);
    _ram_end = ORIGIN(STACK) + LENGTH(STACK);
    __global_pointer$ = _data_start + 0x800;

    /DISCARD/ : {
        *(.comment)
        *(.note*)
        *(.eh_frame*)
        *(.riscv.attributes)
    }
}

ASSERT(_text_end <= ORIGIN(IRAM) + LENGTH(IRAM), "text region overflow")
ASSERT(_bss_end <= ORIGIN(DATA) + LENGTH(DATA), "data/BSS region overflow")
ASSERT(SIZEOF(.data) <= LENGTH(DATA_LMA), "data load image overflow")
ASSERT(ORIGIN(IRAM) + LENGTH(IRAM) == ORIGIN(DATA) + __IRAM_DRAM_OFFSET__, "text/data map mismatch")
ASSERT(ORIGIN(DATA) + LENGTH(DATA) == ORIGIN(DATA_LMA), "data/LMA map mismatch")
ASSERT(ORIGIN(DATA_LMA) + LENGTH(DATA_LMA) == ORIGIN(HEAP), "LMA/heap map mismatch")
ASSERT(ORIGIN(HEAP) + LENGTH(HEAP) == ORIGIN(STACK), "heap/stack map mismatch")
ASSERT(_stack_top == __STACK_TOP__, "stack top mismatch")
