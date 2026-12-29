/* ESP32-C6 raw ROM direct-boot layout (emulator-only vertical slice).
 *
 * The ROM checks two magic words at flash offset 0, maps the raw image at
 * 0x4200_0000 for instruction and data reads, and enters at offset 8.  All
 * file-backed loadable sections use flash CPU addresses as their LMAs (NOLOAD
 * BSS uses its RAM VMA), so llvm-objcopy's binary output starts at flash
 * offset 0 rather than at a VMA/LMA gap.
 *
 * This is not a hardware-ready boot image: there is no clock, cache/PMA,
 * UART, RWTEXT, RTC, or other hardware initialization.  The small entry stub
 * sets SP and enters _blood_reset; the existing Blood reset copies .data and
 * clears .bss with that valid stack.
 */
ENTRY(_esp_bootloader_entry)
EXTERN(_esp_bootloader_entry)
EXTERN(_blood_reset)

/* Explicit GC roots for the Blood freestanding runtime. */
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
    FLASH (rx)    : ORIGIN = __FLASH_BASE__,     LENGTH = __FLASH_SIZE__
    DATA (rw)     : ORIGIN = __DATA_BASE__,      LENGTH = __DATA_SIZE__
    /* Keep the original RAM partition reserved, but do not use its old LMA. */
    DATA_LMA (r)  : ORIGIN = __DATA_LMA_BASE__,  LENGTH = __DATA_LMA_SIZE__
    HEAP (rw)     : ORIGIN = __HEAP_BASE__,      LENGTH = __HEAP_SIZE__
    STACK (rw)    : ORIGIN = __STACK_BASE__,     LENGTH = __STACK_SIZE__
}

PHDRS {
    /* The offset-8 entry stub resides in this LOAD, so it must be executable
     * for any PHDR-respecting ELF inspector/loader as well as for raw ROM
     * direct boot, which ignores ELF permissions. */
    header PT_LOAD FLAGS(5);
    text PT_LOAD FLAGS(5);
    rodata PT_LOAD FLAGS(4);
    data PT_LOAD FLAGS(6);
    bss PT_LOAD FLAGS(6);
}

SECTIONS {
    /* Two LONG words put the first entry instruction at exactly offset 8. */
    .direct_boot.header __FLASH_BASE__ : AT(__FLASH_BASE__) {
        LONG(0xaedb041d)
        LONG(0xaedb041d)
        KEEP(*(.direct_boot.entry))
    } > FLASH :header

    /* Read-only code and data execute in place from the flash window. */
    .text __FLASH_BASE__ + ALIGN(SIZEOF(.direct_boot.header), 64) : AT(ADDR(.text)) {
        _text_start = .;
        KEEP(*(.text.reset))
        *(.text .text.*)
        . = ALIGN(4);
        _text_end = .;
    } > FLASH :text

    .rodata ALIGN(ADDR(.text) + SIZEOF(.text), 64) : AT(ADDR(.rodata)) {
        _rodata_start = .;
        *(.rodata .rodata.*)
        *(.srodata .srodata.*)
        . = ALIGN(4);
        _rodata_end = .;
    } > FLASH :rodata

    /* Initialized data runs from the existing RAM VMA, with its image in flash. */
    .data __DATA_BASE__ : AT(ALIGN(LOADADDR(.rodata) + SIZEOF(.rodata), 4)) {
        _data_start = .;
        *(.data .data.*)
        *(.sdata .sdata.*)
        *(.got .got.*)
        *(.got.plt .got.plt.*)
        . = ALIGN(4);
        _blood_runtime_magic = .;
        LONG(0x42554c46)
        _data_end = .;
    } > DATA :data

    /* NOLOAD keeps BSS out of the raw file; its LMA is deliberately its VMA. */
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
    _flash_image_end = ALIGN(LOADADDR(.data) + SIZEOF(.data), 4);
    _heap_start = ORIGIN(HEAP);
    _heap_end = ORIGIN(HEAP) + LENGTH(HEAP);
    _stack_start = ORIGIN(STACK);
    _stack_top = ORIGIN(STACK) + LENGTH(STACK);
    _ram_start = __RAM_BASE__;
    _ram_end = ORIGIN(STACK) + LENGTH(STACK);
    __global_pointer$ = _data_start + 0x800;

    /DISCARD/ : {
        *(.comment)
        *(.note*)
        *(.eh_frame*)
        *(.riscv.attributes)
    }
}

ASSERT(ADDR(.direct_boot.header) == ORIGIN(FLASH), "direct-boot header VMA mismatch")
ASSERT(LOADADDR(.direct_boot.header) == ORIGIN(FLASH), "direct-boot header LMA mismatch")
ASSERT(SIZEOF(.direct_boot.header) >= 12, "direct-boot header has no entry word")
ASSERT(SIZEOF(.direct_boot.header) <= LENGTH(FLASH), "direct-boot header overflow")
ASSERT(_esp_bootloader_entry == ORIGIN(FLASH) + 8, "direct-boot entry must be at flash offset 8")
ASSERT(ADDR(.text) == LOADADDR(.text), "text must be XIP with matching flash VMA/LMA")
ASSERT(ADDR(.rodata) == LOADADDR(.rodata), "rodata must be XIP with matching flash VMA/LMA")
ASSERT(_text_end <= ORIGIN(FLASH) + LENGTH(FLASH), "flash text overflow")
ASSERT(_rodata_end <= ORIGIN(FLASH) + LENGTH(FLASH), "flash rodata overflow")
ASSERT(ADDR(.data) == ORIGIN(DATA), "data VMA must use the existing RAM region")
ASSERT(LOADADDR(.data) >= ORIGIN(FLASH) && LOADADDR(.data) + SIZEOF(.data) <= ORIGIN(FLASH) + LENGTH(FLASH), "data flash LMA overflow")
ASSERT(_flash_image_end <= ORIGIN(FLASH) + LENGTH(FLASH), "raw flash image overflow")
ASSERT(SIZEOF(.data) <= LENGTH(DATA), "data region overflow")
ASSERT(_bss_end <= ORIGIN(DATA) + LENGTH(DATA), "data/BSS region overflow")
ASSERT(LOADADDR(.bss) == ADDR(.bss), "BSS must be NOLOAD at its RAM address")
ASSERT(_blood_runtime_magic >= _data_start && _blood_runtime_magic < _data_end, "runtime magic outside data")
ASSERT(_blood_runtime_tx_mask >= _bss_start && _blood_runtime_tx_mask < _bss_end, "runtime TX mask outside BSS")
ASSERT(ORIGIN(DATA) + LENGTH(DATA) == ORIGIN(DATA_LMA), "data/RAM-reservation map mismatch")
ASSERT(ORIGIN(DATA_LMA) + LENGTH(DATA_LMA) == ORIGIN(HEAP), "RAM-reservation/heap map mismatch")
ASSERT(ORIGIN(HEAP) + LENGTH(HEAP) == ORIGIN(STACK), "heap/stack map mismatch")
ASSERT(_ram_start == __RAM_BASE__ && _ram_end == __RAM_BASE__ + __RAM_SIZE__, "RAM map mismatch")
ASSERT(_stack_top == __STACK_TOP__, "stack top mismatch")
