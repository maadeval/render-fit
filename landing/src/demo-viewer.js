import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { Character } from '../../web/src/character.js';
import { Collider } from '../../web/src/collider.js';
import { Doors } from '../../web/src/doors.js';
import { drawing } from '../../web/src/drawing.js';
import { bakedMaterial, sky } from '../../web/src/materials.js';

const KEYS = {
  KeyW: [0, 1],
  ArrowUp: [0, 1],
  KeyS: [0, -1],
  ArrowDown: [0, -1],
  KeyA: [-1, 0],
  ArrowLeft: [-1, 0],
  KeyD: [1, 0],
  ArrowRight: [1, 0],
};

const assetUrl = (rel) => `${import.meta.env.BASE_URL}${rel}`;

/**
 * Scoped input controller for an embedded scrollable landing page:
 * - Captures keyboard & wheel only while the 3D canvas/shell is active, never hijacking page scroll or tablists elsewhere.
 */
class EmbeddedInput {
  constructor(shell, canvas, stick) {
    this.look = { x: 0, y: 0 };
    this.zoom = 0;
    this.stick = { x: 0, y: 0 };
    this.down = new Set();
    this.engaged = false;

    canvas.tabIndex = 0;
    canvas.addEventListener('focus', () => { this.engaged = true; });
    canvas.addEventListener('blur', () => {
      this.engaged = false;
      this.down.clear();
    });

    window.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape' && document.activeElement === canvas) {
        this.down.clear();
        canvas.blur();
        return;
      }
      const inCanvas = document.activeElement === canvas;
      const inShell = shell.contains(document.activeElement) && document.activeElement?.tagName !== 'BUTTON';
      if (!inCanvas && !inShell) return;
      if (e.code in KEYS) e.preventDefault();
      this.down.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.down.delete(e.code));
    window.addEventListener('blur', () => this.down.clear());

    const pointers = new Map();
    const spread = () => {
      const [a, b] = [...pointers.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    canvas.addEventListener('pointerdown', (e) => {
      canvas.focus({ preventScroll: true });
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    });
    canvas.addEventListener('pointermove', (e) => {
      const last = pointers.get(e.pointerId);
      if (!last) return;
      const before = pointers.size === 2 ? spread() : 0;
      if (pointers.size === 1) {
        this.look.x += e.clientX - last.x;
        this.look.y += e.clientY - last.y;
      }
      last.x = e.clientX;
      last.y = e.clientY;
      if (pointers.size === 2) this.zoom -= (spread() - before) * 3;
    });
    for (const type of ['pointerup', 'pointercancel']) {
      canvas.addEventListener(type, (e) => pointers.delete(e.pointerId));
    }
    canvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.engaged && document.fullscreenElement !== shell) return;
        e.preventDefault();
        this.zoom += e.deltaY;
      },
      { passive: false },
    );

    const knob = stick.firstElementChild;
    const moveStick = (e) => {
      const r = stick.getBoundingClientRect();
      let x = (e.clientX - r.left - r.width / 2) / (r.width / 2);
      let y = (e.clientY - r.top - r.height / 2) / (r.height / 2);
      const l = Math.max(1, Math.hypot(x, y));
      x /= l;
      y /= l;
      this.stick = { x, y: -y };
      knob.style.translate = `${x * 26}px ${y * 26}px`;
    };
    stick.addEventListener('pointerdown', (e) => {
      stick.setPointerCapture(e.pointerId);
      moveStick(e);
    });
    stick.addEventListener('pointermove', (e) => stick.hasPointerCapture(e.pointerId) && moveStick(e));
    for (const type of ['pointerup', 'pointercancel']) {
      stick.addEventListener(type, () => {
        this.stick = { x: 0, y: 0 };
        knob.style.translate = '';
      });
    }
  }

  move() {
    let { x, y } = this.stick;
    const pushed = Math.hypot(x, y);
    for (const code of this.down) {
      const k = KEYS[code];
      if (k) {
        x += k[0];
        y += k[1];
      }
    }
    const l = Math.hypot(x, y);
    if (l < 0.12) return { x: 0, y: 0, run: false };
    const scale = l > 1 ? 1 / l : 1;
    return {
      x: x * scale,
      y: y * scale,
      run: this.down.has('ShiftLeft') || this.down.has('ShiftRight') || pushed > 0.97,
    };
  }

  takeLook() {
    const look = { ...this.look, zoom: this.zoom };
    this.look.x = this.look.y = this.zoom = 0;
    return look;
  }
}

