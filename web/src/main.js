import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { Character } from './character.js';
import { Collider } from './collider.js';
import { Input } from './input.js';
import { bakedMaterial, sky } from './materials.js';

const $ = (id) => document.getElementById(id);
const canvas = $('view');
const url = (path) => `${import.meta.env.BASE_URL}${path}`;

async function load(manager) {
  const gltf = new GLTFLoader(manager);
  const [info, room, solid, body, light, sunlight, probe] = await Promise.all([
    fetch(url('space/space.json')).then((r) => {
      if (!r.ok) throw new Error(`space.json: ${r.status}`);
      return r.json();
    }),
    gltf.loadAsync(url('space/scene.glb')),
    gltf.loadAsync(url('space/collision.glb')),
    gltf.loadAsync(url('character/walker.glb')),
    new THREE.TextureLoader(manager).loadAsync(url('space/lightmap.webp')),
    new THREE.TextureLoader(manager).loadAsync(url('space/sunlight.webp')),
    new HDRLoader(manager).loadAsync(url('space/probe.hdr')),
  ]);
  return { info, room, solid, body, light, sunlight, probe };
}

async function start() {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.2;
  renderer.shadowMap.enabled = true;

  const manager = new THREE.LoadingManager();
  const progress = $('loading').querySelector('progress');
  manager.onProgress = (_, done, total) => { progress.value = done / total; };
  const { info, room, solid, body, light, sunlight, probe } = await load(manager);
  if (info.title) document.title = info.title;

  const scene = new THREE.Scene();
  scene.add(sky());
  probe.mapping = THREE.EquirectangularReflectionMapping;
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromEquirectangular(probe).texture;
  pmrem.dispose();
  probe.dispose();

  const sunDirection = new THREE.Vector3(...info.sun.direction).normalize();
  const sun = new THREE.DirectionalLight(new THREE.Color(...info.sun.color), info.sun.strength);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -1.3, right: 1.3, top: 1.3, bottom: -1.3, near: 0.1, far: 12 });
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.01;
  sun.shadow.radius = 3;
  scene.add(sun, sun.target);

  for (const map of [light, sunlight]) {
    map.flipY = false;
    map.generateMipmaps = false;
    map.minFilter = THREE.LinearFilter;
  }
  light.channel = 1;
  light.colorSpace = THREE.SRGBColorSpace;
  sunlight.format = THREE.RedFormat;
  const { center, radius } = info.stage;
  const fade = new THREE.Vector4(center[0], center[1], center[2], radius);
  const anisotropy = renderer.capabilities.getMaxAnisotropy();
  room.scene.traverse((o) => {
    if (!o.isMesh) return;
    const m = o.material;
    for (const t of [m.map, m.normalMap]) if (t) t.anisotropy = anisotropy;
    if (!o.geometry.attributes.uv1 || m.transparent) {
      m.envMapIntensity = 1.6;
      m.depthWrite = false;
      return;
    }
    o.receiveShadow = true;
    bakedMaterial(m, { lightMap: light, sunMap: sunlight, range: info.lightmapRange, fade: m.name === 'stage' ? fade : null });
  });
  scene.add(room.scene);

  const collider = new Collider(solid.scene);
  const character = new Character(body, info.characterHeight, collider, info.stage);
  const spawn = new THREE.Vector3(...info.spawn);
  character.place(spawn, new THREE.Vector3(...info.look));
  scene.add(character.object);

  const camera = new THREE.PerspectiveCamera(55, 1, 0.03, 200);
  const input = new Input(canvas, $('stick'));
  const view = { yaw: character.heading + Math.PI, pitch: 0.12, distance: 2.4, now: 2.4, first: false };

  function setFirst(first) {
    view.first = first;
    $('mode').textContent = first ? 'Ver personaje' : 'Primera persona';
  }
  $('mode').addEventListener('click', (e) => {
    setFirst(!view.first);
    e.currentTarget.blur();
  });

  const pivot = new THREE.Vector3();
  const back = new THREE.Vector3();
  const side = new THREE.Vector3();
  const probeFrom = new THREE.Vector3();

  function aim(dt) {
    const look = input.takeLook();
    const speed = 0.0045;
    view.yaw -= look.x * speed;
    view.pitch = THREE.MathUtils.clamp(view.pitch + look.y * speed, view.first ? -1.3 : -0.5, 1.3);
    if (look.zoom && !view.first) view.distance = THREE.MathUtils.clamp(view.distance * Math.exp(look.zoom * 0.001), 0.9, 4);

    const p = character.object.position;
    back.set(Math.sin(view.yaw) * Math.cos(view.pitch), Math.sin(view.pitch), Math.cos(view.yaw) * Math.cos(view.pitch));
    const eye = character.height * (view.first ? 0.93 : 0.82);
    pivot.set(p.x, p.y + eye, p.z);
    if (view.first) {
      camera.position.copy(pivot);
      character.show(false);
    } else {
      // Several rays, because one slips past the edge of a door or a shelf.
      let free = view.distance;
      side.set(Math.cos(view.yaw), 0, -Math.sin(view.yaw));
      for (const [x, y] of [[0, 0], [0.12, 0], [-0.12, 0], [0, 0.1], [0, -0.1]]) {
        probeFrom.copy(pivot).addScaledVector(side, x);
        probeFrom.y += y;
        free = Math.min(free, collider.cast(probeFrom, back, view.distance + 0.15) - 0.15);
      }
      free = Math.max(0.05, free);
      view.now = free < view.now ? free : THREE.MathUtils.lerp(view.now, free, 1 - Math.exp(-dt * 5));
      camera.position.copy(pivot).addScaledVector(back, view.now);
      character.show(view.now > 0.45);
    }
    camera.lookAt(probeFrom.copy(camera.position).sub(back));
  }

  function resize() {
    const { innerWidth: w, innerHeight: h } = window;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.fov = w < h ? 72 : 55;
    camera.updateProjectionMatrix();
  }
  addEventListener('resize', resize);
  resize();

  const wish = new THREE.Vector3();
  let walked = 0;
  function step(dt) {
    const move = input.move();
    // Screen right is (cos, -sin) of the yaw; forward is away from the camera.
    wish.set(Math.cos(view.yaw) * move.x - Math.sin(view.yaw) * move.y, 0, -Math.sin(view.yaw) * move.x - Math.cos(view.yaw) * move.y);
    character.update(dt, wish, move.run);
    character.updateLight(sunDirection, dt);
    const p = character.object.position;
    sun.target.position.set(p.x, p.y + character.height / 2, p.z);
    sun.position.copy(sun.target.position).addScaledVector(sunDirection, 5);
    aim(dt);
    walked += character.speed * dt;
    if (walked > 3) $('hint').classList.add('gone');
  }

  /** Draw one frame, from the walking camera or from a fixed viewpoint. */
  function render(fixed) {
    if (fixed) {
      camera.position.set(...fixed.eye);
      camera.lookAt(...fixed.target);
      camera.fov = fixed.fov;
      camera.updateProjectionMatrix();
    }
    renderer.render(scene, camera);
    if (fixed) resize();
  }

  let last = performance.now();
  renderer.setAnimationLoop((now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    step(dt);
    render();
  });

  // Handle for checks from the console: positions, fixed viewpoints, stepping without real time.
  window.space = { character, collider, view, input, camera, renderer, scene, info, step, render, setFirst };
  $('loading').classList.add('gone');
}

start().catch((error) => {
  console.error(error);
  $('loading').innerHTML = '<b>No se pudo cargar el recorrido.</b><span>Recargá la página para intentar de nuevo.</span>';
});
