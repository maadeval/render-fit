// Compress what Blender exported, in place: scene.glb and collision.glb of a space.
// Usage: node scripts/pack_web.mjs <out_dir>
import { statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger, NodeIO, PropertyType, Texture } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { compressTexture, dedup, prune, quantize, reorder, textureCompress, weldPrimitive } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const PRECISION = 0.0005; // metres a vertex may move along each axis
const COLLISION_ERROR = 0.02; // metres the dense parts may move where they are only walked into
const STEPS = 32767;
const BUDGET = 30e6; // bytes of scene.glb to download: about 5 s at 50 Mbit/s
// Pixels per metre the textures go down to, in turn, while the file is over BUDGET. At 1000 a texture still fills
// a 1080p screen pixel by pixel from one metre away, so the last step is as far as it goes without looking blurred.
const DENSITIES = [2000, 1600, 1250, 1000];
const TILE = 4096; // steps in one repeat of a texture its coordinates are rounded to, over BUDGET
const WEBP = { encoder: sharp, targetFormat: 'webp', quality: 88 };
const FROM = /png|jpeg/; // what is WebP already stays: never lose quality twice
const SMALLEST = 32; // pixels, longest side: less than this is just a colour

const dir = process.argv[2];
if (!dir) {
  console.error('usage: node scripts/pack_web.mjs <out_dir>');
  process.exit(1);
}

await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
const io = new NodeIO().setLogger(new Logger(Logger.Verbosity.ERROR)).registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

const nodesOf = (doc) => doc.getRoot().listNodes().filter((n) => n.getMesh());
const primitivesOf = (doc) => nodesOf(doc).flatMap((n) => n.getMesh().listPrimitives());
const vertices = (p) => p.getIndices() ?? p.getAttribute('POSITION');
const triangles = (doc) => primitivesOf(doc).reduce((sum, p) => sum + vertices(p).getCount() / 3, 0);

/** 16-bit positions, in a box per mesh that its node undoes. */
function quantizePositions(doc) {
  for (const mesh of doc.getRoot().listMeshes()) {
    const nodes = nodesOf(doc).filter((n) => n.getMesh() === mesh);
    const positions = new Set(mesh.listPrimitives().map((p) => p.getAttribute('POSITION')));
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const a of positions) {
      a.getMinNormalized([]).forEach((v, i) => { lo[i] = Math.min(lo[i], v); });
      a.getMaxNormalized([]).forEach((v, i) => { hi[i] = Math.max(hi[i], v); });
    }
    const half = Math.max(...hi.map((v, i) => (v - lo[i]) / 2));
    const middle = hi.map((v, i) => (v + lo[i]) / 2);
    const moved = (half / STEPS / 2) * Math.max(...nodes.flatMap((n) => n.getWorldScale().map(Math.abs)));
    // Doors turn about their node's origin, which has to stay at the hinge. Children would inherit the box.
    const fixed = nodes.some((n) => /^door-/.test(n.getName()) || n.listChildren().length);
    const packed = [...positions].some((a) => a.getComponentSize() < 4);
    if (fixed || packed || !(half > 0) || moved > PRECISION) continue;
    for (const source of positions) {
      const steps = new Int16Array(source.getCount() * 3);
      for (let i = 0, v = []; i < source.getCount(); i++) {
        source.getElement(i, v);
        for (let k = 0; k < 3; k++) steps[i * 3 + k] = Math.round(((v[k] - middle[k]) / half) * STEPS);
      }
      const target = source.clone().setArray(steps).setNormalized(true);
      for (const p of mesh.listPrimitives()) if (p.getAttribute('POSITION') === source) p.setAttribute('POSITION', target);
    }
    for (const n of nodes) {
      const m = n.getMatrix();
      for (let i = 0; i < 3; i++) m[12 + i] += m[i] * middle[0] + m[4 + i] * middle[1] + m[8 + i] * middle[2];
      for (let i = 0; i < 12; i++) m[i] *= half;
      n.setMatrix(m);
    }
    doc.createExtension(KHRMeshQuantization).setRequired(true);
  }
}

async function compress(doc) {
  for (const mesh of doc.getRoot().listMeshes()) for (const p of mesh.listPrimitives()) weldPrimitive(p); // exact copies only
  await doc.transform(reorder({ encoder: MeshoptEncoder, target: 'size' }));
  quantizePositions(doc);
  await doc.transform(
    // Coordinates that repeat outside 0..1 are left as floats.
    quantize({ pattern: /^(NORMAL|TANGENT|TEXCOORD_\d|COLOR_\d)$/, quantizeNormal: 12, quantizeTexcoord: 16, quantizeColor: 8, cleanup: false }),
    dedup({ propertyTypes: [PropertyType.ACCESSOR, PropertyType.TEXTURE] }),
    // The page tells materials and nodes by name, and reads attributes no glTF material mentions.
    dedup({ propertyTypes: [PropertyType.MATERIAL], keepUniqueNames: true }),
    prune({ keepAttributes: true, keepLeaves: true, keepSolidTextures: true }),
  );
  doc.createExtension(EXTMeshoptCompression).setRequired(true)
    .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
}

