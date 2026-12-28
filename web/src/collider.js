import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const STEP = 0.35; // highest step the character climbs, up or down
const GAP = 0.4; // metres of missing floor the character steps over: its own width
const DOWN = new THREE.Vector3(0, -1, 0);

export class Collider {
  constructor(root, skip = () => false) {
    const parts = [];
    this.point = new THREE.Vector3();
    root.updateMatrixWorld(true);
    root.traverse((o) => {
      if (!o.isMesh || skip(o)) return;
      const geometry = new THREE.BufferGeometry();
      // Packed positions are 16-bit steps, maybe interleaved: matrices need plain metres.
      const { position } = o.geometry.attributes;
      const points = new Float32Array(position.count * 3);
      for (let i = 0; i < position.count; i++) this.point.fromBufferAttribute(position, i).toArray(points, i * 3);
      geometry.setAttribute('position', new THREE.BufferAttribute(points, 3));
      geometry.setIndex(o.geometry.index?.clone() ?? Array.from({ length: position.count }, (_, i) => i));
      parts.push(geometry.applyMatrix4(o.matrixWorld));
    });
    this.bvh = new MeshBVH(mergeGeometries(parts));
    this.segment = new THREE.Line3();
    this.box = new THREE.Box3();
    this.ray = new THREE.Ray();
    this.onTriangle = new THREE.Vector3();
    this.onSegment = new THREE.Vector3();
  }

  /** Distance to the first surface, or Infinity. */
  cast(origin, direction, far = Infinity) {
    this.ray.set(origin, direction);
    const hit = this.bvh.raycastFirst(this.ray, THREE.DoubleSide, 0, far);
    return hit ? hit.distance : Infinity;
  }

  /** Height of the first floor under a spot, or null. */
  ground(x, y, z) {
    const from = this.onSegment.set(x, y + STEP, z);
    const distance = this.cast(from, DOWN);
    return distance === Infinity ? null : from.y - distance;
  }

  /**
   * Height to stand at on x, z coming from a floor at `y`, or null where the drop is too high to climb back.
   * `open` is the height of the open ground, for where the model has no floor.
   */
  footing(x, y, z, open) {
    const near = (dx, dz) => {
      const floor = this.ground(x + dx, y, z + dz) ?? open;
      return Math.abs(floor - y) < STEP ? floor : null;
    };
    const floor = near(0, 0);
    if (floor !== null) return floor;
    // A seam between two floors: there is one on each side, closer together than the character is wide.
    for (let turn = 0; turn < 4; turn++) {
      const cos = Math.cos((turn * Math.PI) / 4), sin = Math.sin((turn * Math.PI) / 4);
      for (let a = 0.05; a < GAP; a += 0.05) {
        if (near(cos * a, sin * a) !== null && near(cos * (a - GAP), sin * (a - GAP)) !== null) return y;
      }
    }
    return null;
  }

  /** Push an upright capsule out of the walls, sideways only. Moves `position` (the feet). */
  separate(position, radius, height) {
    const { segment, box, onTriangle, onSegment } = this;
    segment.start.set(position.x, position.y + STEP + radius, position.z);
    segment.end.set(position.x, position.y + height - radius, position.z);
    box.setFromPoints([segment.start, segment.end]).expandByScalar(radius);
    this.bvh.shapecast({
      intersectsBounds: (b) => b.intersectsBox(box),
      intersectsTriangle: (triangle) => {
        const distance = triangle.closestPointToSegment(segment, onTriangle, onSegment);
        if (distance >= radius) return;
        const push = onSegment.sub(onTriangle).setY(0);
        if (push.lengthSq() < 1e-10) return;
        push.setLength(radius - distance);
        segment.start.add(push);
        segment.end.add(push);
        box.translate(push);
      },
    });
    position.x = segment.start.x;
    position.z = segment.start.z;
  }
}
