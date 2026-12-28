import * as THREE from 'three';
import { characterMaterial, feet, occluders, sunByHeight, SUN_SAMPLES } from './materials.js';

const WALK = 1.25;
const RUN = 2.8;
const RADIUS = 0.2;
const TURNS = [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2, 1.5, -1.5]; // radians off the way wished, to slide along an edge
const AWAY = [2, -2, 2.6, -2.6, Math.PI]; // and back from it

export class Character {
  constructor(gltf, height, collider, opaque, stage) {
    this.collider = collider;
    this.opaque = opaque; // what stops the sun: everything but glass
    this.stage = stage;
    this.height = height;
    this.object = new THREE.Group();
    this.object.add(gltf.scene);
    this.velocity = new THREE.Vector3();
    this.fall = 0;
    this.heading = 0;

    const skin = characterMaterial({ color: 0xd8d0c4, roughness: 0.62 });
    const joints = characterMaterial({ color: 0x3a332d, roughness: 0.5 });
    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      o.material = o.name.includes('Joints') ? joints : skin;
      o.castShadow = true;
      o.receiveShadow = true;
      o.frustumCulled = false;
    });
    this.meshes = [];
    gltf.scene.traverse((o) => o.isMesh && this.meshes.push(o));

    const bone = (name) => gltf.scene.getObjectByName(`mixamorig${name}`);
    this.bones = { hips: bone('Hips'), chest: bone('Spine2'), left: bone('LeftFoot'), right: bone('RightFoot') };

    this.mixer = new THREE.AnimationMixer(gltf.scene);
    const clip = (name) => THREE.AnimationClip.findByName(gltf.animations, name);
    this.actions = Object.fromEntries(['idle', 'walk', 'run'].map((n) => [n, this.mixer.clipAction(clip(n))]));

    this.actions.idle.play();
    this.mixer.update(0);
    gltf.scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(gltf.scene, true);
    gltf.scene.scale.multiplyScalar(height / (box.max.y - box.min.y));
    this.actions.idle.stop();

    // Speed each clip was animated for, so feet do not slide.
    this.pace = { walk: this.measure('walk'), run: this.measure('run') };
    for (const a of Object.values(this.actions)) a.play().setEffectiveWeight(0);
    this.actions.idle.setEffectiveWeight(1);
  }

  measure(name) {
    const action = this.actions[name].reset().play();
    const { left, right } = this.bones;
    const steps = 60;
    const dt = action.getClip().duration / steps;
    const speeds = [];
    const now = new THREE.Vector3();
    let last = null;
    for (let i = 0; i <= steps; i++) {
      this.mixer.update(i ? dt : 0);
      this.object.updateMatrixWorld(true);
      const l = left.getWorldPosition(new THREE.Vector3());
      const r = right.getWorldPosition(new THREE.Vector3());
      const planted = l.y < r.y ? 'l' : 'r';
      now.copy(planted === 'l' ? l : r);
      if (last?.planted === planted) speeds.push(Math.abs(now.z - last.z) / dt);
      last = { planted, z: now.z };
    }
    action.stop();
    return speeds.sort((a, b) => a - b)[speeds.length >> 1];
  }

  place(position, lookAt) {
    this.object.position.copy(position);
    this.heading = Math.atan2(lookAt.x - position.x, lookAt.z - position.z);
    this.object.rotation.y = this.heading;
    this.velocity.set(0, 0, 0);
    this.fall = 0;
    this.floor = this.collider.ground(position.x, position.y, position.z) ?? this.stage.center[1];
  }

  /** Move by x, z, out of the walls and within the stage: the floor found there, or null where it must not go. */
  shift(x, z) {
    const p = this.object.position;
    const { center, radius } = this.stage;
    p.x += x;
    p.z += z;
    this.collider.separate(p, RADIUS, this.height);
    const off = Math.hypot(p.x - center[0], p.z - center[2]);
    const limit = radius * 0.6;
    if (off > limit) {
      p.x = center[0] + ((p.x - center[0]) * limit) / off;
      p.z = center[2] + ((p.z - center[2]) * limit) / off;
    }
    return this.collider.footing(p.x, this.floor, p.z, center[1]);
  }

  /** Walk one short stretch, turning along the edge of a drop too high to climb back. */
  advance(x, z) {
    const p = this.object.position;
    const { x: fromX, z: fromZ } = p;
    const attempt = (turn, share) => {
      p.x = fromX;
      p.z = fromZ;
      const cos = Math.cos(turn) * share, sin = Math.sin(turn) * share;
      return this.shift(x * cos - z * sin, z * cos + x * sin);
    };
    for (const turn of TURNS) {
      const floor = attempt(turn, Math.cos(turn));
      if (floor === null) continue;
      this.floor = floor;
      return;
    }
    // On the rounded edge of a sofa the body may be pushed towards the drop whichever way it goes: let it down.
    const trapped = AWAY.every((turn) => attempt(turn, 1) === null);
    p.x = fromX;
    p.z = fromZ;
    if (!trapped) return;
    this.shift(x, z);
    this.floor = this.collider.ground(p.x, this.floor, p.z) ?? this.stage.center[1];
  }

  update(dt, wish, run) {
    const p = this.object.position;
    const target = wish.clone().multiplyScalar(run ? RUN : WALK);
    this.velocity.lerp(target, 1 - Math.exp(-dt * 9));
    const before = p.clone();
    const move = this.velocity.length() * dt;
    const steps = Math.max(1, Math.ceil(move / (RADIUS * 0.5)));
    for (let i = 0; i < steps; i++) this.advance((this.velocity.x * dt) / steps, (this.velocity.z * dt) / steps);

    // Small steps are smoothed, the rest falls.
    if (this.floor < p.y - 0.4) {
      this.fall += 9.8 * dt;
      p.y = Math.max(this.floor, p.y - this.fall * dt);
    } else {
      this.fall = 0;
      p.y += (this.floor - p.y) * (1 - Math.exp(-dt * 18));
    }

    if (wish.lengthSq() > 0.01) {
      const turn = Math.atan2(wish.x, wish.z) - this.heading;
      this.heading += Math.atan2(Math.sin(turn), Math.cos(turn)) * (1 - Math.exp(-dt * 10));
      this.object.rotation.y = this.heading;
    }

    // Animate the distance really covered: against a wall the character stops walking.
    const speed = dt > 0 ? Math.hypot(p.x - before.x, p.z - before.z) / dt : 0;
    this.speed = THREE.MathUtils.lerp(this.speed ?? 0, speed, 1 - Math.exp(-dt * 14));
    const s = this.speed;
    const running = THREE.MathUtils.smoothstep(s, WALK * 1.15, RUN * 0.8);
    const walking = THREE.MathUtils.smoothstep(s, 0.05, WALK * 0.6);
    this.actions.idle.setEffectiveWeight(1 - walking);
    this.actions.walk.setEffectiveWeight(walking * (1 - running)).setEffectiveTimeScale(Math.max(0.4, s / this.pace.walk));
    this.actions.run.setEffectiveWeight(walking * running).setEffectiveTimeScale(Math.max(0.4, s / this.pace.run));
    this.mixer.update(dt);
  }

  updateLight(sun, dt) {
    const p = this.object.position;
    feet.value.set(p.y, this.height);
    const from = new THREE.Vector3();
    for (let i = 0; i < SUN_SAMPLES; i++) {
      from.set(p.x, p.y + 0.05 + (i / (SUN_SAMPLES - 1)) * (this.height - 0.1), p.z);
      const seen = this.opaque.cast(from, sun) === Infinity ? 1 : 0;
      sunByHeight.value[i] += (seen - sunByHeight.value[i]) * (1 - Math.exp(-dt * 12));
    }
    this.object.updateMatrixWorld(true);
    const radii = { hips: 0.17, chest: 0.19, left: 0.085, right: 0.085 };
    Object.entries(radii).forEach(([name, r], i) => {
      this.bones[name].getWorldPosition(from);
      occluders.value[i].set(from.x, from.y, from.z, r);
    });
  }

  /** In first person the body is not drawn, but it still casts its shadow. */
  show(visible) {
    for (const m of this.meshes) m.material.colorWrite = m.material.depthWrite = visible;
  }
}
