// Reduce dense components with the smallest error, in metres, that fits the triangle budget.
// Called by skp_export.py: reads dense.json and dense.bin in the given folder, writes reduced.json and reduced.bin.
import { readFileSync, writeFileSync } from 'node:fs';
import { MeshoptSimplifier } from 'meshoptimizer';

const folder = process.argv[2];
const { budget, parts } = JSON.parse(readFileSync(`${folder}/dense.json`));
const file = readFileSync(`${folder}/dense.bin`);
const bytes = file.buffer.slice(file.byteOffset, file.byteOffset + file.length);
await MeshoptSimplifier.ready;

const STEPS = [0.0003, 0.0005, 0.001, 0.0015, 0.002, 0.003, 0.004, 0.006, 0.008, 0.012];
const SMALL = 0.06; // error allowed, as a share of the component's size: small things keep their shape
// Only for models still over the budget after STEPS: [error, share]. Shapes suffer, but the page has to carry them.
const LAST = [[0.018, 0.08], [0.027, 0.11], [0.04, 0.15], [0.06, 0.2], [0.09, 0.27]];

for (const part of parts) {
  part.positions = new Float32Array(bytes, part.position, part.vertices * 3);
  part.current = new Uint32Array(bytes, part.index, part.triangles * 3);
  part.locked = new Uint8Array(part.vertices).map((_, i) => new Uint8Array(bytes, part.lock)[i * 4]);
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  part.positions.forEach((v, i) => { lo[i % 3] = Math.min(lo[i % 3], v); hi[i % 3] = Math.max(hi[i % 3], v); });
  part.size = Math.hypot(...hi.map((v, i) => v - lo[i])) * part.scale;
}

const placed = () => parts.reduce((sum, p) => sum + (p.current.length / 3) * p.copies, 0);
const before = placed();
let error = 0;
for (const [step, share] of [...STEPS.map((s) => [s, SMALL]), ...LAST]) {
  if (placed() <= budget) break;
  error = step;
  for (const part of parts) {
    const allowed = Math.min(step, part.size * share) / part.scale;
    // Only the shape counts: skp_export.py lays the texture again on what is left.
    const [left] = MeshoptSimplifier.simplifyWithAttributes(part.current, part.positions, 3, new Float32Array(part.vertices), 1,
      [0], part.locked, 0, allowed, ['ErrorAbsolute', 'Prune']);
    if (left.length || share === SMALL) part.current = left; // a large error must not make things vanish
  }
}
const start = [];
let offset = 0;
for (const part of parts) {
  start.push([offset, part.current.length / 3]);
  offset += part.current.length / 3;
}
const all = new Uint32Array(offset * 3);
parts.forEach((part, i) => all.set(part.current, start[i][0] * 3));
writeFileSync(`${folder}/reduced.bin`, all);
writeFileSync(`${folder}/reduced.json`, JSON.stringify({ error, parts: start }));
console.log(`[simplify] ${before} to ${placed()} triangles placed, error up to ${error * 1000} mm`);
if (placed() > budget) console.log(`[simplify] still ${placed() - budget} triangles over the budget`);
