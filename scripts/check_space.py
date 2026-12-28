"""Check a config against the exported model before the long bake: exit 1 with one line per error.

Errors are what the build would refuse or what would leave a visitor stuck; doubtful cases only warn.
Also holds the geometry that scripts/draft_space.py needs to write a config.
Usage: check_space.py spaces/<name>.json work/<name>
"""
import fnmatch
import json
import math
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
VOXEL = 0.05  # as in blender/build.py
COARSE = 0.1  # metres, to follow the air through the whole model in seconds
CELLS = 60_000_000  # largest grid
STEP = 0.35  # highest step the character climbs, as in web/src/collider.js
BODY = 0.25  # radius of a person
WALK = 0.6  # share of the stage radius the character may use, as in web/src/character.js
NEEDED = {"source": (), "bounds": ("min", "max"), "spawn": ("position", "look"), "stage": ("radius", "z", "color"),
          "character_height": (), "sun": ("azimuth", "elevation", "strength", "color", "angle"),
          "sky": ("zenith", "horizon", "strength"), "bake": ("size", "samples", "probes"), "materials": ()}


# ---------------------------------------------------------------- shared with draft_space.py

def triangle_area(points):
    return np.linalg.norm(np.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0]), axis=1) / 2


def see_through(materials, rules):
    """Rows of the materials that let see what is behind, by the same rules as the build."""
    def glass(name):
        return next((r.get("glass") for pattern, r in rules.items() if fnmatch.fnmatchcase(name, pattern)), False)
    return [i for i, m in enumerate(materials) if m["alpha"] < 0.95 or glass(m["name"])]


def door_parts(names, rules):
    """Objects of each door the rules recognise: path -> {"leaf": objects, "handle": objects}, as the build reads them."""
    doors = {}
    for index, name in enumerate(names):
        parts = name.split("/")
        for rule in rules:
            for i, part in enumerate(parts):
                if fnmatch.fnmatchcase(part, rule["door"] + "@*"):
                    door = doors.setdefault("/".join(parts[:i + 1]), {"leaf": set(), "handle": set()})
                    for role in door:
                        wanted = [rule[role]] if isinstance(rule[role], str) else rule[role]
                        if any(fnmatch.fnmatchcase(p, w + "@*") for p in parts[i + 1:] for w in wanted):
                            door[role].add(index)
    for door in doors.values():
        door["leaf"] -= door["handle"]
    return doors


