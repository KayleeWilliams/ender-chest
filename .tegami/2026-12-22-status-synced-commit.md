---
packages:
  ender-chest: patch
---

### Report the config each machine last synced

`ec status` compared each machine's config checkout with the main branch. If anything else pulled that checkout, `ec status` called the machine current and `ec sync --all` skipped it, leaving old files installed. `ec sync` now records the config commit after verification passes, and `ec status` compares that instead.

After updating, a machine shows as behind until its next `ec sync`.
