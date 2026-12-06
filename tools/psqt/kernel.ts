/**
 * The step of the king-bucketed tables' fit, tools/psqt/fit.ts, in AssemblyScript: one pass over a worker's share of a
 * batch, in f32. The host lays out every buffer above base() and passes pointers; fit.ts states their layouts.
 * `sh tools/build.sh psqt-kernel` builds it into build/psqt-kernel.wasm.
 *
 * A position's output is its base plus its features' weights, each times the feature's value:
 *   out = base[p] + sum over k in offsets[p]..offsets[p + 1] of w[index[k]] * value[k]
 */

/** the first free byte of memory, above the module's own data */
export function base(): usize {
  return __heap_base;
}

/**
 * Returns the positions' summed loss and, when `train` is set, writes their summed gradient to `grad`. The loss is
 * the squared error of sigmoid(out) against the target, times the position's weight.
 */
export function step(
  w: usize,
  grad: usize,
  weights: i32,
  index: usize,
  value: usize,
  offsets: usize,
  bases: usize,
  targets: usize,
  sample: usize,
  positions: i32,
  train: bool,
): f64 {
  if (train) memory.fill(grad, 0, (<usize>weights) << 2);
  let loss: f64 = 0;
  for (let p: usize = 0; p < <usize>positions; p++) {
    const start = <usize>load<u32>(offsets + (p << 2));
    const end = <usize>load<u32>(offsets + ((p + 1) << 2));
    let out: f32 = load<f32>(bases + (p << 2));
    for (let k: usize = start; k < end; k++) {
      const i = <usize>load<u32>(index + (k << 2));
      out += load<f32>(w + (i << 2)) * load<f32>(value + (k << 2));
    }
    const predicted: f32 = 1 / (1 + Mathf.exp(-out));
    const error: f32 = predicted - load<f32>(targets + (p << 2));
    const weight: f32 = load<f32>(sample + (p << 2));
    loss += <f64>(weight * error * error);
    if (!train) continue;
    const dOut: f32 = 2 * weight * error * predicted * (1 - predicted);
    for (let k: usize = start; k < end; k++) {
      const g = grad + (<usize>load<u32>(index + (k << 2)) << 2);
      store<f32>(g, load<f32>(g) + dOut * load<f32>(value + (k << 2)));
    }
  }
  return loss;
}