/** Metres one repeat of each texture spans, over all the surfaces that show it. */
function repeats(doc) {
  const cover = new Map();
  for (const node of nodesOf(doc)) {
    const scale = Math.max(...node.getWorldScale().map(Math.abs));
    for (const p of node.getMesh().listPrimitives()) {
      const material = p.getMaterial();
      const shown = [material?.getBaseColorTexture(), material?.getNormalTexture()].filter(Boolean);
      const [position, uv] = [p.getAttribute('POSITION'), p.getAttribute('TEXCOORD_0')];
      if (!shown.length || !uv) continue;
      let area = 0, tiles = 0;
      for (let i = 0; i < vertices(p).getCount(); i += 3) {
        const corner = [0, 1, 2].map((k) => (p.getIndices() ? p.getIndices().getScalar(i + k) : i + k));
        const [a, b, c] = corner.map((v) => position.getElement(v, []));
        const [u, v, w] = b.map((n, k) => n - a[k]), [x, y, z] = c.map((n, k) => n - a[k]);
        area += Math.hypot(v * z - w * y, w * x - u * z, u * y - v * x) * scale * scale;
        const [d, e, f] = corner.map((n) => uv.getElement(n, []));
        tiles += Math.abs((e[0] - d[0]) * (f[1] - d[1]) - (e[1] - d[1]) * (f[0] - d[0]));
      }
      for (const texture of shown) {
        const sum = cover.get(texture) ?? [0, 0];
        cover.set(texture, [sum[0] + area, sum[1] + tiles]);
      }
    }
  }
  return new Map([...cover].map(([texture, [area, tiles]]) => [texture, Math.sqrt(area / Math.max(tiles, 1e-9))]));
}

const weigh = (doc) => doc.getRoot().listTextures().reduce((sum, t) => sum + t.getImage().byteLength, 0);

/** Fewer bits for normals and texture coordinates: far less than a pixel of difference, and a fifth of a heavy file. */
function coarsen(doc) {
  const done = new Set();
  for (const p of primitivesOf(doc)) {
    const uv = p.getAttribute('TEXCOORD_0');
    if (!uv || done.has(uv) || uv.getComponentSize() < 4) continue;
    uv.setArray(uv.getArray().map((v) => Math.round(v * TILE) / TILE));
    done.add(uv);
  }
  doc.createExtension(EXTMeshoptCompression).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
}

/** Until the file of a compressed scene fits in BUDGET: coarser geometry, then smaller textures, always from their `originals`. */
async function slim(doc, originals) {
  if ((await io.writeBinary(doc)).byteLength <= BUDGET) return;
  coarsen(doc);
  const full = (await io.writeBinary(doc)).byteLength;
  console.log(`[pack] over ${BUDGET / 1e6} MB: coarser normals and texture coordinates, ${(full / 1e6).toFixed(2)} MB`);
  if (full <= BUDGET) return;
  const rest = full - weigh(doc);
  const spans = repeats(doc);
  for (const density of DENSITIES) {
    let smaller = 0;
    await Promise.all([...spans].map(async ([texture, span]) => {
      const side = Math.max(SMALLEST, Math.round(span * density));
      if (!originals.has(texture) || Math.max(...texture.getSize()) <= side) return;
      const { image, type } = originals.get(texture);
      await compressTexture(texture.setImage(image).setMimeType(type), { ...WEBP, resize: [side, side] });
      smaller++;
    }));
    if (!smaller) continue;
    const size = rest + weigh(doc);
    console.log(`[pack] over ${BUDGET / 1e6} MB: ${smaller} textures reduced to ${density} px per metre, ${(size / 1e6).toFixed(2)} MB`);
    if (size <= BUDGET) return;
  }
  console.log(`[pack] warning: scene.glb does not fit in ${BUDGET / 1e6} MB, and smaller textures would look blurred`);
}

const scene = await io.read(join(dir, 'scene.glb'));
const originals = new Map(scene.getRoot().listTextures().filter((t) => FROM.test(t.getMimeType()))
  .map((t) => [t, { image: t.getImage(), type: t.getMimeType() }]));
await scene.transform(textureCompress({ ...WEBP, formats: FROM }));
for (const p of primitivesOf(scene)) {
  const material = p.getMaterial();
  const textured = material && (material.listExtensions().length || scene.getGraph().listChildren(material).some((c) => c instanceof Texture));
  if (!textured) p.setAttribute('TEXCOORD_0', null);
}
await compress(scene);
await slim(scene, originals);

const collision = await io.read(join(dir, 'collision.glb'));
const before = triangles(collision);
for (const node of nodesOf(collision)) {
  if (!/^detail-/.test(node.getName())) continue;
  const mesh = node.getMesh();
  const error = COLLISION_ERROR / Math.max(...node.getWorldScale().map(Math.abs));
  for (const p of mesh.listPrimitives()) {
    // Only positions matter here, and a corner split by its normals would tear open.
    for (const name of p.listSemantics()) if (name !== 'POSITION') p.setAttribute(name, null);
    weldPrimitive(p);
    const source = p.getAttribute('POSITION');
    const positions = new Float32Array(source.getCount() * 3);
    for (let i = 0; i < source.getCount(); i++) positions.set(source.getElement(i, []), i * 3);
    const [indices] = MeshoptSimplifier.simplify(new Uint32Array(p.getIndices().getArray()), positions, 3, 0, error, ['ErrorAbsolute', 'Prune']);
    if (indices.length) p.setIndices(p.getIndices().clone().setArray(indices));
    else p.dispose();
  }
  if (!mesh.listPrimitives().length) node.setMesh(null);
}
await compress(collision);

// Write only once both worked.
const files = [['scene.glb', scene], ['collision.glb', collision]];
const packed = await Promise.all(files.map(([, doc]) => io.writeBinary(doc)));
files.forEach(([name, doc], i) => {
  const path = join(dir, name);
  writeFileSync(path, packed[i]);
  const was = doc === collision ? `${before} -> ` : '';
  const { size } = statSync(path), textures = weigh(doc);
  const parts = textures ? ` (textures ${(textures / 1e6).toFixed(2)}, geometry ${((size - textures) / 1e6).toFixed(2)})` : '';
  console.log(`[pack] ${name} ${(size / 1e6).toFixed(2)} MB${parts} ${was}${triangles(doc)} triangles ${primitivesOf(doc).length} primitives`);
});
