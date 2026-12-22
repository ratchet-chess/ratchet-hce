#!/bin/sh
# Builds the core and every engine under engines/ into build/<name>.wasm, the wasm the host and the tools load. An
# engine with a wasi.ts also gets build/wasi/<name>.wasm, its WASI build: a WASI preview-1 command module that speaks UCI
# (core/uci.ts). WASI=1 switches core/host.ts to the module's own answers, and abortWasi replaces env.abort.
#
#   sh tools/build.sh          every build above (bun run build:wasm)
#   sh tools/build.sh tree     core, engine and WASI builds for a tree (skips ratchet.names.wasm)
#   sh tools/build.sh stats    only build/ratchet-stats.wasm, the Ratchet engine's stats build (engines/ratchet/stats.ts)
#   sh tools/build.sh shadow   only build/ratchet-shadow.wasm, the shadow-probe build (engines/ratchet/shadow.ts)
#   sh tools/build.sh psqt-kernel   only build/psqt-kernel.wasm, the step of the tables' fit (tools/psqt/kernel.ts)
#   sh tools/build.sh terms-kernel  only build/terms-kernel.wasm, the eval-terms and joint fit kernel
#
# The stats build, the shadow build and the kernels are made only when asked, so a tree, which copies build/, never
# holds them.
set -eu
cd "$(dirname "$(readlink -f "$0")")/.."
flags="-O3 --converge --noAssert --uncheckedBehavior always --runtime stub --enable simd"
if [ "${1:-}" = stats ]; then
  mkdir -p build
  bunx --bun asc engines/ratchet/stats.ts -o build/ratchet-stats.wasm $flags --use STATS=1
  exit 0
fi
if [ "${1:-}" = shadow ]; then
  mkdir -p build
  bunx --bun asc engines/ratchet/shadow.ts -o build/ratchet-shadow.wasm $flags --use STATS=1 --use SHADOW=1
  exit 0
fi
if [ "${1:-}" = psqt-kernel ]; then
  mkdir -p build
  bunx --bun asc tools/psqt/kernel.ts -o build/psqt-kernel.wasm $flags
  exit 0
fi
if [ "${1:-}" = terms-kernel ]; then
  mkdir -p build
  bunx --bun asc tools/psqt/terms-kernel.ts -o build/terms-kernel.wasm $flags
  exit 0
fi
wasi="--use WASI=1 --use abort=core/wasi/abortWasi --exportStart _start"
bun tools/bench-fens.ts
mkdir -p build/wasi
pids=""
spawn() {
  "$@" &
  pids="$pids $!"
}
spawn bunx --bun asc core/index.ts -o build/core.wasm $flags
for dir in engines/*/; do
  name=$(basename "$dir")
  spawn bunx --bun asc "${dir}index.ts" -o "build/$name.wasm" $flags
  if [ -f "${dir}wasi.ts" ]; then
    spawn bunx --bun asc "${dir}wasi.ts" -o "build/wasi/$name.wasm" $flags $wasi
  fi
done
# a copy of the Ratchet engine that keeps the wasm name section, for tools/profile.ts; trees skip it
if [ "${1:-}" != tree ]; then
  spawn bunx --bun asc engines/ratchet/index.ts -o build/ratchet.names.wasm $flags --debug
fi
rc=0
for pid in $pids; do
  wait "$pid" || rc=$?
done
[ "$rc" -eq 0 ] || exit "$rc"
