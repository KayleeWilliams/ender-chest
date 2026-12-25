---
packages:
  ender-chest: patch
---

### Let independent checkouts install at the same time

Enable the checkout plugin to run `ec checkout setup`. It queues installs that share a checkout and lets other individual installs proceed. Batches queue behind other batches.
