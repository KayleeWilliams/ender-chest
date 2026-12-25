---
packages:
  ender-chest: patch
---

### Reuse a branch before the old worktree finishes deleting

With the worktree plugin enabled, `ec worktree drop --path DIR` releases a clean linked worktree and deletes its files in the background. This includes ignored files.