async function loadAtelier(manager) {
  const gltf = new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder);
  const get = async (rel) => {
    const r = await fetch(assetUrl(rel));
    if (!r.ok) throw new Error(`${rel}: ${r.status}`);
    return r;
  };
  const dir = 'spaces/atelier';
  const info = await (await get(`${dir}/space.json`)).json();
  const [room, solid, body, light, sunlight, lines, ...probes] = await Promise.all([
    gltf.loadAsync(assetUrl(`${dir}/scene.glb`)),
    gltf.loadAsync(assetUrl(`${dir}/collision.glb`)),
    gltf.loadAsync(assetUrl('character/walker.glb')),
    new THREE.TextureLoader(manager).loadAsync(assetUrl(`${dir}/lightmap.webp`)),
    new THREE.TextureLoader(manager).loadAsync(assetUrl(`${dir}/sunlight.webp`)),
    info.drawing ? get(`${dir}/drawing.bin`).then((r) => r.arrayBuffer()) : Promise.resolve(null),
    ...info.probes.map((_, i) => new HDRLoader(manager).loadAsync(assetUrl(`${dir}/probe-${i}.hdr`))),
  ]);
  return { info, room, solid, body, light, sunlight, lines, probes };
}

export async function mountDemoViewer({
  shell,
  viewport,
  canvas,
  poster,
  stick,
  placesNav,
  modeBtn,
  fsBtn,
  statusEl,
  demoCopy,
  initialPlace = null,
}) {
  let copy = demoCopy;
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.2;
  renderer.shadowMap.enabled = true;

  const manager = new THREE.LoadingManager();
  manager.onProgress = (_, done, total) => {
    if (total > 0) {
      const pct = Math.round((done / total) * 100);
      statusEl.textContent = `${copy.loadingLabel} (${pct}%)`;
    }
  };

  const { info, room, solid, body, light, sunlight, lines, probes } = await loadAtelier(manager);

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
  const reflectionAt = (p) =>
    reflections.reduce((a, b) => (b.at.distanceToSquared(p) < a.at.distanceToSquared(p) ? b : a)).texture;

  const sunDirection = new THREE.Vector3(...info.sun.direction).normalize();
  const sun = new THREE.DirectionalLight(new THREE.Color(...info.sun.color), info.sun.strength);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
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
    const name = o.parent === room.scene ? o.name : o.parent.name || o.name;
    const m = (o.material = o.material.clone());
    const zone = /^(?:space|detail)-(\d+)$/.exec(name);
    m.envMap = zone ? reflections[zone[1]].texture : reflectionAt(box.setFromObject(o).getCenter(middle));
    m.vertexColors = false;
    for (const t of [m.map, m.normalMap]) if (t) t.anisotropy = anisotropy;
    if (name === 'drawing') {
      o.material = new THREE.MeshBasicMaterial({ color: m.color });
      o.position.y += 0.003 / o.parent.scale.y;
      return;
    }
    const dense = /^detail-\d+$/.test(name);
    if (/-glass$/.test(name)) {
      m.envMapIntensity = 1.6;
      m.depthWrite = false;
      return;
    }
    if (m.transparent) m.depthWrite = false;
    o.receiveShadow = true;
    if (m.name === 'stage') {
      Object.assign(m, { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 8 });
      m.envMap = reflections[0].texture;
    }
    bakedMaterial(m, {
      ...(!dense && { lightMap: light, sunMap: sunlight }),
      range: info.lightmapRange,
      fade: m.name === 'stage' ? fade : null,
    });
  });
  scene.add(room.scene);
  if (lines) scene.add(drawing(lines, info.drawing));

  const collider = new Collider(solid.scene);
  const opaque = new Collider(solid.scene, (o) => /-glass/.test(`${o.name} ${o.parent.name}`));
  const doors = new Doors(info.doors, room.scene);
  const character = new Character(body, info.characterHeight, collider, opaque, info.stage);
  character.place(new THREE.Vector3(...info.spawn), new THREE.Vector3(...info.look));
  scene.add(character.object);

  const camera = new THREE.PerspectiveCamera(55, 1, 0.03, 400);
  const input = new EmbeddedInput(shell, canvas, stick);
  const view = { yaw: character.heading + Math.PI, pitch: 0.12, distance: 2.4, now: 2.4, first: false, orbit: null };

  let activePlaceName = null;
  let walked = 0;

  function mark(rawName) {
    activePlaceName = rawName;
    for (const b of placesNav.children) {
      b.setAttribute('aria-pressed', String(b.dataset.place === rawName));
    }
  }

  function goTo(place) {
    if (place.position) character.place(new THREE.Vector3(...place.position), new THREE.Vector3(...place.look));
    if (place.distance) {
      view.orbit = { target: new THREE.Vector3(...place.target), distance: Math.min(place.distance, 9.8) };
      view.yaw = -2.42;
      view.pitch = 0.46;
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

  function goToName(rawName) {
    const found = info.places.find((p) => p.name === rawName);
    if (found) goTo(found);
  }

  function rebuildPlaceButtons() {
    placesNav.replaceChildren();
    for (const place of info.places) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.place = place.name;
      btn.textContent = copy.placeNames[place.name] || place.name;
      btn.setAttribute('aria-pressed', String(place.name === activePlaceName));
      btn.addEventListener('click', () => {
        goTo(place);
        canvas.focus({ preventScroll: true });
      });
      placesNav.append(btn);
    }
  }

  function updateButtonsText() {
    modeBtn.textContent = view.first ? copy.thirdPerson : copy.firstPerson;
    const isFs = document.fullscreenElement === shell;
    fsBtn.textContent = isFs ? copy.exitFullscreen : copy.fullscreen;
  }

  function setFirst(first) {
    view.orbit = null;
    view.first = first;
    updateButtonsText();
  }

  modeBtn.hidden = false;
  modeBtn.addEventListener('click', () => {
    setFirst(!view.first);
    canvas.focus({ preventScroll: true });
  });

  if (shell.requestFullscreen) {
    fsBtn.hidden = false;
    fsBtn.addEventListener('click', () => {
      if (document.fullscreenElement === shell) {
        document.exitFullscreen();
      } else {
        shell.requestFullscreen();
      }
    });
    document.addEventListener('fullscreenchange', () => {
      updateButtonsText();
      resize();
    });
  }

  const pivot = new THREE.Vector3();
  const back = new THREE.Vector3();
  const side = new THREE.Vector3();
  const probeFrom = new THREE.Vector3();

  function aim(dt) {
    const look = input.takeLook();
    const speed = 0.0045;
    view.yaw -= look.x * speed;
    view.pitch = THREE.MathUtils.clamp(view.pitch + look.y * speed, view.first ? -1.3 : -0.5, 1.3);
    if (look.zoom && !view.first) {
      view.distance = THREE.MathUtils.clamp(view.distance * Math.exp(look.zoom * 0.001), 0.9, 4);
    }

    const p = character.object.position;
    if (view.orbit) {
      const { orbit } = view;
      orbit.distance = THREE.MathUtils.clamp(orbit.distance * Math.exp(look.zoom * 0.001), 5, 40);
      view.pitch = Math.max(view.pitch, 0.08);
    }
    back.set(
      Math.sin(view.yaw) * Math.cos(view.pitch),
      Math.sin(view.pitch),
      Math.cos(view.yaw) * Math.cos(view.pitch),
    );
    const eye = character.height * (view.first ? 0.93 : 0.82);
    pivot.set(p.x, p.y + eye, p.z);
    if (view.orbit) {
      camera.position.copy(view.orbit.target).addScaledVector(back, view.orbit.distance);
    } else if (view.first) {
      camera.position.copy(pivot);
      character.show(false);
    } else {
      let free = view.distance;
      side.set(Math.cos(view.yaw), 0, -Math.sin(view.yaw));
      for (const [x, y] of [
        [0, 0],
        [0.12, 0],
        [-0.12, 0],
        [0, 0.1],
        [0, -0.1],
      ]) {
        probeFrom.copy(pivot).addScaledVector(side, x);
        probeFrom.y += y;
        free = Math.min(
          free,
          collider.cast(probeFrom, back, view.distance + 0.15) - 0.15,
          doors.cast(probeFrom, back) - 0.15,
        );
      }
      free = Math.max(0.05, free);
      view.now = free < view.now ? free : THREE.MathUtils.lerp(view.now, free, 1 - Math.exp(-dt * 5));
      camera.position.copy(pivot).addScaledVector(back, view.now);
      character.show(view.now > 0.45);
    }
    camera.lookAt(probeFrom.copy(camera.position).sub(back));
  }

  function resize() {
    const rect = viewport.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.fov = w < h ? 70 : 54;
    camera.updateProjectionMatrix();
  }

  const wish = new THREE.Vector3();
  function step(dt) {
    const move = input.move();
    if (move.x || move.y) {
      view.orbit = null;
      if (walked > 1.2) mark(null);
    }
    wish.set(
      Math.cos(view.yaw) * move.x - Math.sin(view.yaw) * move.y,
      0,
      -Math.sin(view.yaw) * move.x - Math.cos(view.yaw) * move.y,
    );
    character.update(dt, wish, move.run);
    character.updateLight(sunDirection, dt);
    const p = character.object.position;
    doors.update(p, dt);
    scene.environment = reflectionAt(p);
    sun.target.position.set(p.x, p.y + character.height / 2, p.z);
    sun.position.copy(sun.target.position).addScaledVector(sunDirection, 5);
    aim(dt);
    walked += character.speed * dt;
  }

  function render() {
    renderer.render(scene, camera);
  }

  // Reveal WebGL canvas, hide poster
  canvas.hidden = false;
  stick.hidden = false;
  poster.hidden = true;
  statusEl.hidden = true;

  const targetPlace = initialPlace ? info.places.find((p) => p.name === initialPlace) : info.places[0];
  if (targetPlace) goTo(targetPlace);
  rebuildPlaceButtons();
  updateButtonsText();
  resize();
  step(0.016);
  render();

  const ro = new ResizeObserver(() => {
    resize();
    render();
  });
  ro.observe(viewport);

  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let visible = true;
  let running = false;
  let last = performance.now();

  function syncLoop() {
    const shouldRun = visible && !document.hidden;
    if (shouldRun && !running) {
      running = true;
      last = performance.now();
      renderer.setAnimationLoop((now) => {
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        step(dt);
        render();
      });
    } else if (!shouldRun && running) {
      running = false;
      renderer.setAnimationLoop(null);
    }
  }

  const io = new IntersectionObserver(
    (entries) => {
      visible = entries.some((e) => e.isIntersecting);
      syncLoop();
    },
    { threshold: 0.05 },
  );
  io.observe(viewport);
  document.addEventListener('visibilitychange', syncLoop);
  reducedMotion?.addEventListener?.('change', syncLoop);
  syncLoop();
  canvas.focus({ preventScroll: true });

  const controller = {
    character,
    collider,
    doors,
    view,
    input,
    camera,
    renderer,
    scene,
    info,
    step,
    render,
    setFirst,
    goTo,
    goToName,
    setLanguage(_lang, nextDemoCopy) {
      copy = nextDemoCopy;
      rebuildPlaceButtons();
      updateButtonsText();
    },
  };
  window.demoSpace = controller;
  return controller;
}
