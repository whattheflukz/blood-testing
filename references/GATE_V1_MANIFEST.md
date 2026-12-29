# Gate v1 Artifact Manifest

SHA-256 hashes of the shipped ELF artifacts covered by reference gate version 1.
Recorded 2026-12-28 from the `implement-the-first-xiao-esp32-c6` worktree.

These are Blood-builder outputs, not independent reference images. The
`assert_shipped_elf_fresh` checks in the Phase 2/3 acceptance tests already
byte-compare shipped artifacts against fresh O1 builds; this manifest records
the expected hashes for external inspection and gate versioning.

```
build/c3/firmware.elf        99a2f2d2691783034ac05bf890bfd96ebb292fc8d1cd7917538ba904fbdb2aea
build/c6/firmware.elf        e6c18766e9e1ae09269604a097dfe34e7e4d57d08e7e778b80880f74dcb28f81
build/c3/input/firmware.elf  65ca25b46b8f06e439f4f99467ac21c74d2c41c629aed398974ae460ea3897a4
build/c6/input/firmware.elf  81fa953c15e065893d6dcdba83833b9a623e22f034cd00fb324b372396226796
build/c3/trap/firmware.elf   6372c3791bd01700a8f50658151f15cf40f1959ebaa7ce6a71b92431da6c8b9f
build/c6/trap/firmware.elf   dc2304c39edfa30b23b30fb5b2b2d4e71f7bb57d169d717d3364a123570fb449
```

Toolchain: Blood 0.0.26 (#6e0bc36b, store vintage #33f2e756), Clang/LLD
(riscv32-unknown-none-elf), builder opt level 1.
