// Compares the repeat structure and compressibility of real leanSPHINCS signatures from one key
// (data/fixtures/leansphincs-160, made by gen_signatures.py) with syntheticSignature() in lib.mjs.
//   node pipeline/blobs/check_signatures.mjs
import { readFileSync, readdirSync } from "node:fs";
import * as L from "./lib.mjs";

const dir = new URL("../../data/fixtures/leansphincs-160/", import.meta.url);
const real = readdirSync(dir).filter((f) => /^sig\d+\.bin$/.test(f)).map((f) => readFileSync(new URL(f, dir)));
const SEGMENTS = [["R", 20], ["FORS", 3740], ["wots0", 804], ["path0", 100], ["wots1", 804], ["path1", 100], ["wots2", 804], ["path2", 400]];

function describe(sigs) {
  let o = 0;
  const out = {};
  for (const [name, len] of SEGMENTS) {
    if (name === "path2") {
      out.path2 = Array.from({ length: 20 }, (_, z) => new Set(sigs.map((s) => s.subarray(o + 20 * z, o + 20 * z + 20).toString("hex"))).size);
    } else out[name] = new Set(sigs.map((s) => s.subarray(o, o + len).toString("hex"))).size;
    o += len;
  }
  out.bytesPerSignature = L.brotli(Buffer.concat(sigs), 10, 22) / sigs.length;
  return out;
}

const n = real.length;
const r = describe(real);
const s = describe(Array.from({ length: n }, (_, i) => L.syntheticSignature("check", i)));
console.log(`${n} real signatures of one key:`, JSON.stringify(r));
console.log(`${n} synthetic signatures:      `, JSON.stringify(s));
// Above the kept subtree the top path must be identical in every signature, in both.
const fixed = (d) => d.path2.slice(10).every((x) => x === 1);
console.log(`top path above the kept subtree identical: real ${fixed(r)}, synthetic ${fixed(s)}`);
console.log(`compressed bytes per signature: real ${r.bytesPerSignature.toFixed(0)}, synthetic ${s.bytesPerSignature.toFixed(0)} (${((s.bytesPerSignature / r.bytesPerSignature - 1) * 100).toFixed(1)}%)`);
