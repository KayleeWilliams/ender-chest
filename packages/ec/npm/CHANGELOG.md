## ender-chest@0.0.7

### Restore Executor dashboard pairing

`ec executor pair` now calls `executor service pair` on the host. Update Ender Chest on the host to restore pairing from other machines too.

## ender-chest@0.0.6

### Report the config each machine last synced

`ec status` compared each machine's config checkout with the main branch. If anything else pulled that checkout, `ec status` called the machine current and `ec sync --all` skipped it, leaving old files installed. `ec sync` now records the config commit after verification passes, and `ec status` compares that instead.

After updating, a machine shows as behind until its next `ec sync`.

## ender-chest@0.0.5

### Install Ender Chest from npm

Install the native CLI with `npm install --global ender-chest`. The package includes macOS and Linux binaries for ARM64 and x86-64, with no install scripts or extra downloads. npm releases use GitHub trusted publishing and include provenance.

Sync also supports Cursor, Meta Muse Code, Gemini CLI, and OpenCode v2. It preserves local agent settings and backs up existing instruction files. The starter config includes settings examples for all supported agents.
