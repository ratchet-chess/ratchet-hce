/**
 * A subject's parameter map (tools/texel/maps/<subject>.json): the language the
 * tuner works in, and the only file a subject needs. A map lists blocks; a block is
 * one named constant or table with its home in the subject's source and options. A
 * block expands to elements, and a tuned element is one free value after ties.
 *
 *   {
 *     "subject": "ratchet",
 *     "engine": "ratchet",               // engines/<engine>/, for a source subject
 *     "k": 1.022,                        // optional: the K every tune holds
 *     "eval": { "form": "static" },      // or { "form": "search", "depth": 2 }
 *     "refresh": "initSearch",           // optional, below
 *     "defaults": { "type": "i32", "step": 4 },
 *     "blocks": [
 *       { "name": "TEMPO_MG", "sources": [{ "file": "params.ts", "symbol": "TEMPO_MG" }] },
 *       { "name": "MAT_MG", "size": 7, "layout": "count", "fixed": [0, 6],
 *         "sources": [{ "file": "params.ts", "symbol": "MAT_MG" }] }
 *     ]
 *   }
 *
 * A block without `size` is a scalar. A table of `size` elements reads its source
 * array from `offset`. A source's `transform` maps an element to its slot: "negate"
 * stores its negative, "flip" stores square s at s ^ 56 (the other color's table).
 * `ties: "files"` makes file f and 7 - f one element (index i and i ^ 7 on 64
 * squares); `ties` may instead list index groups. A middlegame and endgame pair is
 * two blocks. `type` is the storage type (i32, i16, i8, u16, u8, f64), whose range
 * bounds the element unless `min` and `max` narrow it. `step` is the local search's
 * step and the probe's unit. `refresh` names a function in scope in the engine's
 * index.ts that the tuning build calls after each set: it refills a table the
 * engine fills once from the map's constants.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { findDeclaration, type Declaration } from "./source.ts";

export type Transform = "identity" | "negate" | "flip" | "flip-negate";

export interface SourceRef {
  file: string;
  symbol: string;
  offset?: number;
  transform?: Transform;
}

export interface BasisModeSpec {
  name: string;
  vec: number[];
  c: number;
  /** optional shrinkage family override for this mode under two-clock EB */
  ebGroup?: string;
}

export interface BasisGroupSpec {
  name: string;
  vars: string[];
  modes: BasisModeSpec[];
  /** optional shrinkage family name for all modes in this block under two-clock EB */
  ebGroup?: string;
}

export interface Block {
  name: string;
  size?: number;
  layout?: "count" | "square" | "file" | "rank";
  sources: SourceRef[];
  type?: string;
  min?: number;
  max?: number;
  step?: number;
  /** optional explicit SPSA c_end in raw parameter units; overrides range/20 */
  c?: number;
  /** optional shrinkage family name for grouped two-clock EB */
  ebGroup?: string;
  /** element indices held at their defaults, or true for the whole block */
  fixed?: number[] | true;
  ties?: "files" | number[][];
  /**
   * the value of every element that turns the block off; its defaults are on. A flag
   * screen (ratchet-bench's tools/spsa-forensics.ts run) plays it unless the block is fixed,
   * and the window gate's plain configuration (test/window.ts) sets it either way
   */
  off?: number;
  /** UCI option name pattern for the UCI adapter, with {i} for the element's first index */
  uci?: string;
}

export interface UciSection {
  command: string[];
  options?: Record<string, string | number>;
  eval:
    | { form: "search"; depth: number }
    | { form: "command"; command: string; pattern: string; view?: "side" | "white"; scale?: number };
}

export interface EvalForm {
  form: "static" | "search";
  depth?: number;
}

export interface ParameterMap {
  subject: string;
  /** the K every tune holds, instead of fitting one */
  k?: number;
  /** the engine's directory under engines/, for a subject with source */
  engine?: string;
  eval: EvalForm;
  /** a function in the engine's index.ts scope that the tuning build calls after each set */
  refresh?: string;
  defaults?: { type?: string; step?: number };
  /** UCI command, options and eval configuration for the UCI adapter */
  uci?: UciSection;
  /** optional invertible linear reparameterization blocks for SPSA (emitted as basis.json) */
  groups?: BasisGroupSpec[];
  /** optional map from EB shrinkage family name to mode or element names (emitted in basis.json) */
  ebGroups?: Record<string, string[]>;
  blocks: Block[];
}

/** one place an element's value is stored */
export interface Slot {
  file: string;
  symbol: string;
  /** the array index, or -1 for a scalar */
  index: number;
  transform: Transform;
}

export interface Element {
  /** its position in the map's element list, which tuneSet takes */
  id: number;
  /** "FPNISO", or "FPDCOL[2]" for a table: the block and its first index */
  name: string;
  block: string;
  /** the block indices that share this value */
  indices: number[];
  default: number;
  min: number;
  max: number;
  step: number;
  /** optional explicit SPSA c_end in raw parameter units */
  c?: number;
  /** optional shrinkage family name for grouped two-clock EB */
  ebGroup?: string;
  type: string;
  fixed: boolean;
  slots: Slot[];
  /**
   * The value that turns its block off, in a flag screen or the window gate's
   * plain configuration; the default is on.
   */
  off?: number;
}

