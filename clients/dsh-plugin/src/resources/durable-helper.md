# Windows durable replacement boundary

`commitMoves` remains synchronous: one packaged .NET helper process per bounded batch.
It no longer starts PowerShell or compiles Add-Type on each write. Existing callers,
including host-lock owner records, use this path without startup ordering changes.
Windows hostTime/NTFS CIM discovery remains a cached cold-path PowerShell operation.

The helper is built from `clients/shell-auth/windows/Helper.cs` by the existing broker
build. Its bytes enter broker-manifest.json; `packagePlugin` copies the verified broker
artifact to `package/shell-auth`. Runtime locates only that module-relative artifact.
There is no environment, browser, PATH, descriptor or argv helper override. Verification
uses the same installation-owned manifest trust boundary as verifyBrokerPackage, not a
new independent signature root. The signed Desktop package authenticates installation
bytes. Hash verification is cached against dev/inode/size/mtime/ctime and invalidated
on change. Windows casing and native 8.3 short-name spellings of the same inode are
accepted (realpath string inequality alone is not an alias); junctions/symlinks in the
ancestry still fail closed. As elsewhere, this is not protection from a malicious
same-user process that can rewrite both executable and installation manifest, or a
concurrent malicious same-user replacement after verification. Do not describe it as
such.

The native command accepts only bounded stdin JSON pairs of canonical local
absolute paths, including drive-prefixed long paths. UNC/device/ADS/traversal and
reparse parents are rejected; source and target-parent volume IDs must match.
MoveFileEx flags are fixed at 9 (REPLACE_EXISTING | WRITE_THROUGH), never COPY_ALLOWED.
No rename or compile fallback exists. Node splits large lists into ordered requests
of at most 256 moves and 1 Mi UTF-16 JSON characters; partial commit on OS error remains
possible, as before. Existing fsync-before-commit callers are unchanged.

Missing, old, modified or malformed helper packages fail closed with sanitized EIO;
resources requiring durable writes are unavailable until the whole client/plugin
artifact is upgraded. Do not copy only new JS into an old installation. Installation
ancestry containing junctions/symlinks is deliberately rejected (stricter than broker
verification's base-only ancestry check). Resource paths already reject aliases.

## Source tests

Run `node clients/dsh-plugin/scripts/test.mjs "test/resources/*.test.js"` from any cwd,
or `npm test` in clients/dsh-plugin. Node 22.19 supports the synchronous registerHooks
used by the Windows-only test loader. Set TEMP/TMP to an external build location when
repository execution policy requires it. The runner compiles reviewed Helper.cs into
a unique temporary release layout, generates a manifest, and redirects only the exact
source durable-helper module URL for the test process. Production is unchanged.
Linux uses the original Node test command directly. Raw `node --test` source tests
that perform Windows durable writes require this fixture runner; no silent fallback.
Hand-written child `spawn(node, ...)` does not inherit execArgv: write-capable test
children must explicitly inherit the test preload; current restart test is read-only.

`file-commit.test.js` independently builds a real layout, exercises fault and tamper
paths and reports synchronous Windows timings. Timing is diagnostic, not a fixed CI
threshold (full resource suites compete for CPU and process creation). The separate
`scripts/plugin/durable-helper-package.test.mjs` exercises official packagePlugin,
extracts the tarball and runs the actual packaged JS/native executable together.
