# Narrow read package and SecurityInfo migration

## Status and hardware boundary

`flasher_read` (`blood_esp32_flasher_read`) is a narrow, strict protocol API for
SYNC and GET_SECURITY_INFO evidence. It is **not** a hardware sandbox:
`ReadClient.open` accepts a caller path, open/close can alter termios and
DTR/RTS, and either can reset a board. Repeated open/close is semantically a
reopen. The R1 driver must enforce its own exact-path, single-open, target
identity, and separate physical-effects approval. The lower-level transport
remains general-purpose and write-capable.

The public DTOs are plain forgeable data, not attestations. Error values are
fieldless and sanitized; that does not make arbitrary logging of `SecurityInfo`
or `SyncReport` fields safe. Strict exchanges reject currently buffered or
currently transport-readable trailing bytes with a bounded zero-timeout probe.
This is a **current-boundary contract, not absolute freshness**: a frame that
arrives after the probe can be ignored by the current call and can be consumed
as stale valid-shaped input by a later call. R1 must not claim absolute
no-stale/no-extra behavior or complete/pass until a separate generation and
freshness design is reviewed. The probe is destructive and consumes rejected
trailing bytes before poisoning the client; this client is not a raw-evidence
capture API. A zero-sized probe fails `InvalidProbeSize` and never means empty.
A strict reader/client is poisoned after an error and rejects later exchanges;
a repeated close after a failed close also reports failure. Exact frame
validation is shape/status validation, not byte-for-byte canonical validation:
reason and reserved bytes are not interpreted, and SYNC values need only be
nonzero, not identical.

## Intentional pre-1.0 source-breaking decision

The security DTO/parser moved from `flasher_transport` to `flasher_read` so a
read-side gate can obtain evidence types through the narrow package rather
than depending on the general transport. This is a **breaking source change**
for existing `flasher` and `flasher_transport` consumers, versioned **0.2.0**.
The compatible release set is `flasher` 0.2.0, `flasher_transport` 0.2.0,
`flasher_read` 0.2.0, and the locally migrated `flasher_capture` 0.2.0; the
capture package remains untracked and must be included in its own reviewed
publication before being relied on. This is not a patch-compatible move. The
0.2.0 transport also adds the explicitly destructive `probe_io`/`probe_read`
boundary operation and fixes escape-produced decoded-byte enforcement for both
reader policies. The latter intentionally changes lenient error timing/state;
lenient resync and post-error reuse otherwise remain unchanged, and a regression
test pins the new bound behavior.

The old `blood_esp32_flasher.SecurityInfo` type path and the transport-only
security constants/parser are removed. Keeping that exact API would require
either a transport-to-read dependency (which cycles because read uses the
transport) or a second DTO (which would diverge). Blood 0.0.26 has no supported
plain type alias for this purpose.

### Migration for transport-only consumers

1. Add a direct dependency on `blood_esp32_flasher_read` (and retain the
   transport dependency only if its byte/TTY APIs are still needed).
2. Replace `blood_esp32_flasher.SecurityInfo` with
   `blood_esp32_flasher_read.SecurityInfo` in annotations and static calls.
3. Use `blood_esp32_flasher_read.SEC_FLAG_*`,
   `blood_esp32_flasher_read.ROM_SECURITY_INFO_C6_LEN`, and
   `blood_esp32_flasher_read.security_info_parse` directly, or retain the
   flasher-package wrapper only when already depending on `flasher`.
4. Review the strict parser difference: the read-owned parser requires exactly
   20 bytes and rejects trailing input. Direct read-parser users must migrate
   error handling from `FlasherError.SecurityInfoTooShort` to
   `blood_esp32_flasher_read.SecurityInfoError.TooShort` or `.TooLong`.
   The flasher wrapper intentionally slices to 20 bytes to preserve its older
   lenient trailing-byte behavior and maps short input to
   `FlasherError.SecurityInfoTooShort { size }` with the original size; that
   legacy error mapping is available only through the flasher wrapper.

### Migration for flasher-package consumers

Constant aliases and the `security_info_parse` wrapper remain in
`flasher/src/security_compat.blood` for source statements that already use the
flasher package. They do **not** restore the removed DTO type path. Public
`RomClient.get_security_info`, identity-validation functions, and write-flow
annotations now expose `blood_esp32_flasher_read.SecurityInfo`; update explicit
annotations and `SecurityInfo.secure_*` static calls accordingly. No wire
format, identity-latch policy, flash/write primitive, or modem behavior is
changed by this migration.

### Verification and remaining limits

The in-repository references and the external `/tmp/read_gate_ws` migration
fixture use the read-owned path. The fixture records both a deliberate
lower-level transport reference failure as `undeclared_dep` and the removed
`blood_esp32_flasher.SecurityInfo` path failure as `unbound_name` with the
compiler's read-owned migration suggestion. These are dependency/source
boundary checks, not sandbox proofs. Full legacy source compatibility is not
claimed. Packages and consumers that have not migrated must remain on their
previous source version. Hardware execution remains separately gated and is
not authorized by this document.