export interface LoadedMap {
  path: string;
  map: ParameterMap;
  /** engines/<engine>/, when the subject is a source subject */
  engineDir?: string;
  elements: Element[];
  /** each source file's declarations that the map reads, by file */
  declarations: Map<string, Map<string, Declaration>>;
  /** sha256 of the map, the engine's and the core's sources and the writer, which names its builds */
  hash: string;
}

const RANGES: Record<string, [number, number]> = {
  i32: [-(2 ** 31), 2 ** 31 - 1],
  i16: [-(2 ** 15), 2 ** 15 - 1],
  i8: [-128, 127],
  u16: [0, 2 ** 16 - 1],
  u8: [0, 255],
  f64: [-Infinity, Infinity],
};

const REPO = new URL("../../", import.meta.url).pathname;

/** the value stored in a slot for element value `v` */
export function stored(v: number, t: Transform): number {
  return t === "negate" || t === "flip-negate" ? -v : v;
}

function slotIndex(i: number, src: SourceRef): number {
  const flip = src.transform === "flip" || src.transform === "flip-negate";
  return (src.offset ?? 0) + (flip ? i ^ 56 : i);
}

/** reads and checks a map: every source resolves, and every tie and source agrees on its default */
export function loadMap(path: string): LoadedMap {
  const text = readFileSync(path, "utf8");
  const map = JSON.parse(text) as ParameterMap;
  if (!map.subject || !map.eval || !Array.isArray(map.blocks))
    throw new Error(`${path}: needs subject, eval and blocks`);
  const engineDir = map.engine ? join(REPO, "engines", map.engine) : undefined;
  const sources = new Map<string, string>();
  const declarations = new Map<string, Map<string, Declaration>>();
  const declOf = (src: SourceRef): Declaration => {
    if (!engineDir) throw new Error(`${path}: block sources need "engine"`);
    if (!sources.has(src.file)) sources.set(src.file, readFileSync(join(engineDir, src.file), "utf8"));
    const byFile = declarations.get(src.file) ?? new Map<string, Declaration>();
    declarations.set(src.file, byFile);
    if (!byFile.has(src.symbol)) byFile.set(src.symbol, findDeclaration(sources.get(src.file)!, src.symbol, src.file));
    return byFile.get(src.symbol)!;
  };

  const elements: Element[] = [];
  const names = new Set<string>();
  for (const block of map.blocks) {
    if (names.has(block.name)) throw new Error(`${path}: block ${block.name} twice`);
    names.add(block.name);
    const type = block.type ?? map.defaults?.type ?? "i32";
    const range = RANGES[type];
    if (!range) throw new Error(`${path}: ${block.name} has unknown type ${type}`);
    const size = block.size ?? 1;
    const scalar = block.size === undefined;
    // the tie groups: each index's group, the lowest index first
    const groups: number[][] = [];
    const seen = new Set<number>();
    const tied = (i: number): number[] => {
      if (block.ties === "files") return [...new Set([i, size === 8 ? 7 - i : i ^ 7])].sort((a, b) => a - b);
      if (Array.isArray(block.ties)) return block.ties.find((g) => g.includes(i)) ?? [i];
      return [i];
    };
    for (let i = 0; i < size; i++) {
      if (seen.has(i)) continue;
      const g = tied(i);
      for (const j of g) seen.add(j);
      groups.push(g);
    }
    const fixedSet = block.fixed === true ? null : new Set(block.fixed ?? []);
    if (block.off !== undefined && (block.off < (block.min ?? range[0]) || block.off > (block.max ?? range[1]))) {
      throw new Error(`${path}: ${block.name}'s off value ${block.off} is outside its bounds`);
    }
    if (block.c !== undefined && (!Number.isFinite(block.c) || block.c <= 0)) {
      throw new Error(`${path}: ${block.name}'s c value ${block.c} must be a positive number`);
    }
    if (block.ebGroup !== undefined && (typeof block.ebGroup !== "string" || !block.ebGroup)) {
      throw new Error(`${path}: ${block.name}'s ebGroup must be a non-empty string`);
    }
    for (const g of groups) {
      const slots: Slot[] = [];
      let value: number | undefined;
      for (const i of g) {
        for (const src of block.sources) {
          const decl = declOf(src);
          if (scalar !== (decl.kind === "scalar"))
            throw new Error(
              `${path}: ${block.name} is ${scalar ? "a scalar" : "a table"}, ${src.file} ${src.symbol} is not`,
            );
          const index = scalar ? -1 : slotIndex(i, src);
          const lit = decl.literals[scalar ? 0 : index];
          if (!lit) throw new Error(`${path}: ${block.name}[${i}] is past the end of ${src.symbol}`);
          const v = stored(lit.value, src.transform ?? "identity");
          if (value === undefined) value = v;
          else if (v !== value)
            throw new Error(
              `${path}: ${block.name}[${i}] reads ${v} in ${src.file} ${src.symbol},` +
                ` ${value} elsewhere in its tie or sources`,
            );
          slots.push({ file: src.file, symbol: src.symbol, index, transform: src.transform ?? "identity" });
        }
      }
      const fixed = fixedSet === null || g.some((i) => fixedSet.has(i));
      elements.push({
        id: elements.length,
        name: scalar ? block.name : `${block.name}[${g[0]}]`,
        block: block.name,
        indices: g,
        default: value!,
        min: block.min ?? range[0],
        max: block.max ?? range[1],
        step: block.step ?? map.defaults?.step ?? 1,
        ...(block.c === undefined ? {} : { c: block.c }),
        ...(block.ebGroup === undefined ? {} : { ebGroup: block.ebGroup }),
        type,
        fixed,
        slots,
        off: block.off,
      });
    }
  }

  const freeByName = new Map(elements.filter((e) => !e.fixed).map((e) => [e.name, e]));
  const claimed = new Set<string>();
  const modeNames = new Set<string>();
  if (map.groups !== undefined) {
    if (!Array.isArray(map.groups)) throw new Error(`${path}: groups must be an array`);
    for (const g of map.groups) {
      if (!g.name || !Array.isArray(g.vars) || !Array.isArray(g.modes) || g.vars.length === 0) {
        throw new Error(`${path}: group "${g.name ?? ""}" needs non-empty vars and modes`);
      }
      if (g.ebGroup !== undefined && (typeof g.ebGroup !== "string" || !g.ebGroup)) {
        throw new Error(`${path}: group ${g.name}'s ebGroup must be a non-empty string`);
      }
      if (g.modes.length !== g.vars.length) {
        throw new Error(`${path}: group ${g.name} has ${g.modes.length} modes for ${g.vars.length} vars`);
      }
      for (const v of g.vars) {
        if (!freeByName.has(v)) throw new Error(`${path}: group ${g.name} names unknown or fixed element "${v}"`);
        if (claimed.has(v)) throw new Error(`${path}: element "${v}" appears in more than one group`);
        claimed.add(v);
      }
      for (const m of g.modes) {
        if (!m.name || modeNames.has(m.name)) {
          throw new Error(`${path}: group ${g.name} has invalid or duplicate mode "${m.name}"`);
        }
        modeNames.add(m.name);
        if (!Array.isArray(m.vec) || m.vec.length !== g.vars.length || !m.vec.every(Number.isFinite)) {
          throw new Error(`${path}: mode ${m.name} vec needs ${g.vars.length} finite numbers`);
        }
        if (!m.vec.some((x) => x !== 0)) throw new Error(`${path}: mode ${m.name} vec is zero`);
        if (!Number.isFinite(m.c) || m.c <= 0) throw new Error(`${path}: mode ${m.name} c must be positive`);
        if (m.ebGroup !== undefined && (typeof m.ebGroup !== "string" || !m.ebGroup)) {
          throw new Error(`${path}: mode ${m.name}'s ebGroup must be a non-empty string`);
        }
      }
    }
    for (const name of freeByName.keys()) {
      if (!claimed.has(name) && modeNames.has(name)) {
        throw new Error(`${path}: group mode "${name}" collides with ungrouped element`);
      }
    }
  }
  if (map.ebGroups !== undefined) {
    if (!map.ebGroups || typeof map.ebGroups !== "object" || Array.isArray(map.ebGroups)) {
      throw new Error(`${path}: ebGroups must be an object mapping family names to mode name lists`);
    }
    const allModeNames = new Set(modeNames);
    for (const name of freeByName.keys()) {
      if (!claimed.has(name)) allModeNames.add(name);
    }
    const assigned = new Set<string>();
    for (const [family, members] of Object.entries(map.ebGroups)) {
      if (!family || !Array.isArray(members)) {
        throw new Error(`${path}: ebGroups["${family}"] must be an array of mode names`);
      }
      for (const name of members) {
        if (typeof name !== "string" || !allModeNames.has(name)) {
          throw new Error(`${path}: ebGroups["${family}"] names unknown or fixed mode "${name}"`);
        }
        if (assigned.has(name)) {
          throw new Error(`${path}: mode "${name}" appears in more than one ebGroup`);
        }
        assigned.add(name);
      }
    }
  }

  // A build depends on the map, the engine, the core it imports and the writer that made it.
  const hash = createHash("sha256").update(text);
  const files = [
    ...(engineDir
      ? readdirSync(engineDir)
          .filter((f) => f.endsWith(".ts"))
          .sort()
          .map((f) => join(engineDir, f))
      : []),
    ...readdirSync(join(REPO, "core"))
      .filter((f) => f.endsWith(".ts"))
      .sort()
      .map((f) => join(REPO, "core", f)),
    ...["map.ts", "source.ts", "write.ts"].map((f) => join(REPO, "tools", "texel", f)),
    join(REPO, "tools", "build.sh"),
  ];
  for (const f of files) hash.update(f.slice(REPO.length)).update(readFileSync(f));
  return { path, map, engineDir, elements, declarations, hash: hash.digest("hex").slice(0, 12) };
}
