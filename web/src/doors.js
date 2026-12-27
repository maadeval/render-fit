import * as THREE from 'three';

const NEAR = 1.15; // metres from the leaf at which a door opens
const OPEN = 1.6; // radians
const TALL = 2.1; // metres

/** Doors swing away from the character when it comes near, and close behind it. */
export class Doors {
  constructor(list, root) {
    this.doors = list.map(({ hinge, tip }, i) => {
      const parts = [];
      root.traverse((o) => [`door-${i}`, `door-${i}-glass`].includes(o.name) && parts.push(o));
      const start = new THREE.Vector3(...hinge);
      const arm = new THREE.Vector3(...tip).sub(start).setY(0);
      return { parts, start, arm, side: 1, angle: 0 };
    });
    this.to = new THREE.Vector3();
  }

  /** Distance along a ray to the first closed door, or Infinity: keeps the camera in the room. */
  cast(origin, direction) {
    let first = Infinity;
    for (const { start, arm, angle } of this.doors) {
      if (Math.abs(angle) > 0.1) continue;
      const slope = direction.x * arm.z - direction.z * arm.x;
      const ox = start.x - origin.x, oz = start.z - origin.z;
      const distance = (ox * arm.z - oz * arm.x) / slope;
      if (!(distance > 0 && distance < first)) continue;
      const along = ((direction.x * distance - ox) * arm.x + (direction.z * distance - oz) * arm.z) / arm.lengthSq();
      const y = origin.y + direction.y * distance - start.y;
      if (along > 0 && along < 1 && y > 0 && y < TALL) first = distance;
    }
    return first;
  }

  update(position, dt) {
    for (const door of this.doors) {
      const { start, arm, parts } = door;
      const to = this.to.copy(position).sub(start);
      const level = Math.abs(to.y) < 1;
      to.y = 0;
      const t = THREE.MathUtils.clamp(to.dot(arm) / arm.lengthSq(), 0, 1);
      const near = level && Math.hypot(to.x - arm.x * t, to.z - arm.z * t) < NEAR;
      // Turning by +angle about Y moves the tip towards (arm.z, -arm.x): choose the side without the character.
      if (near && Math.abs(door.angle) < 0.02) door.side = to.x * arm.z - to.z * arm.x > 0 ? -1 : 1;
      door.angle += ((near ? OPEN * door.side : 0) - door.angle) * (1 - Math.exp(-dt * 6));
      for (const o of parts) o.rotation.y = door.angle;
    }
  }
}
