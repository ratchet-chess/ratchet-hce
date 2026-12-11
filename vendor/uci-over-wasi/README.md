# The host of UCI over WASI

A copy of `host/wasi/wasi.ts`, `host/wasi/features.ts`, `host/wasi/main.ts`, `host/wasi/thread.ts`, `host/wasi/browser.ts` from uci-over-wasi, commit 866914b0b7e499f7b2e5e659ba609648a37762cb (2026-12-05).
The files are under the MIT License, in `LICENSE` beside them. `docs/uci-over-wasi.md` in uci-over-wasi states
what the host does.

Do not edit these files. Fix the host in uci-over-wasi, then run its `tools/vendor.ts` again:
`bun <uci-over-wasi>/tools/vendor.ts <this folder>`.