def rasterize(points, lo, shape, voxel, value=True):
    """Grid with `value` (one, or one per triangle) in every cell a triangle passes through."""
    many = np.ndim(value) > 0
    grid = np.zeros(shape, np.int32 if many else bool)
    if not len(points):
        return grid
    longest = np.linalg.norm(points - np.roll(points, 1, 1), axis=2).max(1)
    pieces = np.maximum(2, (longest / (voxel * 0.5)).astype(int) + 1)
    top = np.array(shape) - 1
    for n in np.unique(pieces):
        i, j = np.meshgrid(np.arange(n + 1), np.arange(n + 1))
        inside = i + j <= n
        u, v = i[inside][:, None] / n, j[inside][:, None] / n
        same = np.flatnonzero(pieces == n)
        for some in np.array_split(same, len(same) * len(u) // 4_000_000 + 1):
            a, b, c = (points[some, k, None] for k in range(3))
            cells = np.floor((a + (b - a) * u + (c - a) * v - lo) / voxel).astype(int)
            keep = ((cells >= 0) & (cells <= top)).all(2)
            grid[tuple(cells[keep].T)] = np.broadcast_to(value[some][:, None], keep.shape)[keep] if many else True
    return grid


def flood(free, start):
    """Cells of `free` connected to the cell `start`."""
    seen = np.zeros(free.shape, bool)
    if not free[start]:
        return seen
    seen[start] = True
    count = 0
    while (now := np.count_nonzero(seen)) != count:
        count = now
        for axis in range(3):
            a, f = np.moveaxis(seen, axis, 0), np.moveaxis(free, axis, 0)
            for i in range(1, len(a)):
                a[i] |= a[i - 1] & f[i]
            for i in range(len(a) - 2, -1, -1):
                a[i] |= a[i + 1] & f[i]
    return seen


def crossings(points, x, y):
    """Heights at which the vertical line through x, y meets the triangles, from low to high."""
    flat = points[:, :, :2]
    near = ((flat.min(1) <= [x, y]) & (flat.max(1) >= [x, y])).all(1)
    a, b, c = points[near].transpose(1, 0, 2)
    size = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (c[:, 0] - a[:, 0]) * (b[:, 1] - a[:, 1])
    level = np.abs(size) > 1e-12
    a, b, c, size = a[level], b[level], c[level], size[level]
    u = ((x - a[:, 0]) * (c[:, 1] - a[:, 1]) - (c[:, 0] - a[:, 0]) * (y - a[:, 1])) / size
    v = ((b[:, 0] - a[:, 0]) * (y - a[:, 1]) - (x - a[:, 0]) * (b[:, 1] - a[:, 1])) / size
    hit = (u >= -1e-9) & (v >= -1e-9) & (u + v <= 1 + 1e-9)
    return np.sort((a[:, 2] + u * (b[:, 2] - a[:, 2]) + v * (c[:, 2] - a[:, 2]))[hit])


def contacts(points, feet, height, radius=BODY):
    """What a standing person touches: flat vectors from the axis of the body to each triangle closer than `radius`."""
    x, y, z = feet
    lo, hi = z + STEP, z + height
    box_lo, box_hi = points.min(1), points.max(1)
    near = ((box_lo <= [x + radius, y + radius, hi]) & (box_hi >= [x - radius, y - radius, lo])).all(1)
    found = []
    for triangle in points[near].tolist():
        for limit, side in ((lo, 1), (hi, -1)):  # keep the part between knees and head
            kept = []
            for p, q in zip(triangle, triangle[1:] + triangle[:1]):
                above_p, above_q = (p[2] - limit) * side >= 0, (q[2] - limit) * side >= 0
                if above_p:
                    kept.append(p)
                if above_p != above_q:
                    t = (limit - p[2]) / (q[2] - p[2])
                    kept.append([a + (b - a) * t for a, b in zip(p, q)])
            triangle = kept
            if not triangle:
                break
        if not triangle:
            continue
        ring = [(p[0] - x, p[1] - y) for p in triangle]
        best, turns = None, []
        for (ax, ay), (bx, by) in zip(ring, ring[1:] + ring[:1]):
            dx, dy = bx - ax, by - ay
            long = dx * dx + dy * dy
            t = min(1, max(0, -(ax * dx + ay * dy) / long)) if long > 1e-16 else 0
            spot = (ax + dx * t, ay + dy * t)
            best = spot if best is None or math.hypot(*spot) < math.hypot(*best) else best
            turns.append(ax * by - ay * bx)
        # Around the axis itself: a shelf or a slab across the body.
        if len(ring) > 2 and max(map(abs, turns)) > 1e-9 and (min(turns) >= 0 or max(turns) <= 0):
            best = (0.0, 0.0)
        if math.hypot(*best) < radius:
            found.append(best)
    return np.array(found).reshape(-1, 2)


def stuck(touched):
    """Whether a body with these contacts is inside something solid, not just brushing against it."""
    if not len(touched):
        return False
    far = np.linalg.norm(touched, axis=1)
    if far.min() < 0.1:
        return True
    ways = touched / far[:, None]
    return bool((ways @ ways.T < -0.7).any())  # held from both sides, as between the two faces of a wall


def seen_from(points, passable, lo, hi, ground, spots):
    """Follow the air from the first spot: (which spots it reaches, share of the surface it touches, open to the outside)."""
    lo, hi = np.array(lo, float) - 1, np.array(hi, float) + 1
    voxel = max(COARSE, (np.prod(hi - lo) / CELLS) ** (1 / 3))
    shape = tuple(np.ceil((hi - lo) / voxel).astype(int))
    solid = rasterize(points[~passable], lo, shape, voxel)
    solid[:, :, :max(0, int((ground - lo[2]) / voxel))] = True
    cells = [tuple(np.clip((np.array(p) - lo) / voxel, 0, np.array(shape) - 1).astype(int)) for p in spots]
    air = flood(~solid, cells[0])
    middle = np.clip((points.mean(1) - lo) / voxel, 1, np.array(shape) - 2).astype(int)
    touched = np.zeros(len(points), bool)
    for step in ((1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1), (0, 0, 0)):
        touched |= air[tuple((middle + step).T)]
    area = triangle_area(points)
    above = points.max((1, 2)) > ground + 0.01
    share = area[touched & above].sum() / max(area[above].sum(), 1e-9)
    # Next to a surface the cell itself may be taken: then its neighbours tell.
    around = [air[cell] if not solid[cell] else air[tuple(slice(max(0, c - 1), c + 2) for c in cell)].any() for cell in cells]
    return around, share, bool(air[:, :, -1].any())


# ---------------------------------------------------------------- the check

def check(config, work):
    """(errors, warnings) as lines of text."""
    errors, warnings = [], []
    for key, inner in NEEDED.items():
        if key not in config:
            errors.append(f"config: '{key}' is missing")
        else:
            errors += [f"config: '{key}.{k}' is missing" for k in inner if k not in config[key]]
    if errors:
        return errors, warnings
    source = ROOT / config["source"]  # an absolute path stays as it is
    if not source.is_file():
        errors.append(f"source: {config['source']} does not exist")
    if not config["bake"]["probes"]:
        errors.append("bake: 'probes' is empty, reflections need at least one point")
    if not (work / "geometry.npz").is_file() or not (work / "scene.json").is_file():
        errors.append(f"model: {work} has no exported geometry, run scripts/skp_export.py first")
        return errors, warnings

    scene = json.loads((work / "scene.json").read_text("utf-8"))
    with np.load(work / "geometry.npz") as data:
        points, front, owner = data["points"].reshape(-1, 3, 3), data["front"], data["object"]
    lo, hi = np.array(config["bounds"]["min"], float), np.array(config["bounds"]["max"], float)
    middle = points.mean(1)
    kept = ((middle >= lo) & (middle <= hi)).all(1) & (triangle_area(points) > 1e-9)
    if not kept.any():
        errors.append("bounds: nothing of the model is inside")
        return errors, warnings
    points, front, owner = points[kept], front[kept], owner[kept]
    rules = config.get("doors", [])
    moving = set()
    doors = door_parts(scene["objects"], rules)
    present = set(np.unique(owner).tolist())
    for path, door in doors.items():
        if door["leaf"] & present and door["handle"] & present:
            moving |= door["leaf"] | door["handle"]
        else:
            warnings.append(f"door '{path}': no leaf or no handle inside the bounds, it stays closed")
    for rule in rules:
        if not door_parts(scene["objects"], [rule]):
            warnings.append(f"door '{rule['door']}': nothing in the model has that name")
    door = np.isin(owner, list(moving))
    passable = door | np.isin(front, see_through(scene["materials"], config["materials"]))

    stage, height = config["stage"], config["character_height"]
    ground = stage["z"] - 0.002
    centre = np.array(stage.get("center", (lo[:2] + hi[:2]) / 2), float)
    spawn = np.array(config["spawn"]["position"], float)

    # Exactly the cell the build starts from.
    origin = lo - 1
    shape = np.ceil((hi + 1 - origin) / VOXEL).astype(int)
    cell = np.clip((spawn + [0, 0, 1] - origin) / VOXEL, 0, shape - 1).astype(int)
    corner = origin + cell * VOXEL
    walls = points[~passable]
    near = ((walls.min(1) <= corner + VOXEL) & (walls.max(1) >= corner)).all(1)
    buried = cell[2] < int((stage["z"] - origin[2]) / VOXEL)
    refused = buried or rasterize(walls[near], corner, (1, 1, 1), VOXEL).any()

    spots = [("spawn", spawn)] + [(f"place '{p['name']}'", np.array(p["position"], float)) for p in config.get("places", []) if "position" in p]
    solid = points[~door]  # glass stops the body, a door opens
    told = set()
    for name, spot in spots:
        if name != "spawn" and any(np.array_equal(spot, s) for n, s in spots if n in told):
            continue  # the same spot as one already reported
        before = len(errors)
        far = np.linalg.norm(spot[:2] - centre)
        at = "[" + ", ".join(f"{c:g}" for c in spot.round(2)) + "]"
        if far > WALK * stage["radius"]:
            errors.append(f"{name}: {at} is {far:.1f} m from the centre of the stage, the character only reaches "
                          f"{WALK * stage['radius']:.1f} (0.6 x radius)")
        floors = crossings(points, *spot[:2])
        if far <= stage["radius"]:
            floors = np.append(floors, ground)
        below = floors[floors <= spot[2] + STEP]
        if not len(below):
            errors.append(f"{name}: {at} has no floor under it")
        elif spot[2] - below.max() > STEP:
            errors.append(f"{name}: {at} is in the air, {spot[2] - below.max():.2f} m above the floor")
        elif abs(spot[2] - below.max()) > 0.1:
            warnings.append(f"{name}: {at} is {abs(spot[2] - below.max()):.2f} m {'above' if spot[2] > below.max() else 'below'} its floor")
        touched = contacts(solid, spot, height)
        if stuck(touched) or name == "spawn" and refused:
            errors.append(f"{name}: {at} is inside something solid")
        elif len(touched):
            warnings.append(f"{name}: {at} is only {np.linalg.norm(touched, axis=1).min():.2f} m from a surface")
        if len(errors) > before:
            told.add(name)
    if errors:
        return errors, warnings

    chest = [s + [0, 0, 1.0] for _, s in spots] + [np.array(p, float) for p in config["bake"]["probes"]]
    reached, share, outside = seen_from(points, passable, lo, hi, stage["z"], chest)
    if share < 0.1 and not outside:
        errors.append(f"spawn: closed in, only {share:.0%} of the model can be seen from its air; is it inside a solid, or behind a door missing in 'doors'?")
    elif share < 0.5:
        warnings.append(f"spawn: only {share:.0%} of the model touches the air around it, the rest will not be shown")
    for (name, _), ok in zip(spots[1:], reached[1:]):
        if not ok:
            # The build only keeps what the air of the spawn touches: there would be nothing to see from here.
            errors.append(f"{name}: inside something solid or closed off from the spawn; is a door missing in 'doors'?")
    for i, ok in enumerate(reached[len(spots):]):
        if not ok:
            warnings.append(f"probe {i}: inside something solid or closed off from the spawn")
    return errors, warnings


def main(path, work):
    try:
        config = json.loads(Path(path).read_text("utf-8"))
        if not isinstance(config, dict):
            raise ValueError("it must be an object")
    except (OSError, ValueError) as problem:
        sys.exit(f"[check] config: cannot read {path}: {problem}")
    try:
        errors, warnings = check(config, Path(work))
    except (KeyError, TypeError, ValueError) as problem:
        sys.exit(f"[check] config: a value of {path} has the wrong shape ({type(problem).__name__}: {problem})")
    for line in warnings:
        print(f"[check] warning: {line}")
    for line in errors:
        print(f"[check] {line}", file=sys.stderr)
    if errors:
        sys.exit(1)
    print(f"[check] {path}: the spawn and {len(config.get('places', []))} places are in free air, on a floor and within the stage")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("usage: check_space.py spaces/<name>.json work/<name>")
    main(*sys.argv[1:])
