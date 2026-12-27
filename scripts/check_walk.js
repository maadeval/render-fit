// Check of the walk: paste in the browser console while the page is open.
// `crossed` must be 0 and `low`/`high` must stay near the floor height.
globalThis.walkReport = (() => {
const { character, step, input, view, collider, info } = window.space;
const p = character.object.position;
const run = (keys, seconds) => {
  input.down.clear();
  keys.forEach((k) => input.down.add(k));
  for (let t = 0; t < seconds; t += 1 / 60) step(1 / 60);
  input.down.clear();
};
const at = () => p.toArray().map((n) => +n.toFixed(2));
const report = { start: at() };
run([], 0.5);
report.idle = at();
// Walk 6 s in each of 16 directions, half of them running: never cross a wall, never leave the floor level.
const from = p.clone();
let crossed = 0, farthest = 0, low = Infinity, high = -Infinity;
for (let i = 0; i < 16; i++) {
  p.copy(from);
  character.velocity.set(0, 0, 0);
  view.yaw = (i / 16) * Math.PI * 2;
  let last = p.clone();
  for (let s = 0; s < 60; s++) {
    run(i % 2 ? ['KeyW'] : ['KeyW', 'ShiftLeft'], 0.1);
    const d = p.clone().sub(last);
    const l = d.length();
    const o = last.clone();
    o.y += 1;
    if (l > 1e-4 && collider.cast(o, d.normalize(), l) !== Infinity) crossed++;
    last = p.clone();
    farthest = Math.max(farthest, Math.hypot(p.x - info.stage.center[0], p.z - info.stage.center[2]));
    low = Math.min(low, p.y);
    high = Math.max(high, p.y);
  }
}
Object.assign(report, { crossed, farthest: +farthest.toFixed(2), low: +low.toFixed(3), high: +high.toFixed(3) });
p.copy(from);
character.velocity.set(0, 0, 0);
view.yaw = Math.PI / 2 + 0.2; // walk to -X, into the wardrobe
run(['KeyW'], 3);
report.wardrobe = at();
report.speedAtWall = +character.speed.toFixed(3);
character.place(new p.constructor(...info.spawn), new p.constructor(...info.look));
view.yaw = character.heading + Math.PI;
return report;
})();
