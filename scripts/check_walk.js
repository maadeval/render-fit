// Check of the walk: paste in the browser console while the page is open. Every space can use it.
// `crossed` must be 0 everywhere, `fell` must be false, and every door should read "through".
globalThis.walkReport = (() => {
const { character, step, input, view, collider, info } = window.space;
const p = character.object.position;
const V = p.constructor;
const at = () => p.toArray().map((n) => +n.toFixed(2));
let crossed = 0;
/** Walk with these keys, counting the walls passed through at chest height. */
const run = (keys, seconds) => {
  input.down.clear();
  keys.forEach((k) => input.down.add(k));
  const last = p.clone();
  for (let t = 0; t < seconds; t += 0.1) {
    for (let i = 0; i < 6; i++) step(1 / 60);
    const d = p.clone().sub(last), l = d.length(), o = last.clone();
    o.y += 1;
    if (l > 1e-4 && collider.cast(o, d.normalize(), l) !== Infinity) crossed++;
    last.copy(p);
  }
  input.down.clear();
};
const face = (to) => (view.yaw = Math.atan2(to.x - p.x, to.z - p.z) + Math.PI);
view.orbit = null;

// From each place, 6 s in each of 16 directions, half of them running.
const places = [{ name: 'spawn', position: info.spawn, look: info.look }, ...info.places.filter((q) => q.position)].map((q) => {
  const report = { name: q.name, crossed: 0, low: Infinity, high: -Infinity, farthest: 0 };
  const from = new V(...q.position);
  character.place(from.clone(), new V(...q.look));
  run([], 0.5);
  report.idle = at();
  for (let i = 0; i < 16; i++) {
    character.place(from.clone(), new V(...q.look));
    view.yaw = (i / 16) * Math.PI * 2;
    crossed = 0;
    for (let s = 0; s < 6; s++) {
      run(i % 2 ? ['KeyW'] : ['KeyW', 'ShiftLeft'], 1);
      report.low = Math.min(report.low, +p.y.toFixed(3));
      report.high = Math.max(report.high, +p.y.toFixed(3));
    }
    report.crossed += crossed;
    report.farthest = Math.max(report.farthest, +Math.hypot(p.x - from.x, p.z - from.z).toFixed(2));
  }
  report.fell = report.low < -0.3;
  return report;
});

// Through each door, both ways, from half a metre: some rooms are barely deeper.
const doors = info.doors.map(({ hinge, tip }) => {
  const h = new V(...hinge), arm = new V(...tip).sub(h), middle = h.clone().addScaledVector(arm, 0.5);
  const across = new V(arm.z, 0, -arm.x).normalize();
  return [1, -1].map((side) => {
    const from = middle.clone().addScaledVector(across, 0.5 * side), to = middle.clone().addScaledVector(across, -0.5 * side);
    character.place(from, to);
    run([], 0.8);
    face(to);
    crossed = 0;
    run(['KeyW'], 1.6);
    const passed = p.clone().sub(middle).dot(across) * side < -0.2;
    return `${passed ? 'through' : 'blocked'}${crossed ? ` crossed ${crossed}` : ''} ${at()}`;
  });
});
character.place(new V(...info.spawn), new V(...info.look));
view.yaw = character.heading + Math.PI;
return { places, doors };
})();
