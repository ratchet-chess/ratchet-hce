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
#   sh tools/build.sh compile <entry> <out> [asc-flags...]   one module with the build's compiler settings
#
# When native `wasm-opt` is on PATH (override with WASM_OPT=<path>, disable with WASM_OPT=0), `asc` emits unoptimized
# wasm at --memoryBase 1024 and native `wasm-opt` runs AssemblyScript's own -O3 Binaryen pass pipeline (not Binaryen's
# default -O4 pipeline, which omits passes like licm, gufa-optimizing and optimize-added-constants-propagate) with
# matching inline caps, StackIR, low-memory/fast-math flags and --converge outside single-threaded binaryen.js.
# Otherwise `asc` optimizes directly.
#
# The stats build, the shadow build and the kernels are made only when asked, so a tree, which copies build/, never
# holds them.
set -eu
cd "$(dirname "$(readlink -f "$0")")/.."
common_flags="--noAssert --uncheckedBehavior always --runtime stub --enable simd"
asc_opt_flags="-O3 --converge $common_flags"
asc_raw_flags="--memoryBase 1024 $common_flags"
# matches AssemblyScript's Module#optimize(3, 0) in node_modules/assemblyscript/dist/assemblyscript.js
wopt_flags="--optimize-level=4 --shrink-level=0 --converge \
  --enable-simd --enable-bulk-memory --enable-sign-ext --enable-mutable-globals --enable-nontrapping-float-to-int \
  --low-memory-unused --fast-math --generate-stack-ir --optimize-stack-ir \
  --always-inline-max-function-size=12 --flexible-inline-max-function-size=70 \
  --one-caller-inline-max-function-size=200 --inline-functions-with-loops --pass-arg=partial-inlining-ifs@4 \
  --duplicate-function-elimination --remove-unused-module-elements --once-reduction \
  --inlining --simplify-globals-optimizing --generate-global-effects \
  --rse --vacuum --code-folding --ssa-nomerge --local-cse --remove-unused-brs --remove-unused-names --merge-blocks \
  --precompute-propagate --simplify-globals-optimizing --dae-optimizing \
  --simplify-locals-nostructure --flatten --vacuum --simplify-locals-notee-nostructure --vacuum --local-cse \
  --licm --merge-locals --reorder-locals --optimize-instructions --avoid-reinterprets \
  --dce --remove-unused-brs --remove-unused-names --merge-blocks \
  --inlining --precompute-propagate --simplify-globals-optimizing --pick-load-signs \
  --simplify-locals-notee-nostructure --vacuum --local-cse \
  --reorder-locals --coalesce-locals --simplify-locals --coalesce-locals --reorder-locals --vacuum \
  --rse --vacuum --simplify-globals-optimizing --simplify-globals-optimizing \
  --remove-unused-brs --remove-unused-names --merge-blocks --optimize-instructions \
  --simplify-globals-optimizing --dae-optimizing --inlining-optimizing --optimize-added-constants-propagate \
  --duplicate-import-elimination --simplify-globals-optimizing \
  --precompute-propagate --simplify-globals-optimizing --simplify-globals-optimizing \
  --directize --dae-optimizing --gufa-optimizing --inlining-optimizing \
  --code-folding --ssa-nomerge --rse --code-pushing \
  --simplify-globals --vacuum --precompute-propagate --inlining-optimizing --directize --dae-optimizing \
  --local-cse --merge-locals --coalesce-locals --simplify-locals --vacuum \
  --inlining --precompute-propagate --rse --vacuum --ssa-nomerge --simplify-locals --coalesce-locals \
  --optimize-instructions --remove-unused-brs --remove-unused-names --merge-blocks --vacuum \
  --simplify-globals-optimizing --remove-unused-brs --optimize-instructions --vacuum \
  --reorder-globals --reorder-functions --duplicate-function-elimination \
  --memory-packing --remove-unused-module-elements --discard-global-effects"
find_native_wasm_opt() {
  old_ifs=$IFS
  IFS=:
  for dir in $PATH; do
    [ -n "$dir" ] || continue
    cand=$dir/wasm-opt
    [ -x "$cand" ] && [ ! -d "$cand" ] || continue
    # skip script wrappers such as node_modules/.bin/wasm-opt (bun run prepends node_modules/.bin to PATH)
    case $(head -c 2 "$cand" 2>/dev/null | tr -d '\0') in
      '#!') continue ;;
    esac
    IFS=$old_ifs
    printf '%s\n' "$cand"
    return 0
  done
  IFS=$old_ifs
  return 1
}
if [ "${WASM_OPT:-}" = 0 ]; then
  wasm_opt=""
elif [ -n "${WASM_OPT:-}" ]; then
  wasm_opt=$WASM_OPT
else
  wasm_opt=$(find_native_wasm_opt || true)
fi

raw_dir=""
if [ -n "$wasm_opt" ]; then
  raw_dir=$(mktemp -d "${TMPDIR:-/tmp}/ratchet-build.XXXXXX")
  trap 'rm -rf "$raw_dir"' EXIT INT TERM
fi

compile() {
  entry=$1
  out=$2
  shift 2
  mkdir -p "$(dirname "$out")"
  if [ -z "$wasm_opt" ]; then
    bunx --bun asc "$entry" -o "$out" $asc_opt_flags "$@"
    return
  fi
  wopt_debug=""
  for arg in "$@"; do
    [ "$arg" = --debug ] && wopt_debug="-g"
  done
  raw=$(mktemp "$raw_dir/raw.XXXXXX")
  if ! bunx --bun asc "$entry" -o "$raw" $asc_raw_flags "$@"; then
    rm -f "$raw"
    return 1
  fi
  if ! "$wasm_opt" "$raw" -o "$out" $wopt_flags $wopt_debug; then
    rm -f "$raw"
    return 1
  fi
  rm -f "$raw"
}

if [ "${1:-}" = compile ]; then
  shift
  compile "$@"
  exit 0
fi
if [ "${1:-}" = stats ]; then
  compile engines/ratchet/stats.ts build/ratchet-stats.wasm --use STATS=1
  exit 0
fi
if [ "${1:-}" = shadow ]; then
  compile engines/ratchet/shadow.ts build/ratchet-shadow.wasm --use STATS=1 --use SHADOW=1
  exit 0
fi
if [ "${1:-}" = psqt-kernel ]; then
  compile tools/psqt/kernel.ts build/psqt-kernel.wasm
  exit 0
fi
if [ "${1:-}" = terms-kernel ]; then
  compile tools/psqt/terms-kernel.ts build/terms-kernel.wasm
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
spawn compile core/index.ts build/core.wasm
for dir in engines/*/; do
  name=$(basename "$dir")
  spawn compile "${dir}index.ts" "build/$name.wasm"
  if [ -f "${dir}wasi.ts" ]; then
    spawn compile "${dir}wasi.ts" "build/wasi/$name.wasm" $wasi
  fi
done
# a copy of the Ratchet engine that keeps the wasm name section, for tools/profile.ts; trees skip it
if [ "${1:-}" != tree ]; then
  spawn compile engines/ratchet/index.ts build/ratchet.names.wasm --debug
fi
rc=0
for pid in $pids; do
  wait "$pid" || rc=$?
done
[ "$rc" -eq 0 ] || exit "$rc"
