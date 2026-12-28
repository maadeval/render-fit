// Compress what Blender exported, in place: scene.glb and collision.glb of a space.
// Usage: node scripts/pack_web.mjs <out_dir>
import { statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger, NodeIO, PropertyType, Texture } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { dedup, prune, quantize, reorder, textureCompress, weldPrimitive } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const PRECISION = 0.0005; // metres a vertex may move along each axis
const COLLISION_ERROR = 0.02; // metres the dense parts may move where they are only walked into
const STEPS = 32767;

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

const scene = await io.read(join(dir, 'scene.glb'));
await scene.transform(textureCompress({ encoder: sharp, targetFormat: 'webp', quality: 88, formats: /png|jpeg/ })); // never lose quality twice
for (const p of primitivesOf(scene)) {
  const material = p.getMaterial();
  const textured = material && (material.listExtensions().length || scene.getGraph().listChildren(material).some((c) => c instanceof Texture));
  if (!textured) p.setAttribute('TEXCOORD_0', null);
}
await compress(scene);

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
  console.log(`[pack] ${name} ${(statSync(path).size / 1e6).toFixed(2)} MB ${was}${triangles(doc)} triangles ${primitivesOf(doc).length} primitives`);
});
