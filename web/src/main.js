import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { Character } from './character.js';
import { Collider } from './collider.js';
import { Doors } from './doors.js';
import { drawing } from './drawing.js';
import { Input } from './input.js';
import { bakedMaterial, sky } from './materials.js';

const $ = (id) => document.getElementById(id);
const canvas = $('view');
const url = (path) => `${import.meta.env.BASE_URL}${path}`;

class NoSpaces extends Error {}

async function load(manager) {
  const gltf = new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder);
  const get = async (path) => {
    const r = await fetch(url(path));
    if (!r.ok) throw new Error(`${path}: ${r.status}`);
    return r;
  };
  const list = await fetch(url('spaces/index.json'));
  // Without the file, the server of Vite answers with the page itself.
  const missing = list.status === 404 || (list.ok && list.headers.get('content-type')?.includes('html'));
  if (!missing && !list.ok) throw new Error(`spaces/index.json: ${list.status}`);
  const spaces = missing ? [] : await list.json();
  if (!spaces.length) throw new NoSpaces('spaces/index.json has no spaces');
  const asked = new URLSearchParams(location.search).get('space');
  const current = asked === null ? spaces[0] : spaces.find((s) => s.name === asked);
  if (!current) throw new Error(`Unknown space: ${asked}`);
  const dir = `spaces/${current.name}`;
  const info = await (await get(`${dir}/space.json`)).json();
  const [room, solid, body, light, sunlight, lines, ...probes] = await Promise.all([
    gltf.loadAsync(url(`${dir}/scene.glb`)),
    gltf.loadAsync(url(`${dir}/collision.glb`)),
    gltf.loadAsync(url('character/walker.glb')),
    new THREE.TextureLoader(manager).loadAsync(url(`${dir}/lightmap.webp`)),
    new THREE.TextureLoader(manager).loadAsync(url(`${dir}/sunlight.webp`)),
    info.drawing && get(`${dir}/drawing.bin`).then((r) => r.arrayBuffer()),
    ...info.probes.map((_, i) => new HDRLoader(manager).loadAsync(url(`${dir}/probe-${i}.hdr`))),
  ]);
  return { spaces, current, info, room, solid, body, light, sunlight, lines, probes };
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
  const { spaces, current, info, room, solid, body, light, sunlight, lines, probes } = await load(manager);
  if (info.title) document.title = info.title;

  const scene = new THREE.Scene();
  scene.add(sky());
  const pmrem = new THREE.PMREMGenerator(renderer);
  const reflections = probes.map((probe, i) => {
    probe.mapping = THREE.EquirectangularReflectionMapping;
    const { texture } = pmrem.fromEquirectangular(probe);
    probe.dispose();
    return { texture, at: new THREE.Vector3(...info.probes[i]) };
  });
  pmrem.dispose();
  const reflectionAt = (p) => reflections.reduce((a, b) => (b.at.distanceToSquared(p) < a.at.distanceToSquared(p) ? b : a)).texture;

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
  room.scene.updateMatrixWorld(true);
  const box = new THREE.Box3();
  const middle = new THREE.Vector3();
  room.scene.traverse((o) => {
    if (!o.isMesh) return;
    // A material with several parts makes one mesh each, under a group with the part's name.
    const name = o.parent === room.scene ? o.name : o.parent.name || o.name;
    const m = o.material = o.material.clone();
    const zone = /^(?:space|detail)-(\d+)$/.exec(name);
    m.envMap = zone ? reflections[zone[1]].texture : reflectionAt(box.setFromObject(o).getCenter(middle));
    m.vertexColors = false; // the loader would paint with COLOR_0, which holds light
    for (const t of [m.map, m.normalMap]) if (t) t.anisotropy = anisotropy;
    if (name === 'drawing') {
      o.material = new THREE.MeshBasicMaterial({ color: m.color });
      o.position.y += 0.003 / o.parent.scale.y; // packing may scale the node
      return;
    }
    const dense = /^detail-\d+$/.test(name); // light per vertex instead of in the lightmap
    if (/-glass$/.test(name)) {
      m.envMapIntensity = 1.6;
      m.depthWrite = false;
      return;
    }
    if (m.transparent) m.depthWrite = false; // the folds of a curtain add up instead of hiding each other
    o.receiveShadow = true;
    if (m.name === 'stage') {
      // Drawings and floors lie right on the ground: keep it behind them at any distance.
      Object.assign(m, { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 8 });
      m.envMap = reflections[0].texture;
    }
    bakedMaterial(m, { ...(!dense && { lightMap: light, sunMap: sunlight }), range: info.lightmapRange, fade: m.name === 'stage' ? fade : null });
  });
  scene.add(room.scene);

  if (lines) scene.add(drawing(lines, info.drawing));

  const collider = new Collider(solid.scene);
  const opaque = new Collider(solid.scene, (o) => /-glass/.test(`${o.name} ${o.parent.name}`));
  const doors = new Doors(info.doors, room.scene);
  const character = new Character(body, info.characterHeight, collider, opaque, info.stage);
  const spawn = new THREE.Vector3(...info.spawn);
  character.place(spawn, new THREE.Vector3(...info.look));
  scene.add(character.object);

  const camera = new THREE.PerspectiveCamera(55, 1, 0.03, 400);
  const input = new Input(canvas, $('stick'));
  const view = { yaw: character.heading + Math.PI, pitch: 0.12, distance: 2.4, now: 2.4, first: false, orbit: null };

  let walked = 0; // metres since the last jump
  let total = 0;
  const places = $('places');
  function mark(name) {
    for (const b of places.children) {
      const pressed = b.textContent === name;
      b.setAttribute('aria-pressed', pressed);
      if (pressed) b.scrollIntoView({ block: 'nearest', inline: 'center' });
    }
  }

  /** Jump to a place: a spot to stand on and, with a distance, a point to look at from above. */
  function goTo(place) {
    if (place.position) character.place(new THREE.Vector3(...place.position), new THREE.Vector3(...place.look));
    if (place.distance) {
      view.orbit = { target: new THREE.Vector3(...place.target), distance: place.distance };
      view.yaw = 0.95;
      view.pitch = 0.62;
      character.show(true);
    } else {
      view.orbit = null;
      view.yaw = character.heading + Math.PI;
      view.pitch = 0.12;
      view.now = view.distance;
    }
    mark(place.name);
    walked = 0;
  }
  for (const place of info.places) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = place.name;
    button.addEventListener('click', () => {
      goTo(place);
      button.blur();
    });
    places.append(button);
  }
  places.hidden = !info.places.length;
  if (info.places.length) goTo(info.places[0]);

  // The other spaces, as plain links: each one is a page of its own.
  if (spaces.length > 1) {
    $('spaces').hidden = false;
    $('spaces').querySelector('summary').textContent = current.title;
    $('spaces').querySelector('nav').append(...spaces.filter((s) => s !== current).map((s) => {
      const link = document.createElement('a');
      link.href = `?space=${encodeURIComponent(s.name)}`;
      link.textContent = s.title;
      return link;
    }));
    canvas.addEventListener('pointerdown', () => { $('spaces').open = false; });
  }

  function setFirst(first) {
    view.orbit = null;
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
    if (view.orbit) {
      const { orbit } = view;
      orbit.distance = THREE.MathUtils.clamp(orbit.distance * Math.exp(look.zoom * 0.001), 5, 90);
      view.pitch = Math.max(view.pitch, 0.08);
    }
    back.set(Math.sin(view.yaw) * Math.cos(view.pitch), Math.sin(view.pitch), Math.cos(view.yaw) * Math.cos(view.pitch));
    const eye = character.height * (view.first ? 0.93 : 0.82);
    pivot.set(p.x, p.y + eye, p.z);
    if (view.orbit) {
      camera.position.copy(view.orbit.target).addScaledVector(back, view.orbit.distance);
    } else if (view.first) {
      camera.position.copy(pivot);
      character.show(false);
    } else {
      // Several rays, because one slips past the edge of a door or a shelf.
      let free = view.distance;
      side.set(Math.cos(view.yaw), 0, -Math.sin(view.yaw));
      for (const [x, y] of [[0, 0], [0.12, 0], [-0.12, 0], [0, 0.1], [0, -0.1]]) {
        probeFrom.copy(pivot).addScaledVector(side, x);
        probeFrom.y += y;
        free = Math.min(free, collider.cast(probeFrom, back, view.distance + 0.15) - 0.15, doors.cast(probeFrom, back) - 0.15);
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
  function step(dt) {
    const move = input.move();
    if (move.x || move.y) {
      // Walking brings the camera back to the character, and leaves the place just visited.
      view.orbit = null;
      if (walked > 1.5) mark(null);
    }
    // Screen right is (cos, -sin) of the yaw; forward is away from the camera.
    wish.set(Math.cos(view.yaw) * move.x - Math.sin(view.yaw) * move.y, 0, -Math.sin(view.yaw) * move.x - Math.cos(view.yaw) * move.y);
    character.update(dt, wish, move.run);
    character.updateLight(sunDirection, dt);
    const p = character.object.position;
    doors.update(p, dt);
    scene.environment = reflectionAt(p);
    sun.target.position.set(p.x, p.y + character.height / 2, p.z);
    sun.position.copy(sun.target.position).addScaledVector(sunDirection, 5);
    aim(dt);
    walked += character.speed * dt;
    total += character.speed * dt;
    if (total > 3) $('hint').classList.add('gone');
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
  window.space = { character, collider, view, input, camera, renderer, scene, info, doors, step, render, setFirst, goTo };
  $('loading').classList.add('gone');
}

start().catch((error) => {
  if (error instanceof NoSpaces) {
    $('loading').innerHTML = '<b>Todavía no hay espacios.</b><span>Para publicar uno: <code>npm run draft -- input/archivo.skp</code> y después <code>npm run space -- spaces/archivo.json</code></span>';
    return;
  }
  console.error(error);
  $('loading').innerHTML = '<b>No se pudo cargar el recorrido.</b><span>Recargá la página para intentar de nuevo.</span>';
});
