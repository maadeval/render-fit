"""Write a first config for a model, complete enough to build: bounds, stage, places, doors, materials, light.

What the geometry leaves open is printed as a doubt, for a person to look at.
Usage: draft_space.py input/<file>.skp [name] [--force] [--out <dir>]
"""
import argparse
import json
import re
import sys
import unicodedata
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import skp_export
from check_space import BODY, CELLS, ROOT, STEP, WALK, check, crossings, door_parts, rasterize, see_through, seen_from, triangle_area

VOXEL = 0.1  # metres
HEIGHT = 1.7  # of the character
ROOM = 3.0  # square metres of the smallest room worth a place
PASSAGE = 0.5  # metres: gaps up to twice this wide separate two rooms
FREE = 0.4  # metres around a standing person, where there is space
APART = 0.5  # metres: what is closer than twice this belongs together
SMALL = 0.02  # share of the largest group of objects under which another one is left out
PLACES = 12
SIDES = {0: (1, 0), 90: (0, 1), 180: (-1, 0), 270: (0, -1)}  # degrees -> direction, as the sun's azimuth
GENERIC = re.compile(r"(loose|(grupo|group|groupe|gruppe|component[eo]?|komponente|composant|agrupar|objeto|object)\W*\d*)$", re.I)
# A room is called after what stands in it.
ROOMS = {
    "Baño": r"inodoro|toilet|\bwc\b|bidet|ducha|shower|ba[ñn]era|bathtub|lavatorio|vaso sanit",
    "Dormitorio": r"\bcamas?\b|\bbed(room)?\b|mattress|colch[oó]n|almohada|pillow|dormitorio|mesa de luz|nightstand",
    "Cocina": r"cocina|kitchen|heladera|fridge|refriger|\bhorno|\boven|cooktop|anafe|stove|microond",
    "Living": r"sof[aá]|sill[oó]n|couch|\btv\b|living|armchair",
    "Comedor": r"comedor|dining",
    "Estudio": r"escritorio|\bdesk\b|office|oficina|monitor|notebook",
}


# ---------------------------------------------------------------- grids

def distance(blocked, reach):
    """Cells from each cell of a flat grid to the nearest blocked one, up to `reach`."""
    best = np.where(blocked, 0.0, (reach + 1.0) ** 2)
    for axis in (0, 1):
        source = np.moveaxis(best, axis, 0)
        nearest = source.copy()
        for step in range(1, min(reach + 1, len(source))):
            nearest[step:] = np.minimum(nearest[step:], source[:-step] + step * step)
            nearest[:-step] = np.minimum(nearest[:-step], source[step:] + step * step)
        best = np.moveaxis(nearest, 0, axis)
    return np.sqrt(best)


def label(mask):
    """Number each connected region of a flat grid from 1, in no given order; 0 outside `mask`."""
    names = np.where(mask, np.arange(1, mask.size + 1).reshape(mask.shape), 0)
    while True:
        before = names.copy()
        for axis in (0, 1):
            a = np.moveaxis(names, axis, 0)
            for order in (range(1, len(a)), range(len(a) - 2, -1, -1)):
                for i in order:
                    other = a[i - 1] if order.step > 0 else a[i + 1]
                    a[i] = np.where((a[i] > 0) & (other > 0), np.maximum(a[i], other), a[i])
        if (before == names).all():
            return np.unique(np.append(0, names), return_inverse=True)[1][1:].reshape(mask.shape)


# ---------------------------------------------------------------- what the model is made of

def groups(points, area):
    """What stands up, joined by nearness: a list of (triangles, lowest and highest corner), the largest first."""
    normal = np.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0])
    # Plans and terrains lie flat; everything built has some upright face.
    upright = np.flatnonzero((abs(normal[:, 2]) < 1.8 * area) & (np.ptp(points[:, :, 2], axis=1) > 0.05))
    if not len(upright):
        return []
    flat = points[upright] * [1, 1, 0]
    around = np.array([2 * APART, 2 * APART, 0])
    lo, hi = flat.min((0, 1)) - around, flat.max((0, 1)) + around
    cell = max(APART / 2, (np.prod(hi[:2] - lo[:2]) / 4_000_000) ** 0.5)
    shape = (*np.ceil((hi - lo)[:2] / cell).astype(int), 1)
    near = distance(rasterize(flat, lo, shape, cell)[:, :, 0], round(APART / cell)) <= APART / cell
    names = label(near)
    middle = ((flat.mean(1) - lo)[:, :2] / cell).astype(int)
    owner = names[tuple(middle.T)]
    weight = np.bincount(owner, area[upright])
    found = []
    for n in np.argsort(-weight, kind="stable"):
        if n and weight[n]:
            mine = upright[owner == n]
            found.append((mine, points[mine].min((0, 1)), points[mine].max((0, 1))))
    return found


class Space:
    """The air and the floors of the model inside the bounds, on a grid."""

    def __init__(self, points, passable, lo, hi, boxes):
        self.points = points
        self.boxes = np.array(boxes)  # (group, lowest and highest corner, axis)
        self.lo, hi = lo - [1.5, 1.5, 1], hi + [1.5, 1.5, 2.5]
        self.cell = max(VOXEL, (np.prod(hi - self.lo) / CELLS) ** (1 / 3))
        shape = tuple(np.ceil((hi - self.lo) / self.cell).astype(int))
        self.solid = rasterize(points, self.lo, shape, self.cell)
        self.clear(passable)
        tall = round(HEIGHT / self.cell)
        # Cells with a surface and room to stand on it.
        count = np.cumsum(np.pad(self.solid, ((0, 0), (0, 0), (1, tall + 1))), axis=2, dtype=np.int32)
        size = shape[2]
        self.stand = self.solid & (count[:, :, tall + 1:tall + 1 + size] - count[:, :, 1:size + 1] == 0)
        self.levels()

    def clear(self, passable):
        """Take out of the way what one sees or walks through."""
        self.open = rasterize(self.points[~passable], self.lo, self.solid.shape, self.cell)

    def height(self, k):
        return self.lo[2] + (k + 0.5) * self.cell

    def slot(self, z):
        return int(np.clip((z - self.lo[2]) / self.cell, 0, self.solid.shape[2] - 1))

    def exact(self, z):
        """The height most floors near `z` have."""
        normal = np.cross(self.points[:, 1] - self.points[:, 0], self.points[:, 2] - self.points[:, 0])
        size = np.linalg.norm(normal, axis=1)
        middle = self.points[:, :, 2].mean(1)
        near = (abs(middle - z) < 1.5 * self.cell) & (abs(normal[:, 2]) > 0.99 * size)
        if not near.any():
            return float(z)
        steps, slot = np.unique(middle[near].round(3), return_inverse=True)
        heavy = np.bincount(slot, size[near])
        return float(steps[heavy > 0.3 * heavy.max()].max())  # the top of a slab, not its underside

    def levels(self):
        """Main floor, the ground around it, and the floors above."""
        many = self.stand.sum((0, 1)) * self.cell**2
        many = many + np.append(many[1:], 0)  # a floor on the edge of two cells
        bottoms = self.boxes[:, 0, 2]
        footprint = np.prod(self.boxes[:, 1, :2] - self.boxes[:, 0, :2], axis=1).sum()
        base = float(np.median(bottoms))
        # Furniture standing on nothing: several pieces that start at the same height, or no surface wide enough.
        loose = len(bottoms) > 2 and (abs(bottoms - base) < 0.02).mean() > 0.5
        self.floored = not loose and many.max() >= max(5.0, 0.2 * footprint)
        self.upper = []
        if not self.floored:
            self.floor = self.ground = round(base, 3) + 0.0  # never -0
            return
        self.floor = self.exact(self.height(int(np.flatnonzero(many >= 0.4 * many.max())[0]) + 0.5))
        self.ground = self.floor
        top = np.where(self.solid.any(2), self.solid.shape[2] - 1 - np.argmax(np.flip(self.solid, 2), axis=2), -1)
        seen = np.bincount(top[top >= 0], minlength=self.solid.shape[2]) * self.cell**2
        below = np.arange(max(0, self.slot(self.floor - 1)), max(0, self.slot(self.floor - 0.15)))
        if len(below) and seen[below].max() > 0.1 * seen.sum():
            self.ground = self.exact(self.height(int(below[np.argmax(seen[below])])))
        for k in np.argsort(-many, kind="stable"):
            z = self.height(int(k) + 0.5)
            if many[k] >= ROOM and z > self.floor + 2 and all(abs(z - u) > 2 for u in self.upper):
                self.upper.append(self.exact(z))  # or a roof: rooms() tells them apart
        self.upper.sort()

    def story(self, floor, ground=None):
        """Flat grids of one story: height of the floor (nan without one), room for a body, walls."""
        x, y, _ = self.solid.shape
        first, last = self.slot(floor - 0.6 if ground is not None else floor - 0.15), self.slot(floor + STEP)
        some = np.flip(self.stand[:, :, first:last + 1], 2)
        k = last - np.argmax(some, axis=2)
        level = np.where(some.any(2), self.height(k), np.nan if ground is None else ground)
        start = np.where(np.isnan(level), floor, level)

        def solid_between(a, b):
            count = np.concatenate([np.zeros((x, y, 1), int), np.cumsum(self.solid, axis=2)], axis=2)
            i, j = (np.clip(np.round((start + h - self.lo[2]) / self.cell).astype(int), 0, self.solid.shape[2]) for h in (a, b))
            return np.take_along_axis(count, j[..., None], 2)[..., 0] - np.take_along_axis(count, i[..., None], 2)[..., 0]

        body = ~np.isnan(level) & (solid_between(STEP, HEIGHT) == 0)
        # A wall reaches from knees to lintel, with a window in it or not.
        wall = (solid_between(0.3, 0.8) > 0) & (solid_between(1.9, 2.5) > 0) | (solid_between(0.3, 2.0) * self.cell > 1.2)
        return level, body, wall | np.isnan(level)

    def spot(self, i, j):
        return self.lo[:2] + (np.array([i, j]) + 0.5) * self.cell

    def on_floor(self, x, y, near):
        """[x, y, z] on the surface a person there stands on."""
        z = crossings(self.points, x, y)
        z = z[abs(z - near) < 1.5 * self.cell]
        return [round(float(x), 2), round(float(y), 2), round(float(z.max() if len(z) else near), 3) + 0.0]

    def rooms(self, floor, ground=None):
        """Closed regions of one story, the largest first, and the open air around: flat masks, with where a body fits."""
        level, body, wall = self.story(floor, ground)
        reach = round(PASSAGE / self.cell)
        names = label(distance(wall, reach) > reach)
        outside = set(np.concatenate([names[0], names[-1], names[:, 0], names[:, -1]]).tolist()) if ground is not None else set()
        rooms, air = [], np.zeros(wall.shape, bool)
        for n in range(1, names.max() + 1):
            region = distance(names != n, 0) > 0
            region = (distance(region, reach) <= reach) & ~wall
            if n in outside:
                air |= region
            elif region.sum() * self.cell**2 >= ROOM and (region & body).any():
                edge = (distance(region, 2) <= 2) & ~region
                # The top of a roof has no walls around it.
                if ground is not None or (wall & edge & ~np.isnan(self.story(floor, floor)[0]) & self.walled(floor)).sum() > 0.3 * edge.sum():
                    rooms.append(region)
        return sorted(rooms, key=lambda m: -m.sum()), air, body, level

    def walled(self, floor):
        """Columns with something standing between knees and head."""
        return self.solid[:, :, self.slot(floor + 0.5):self.slot(floor + HEIGHT) + 1].any(2)

    def standing(self, region, body, level):
        """A free spot of a region and the way with the widest view of it, as (position, look), or None."""
        room = distance(~(body & region), round(1 / self.cell)) * self.cell
        if room.max() < BODY + self.cell / 2:
            return None
        spots = np.argwhere(room >= min(FREE, room.max()))
        spots = spots[::max(1, len(spots) // 400)]
        angles = np.arange(32) * np.pi / 16
        ways = np.array([np.cos(angles), np.sin(angles)]).T
        steps = np.arange(1, int(6 / self.cell))
        cells = np.round(spots[:, None, None] + ways[None, :, None] * steps[None, None, :, None]).astype(int)
        cells = np.clip(cells, 0, np.array(region.shape) - 1)
        seen = np.logical_and.accumulate(region[cells[..., 0], cells[..., 1]], axis=2).sum(2) * self.cell
        ahead = np.mean([np.roll(seen, k, 1) for k in range(-3, 4)], axis=0)
        behind = np.roll(seen, 16, 1)  # for the camera, which follows the character
        spot, way = np.unravel_index(np.argmax(ahead + np.minimum(behind, 1.2)), ahead.shape)
        i, j = spots[spot]
        position = self.on_floor(*self.spot(i, j), level[i, j])
        return position, [*(self.spot(i, j) + ways[way] * max(1.0, ahead[spot, way])), position[2] + 1]

    def depth(self, lo, hi, side):
        """How far one sees into a box from a side, on average, in metres: a facade with openings, or the front of a shelf."""
        i, j = self.slots(lo), self.slots(hi)
        block = self.open[i[0]:j[0] + 1, i[1]:j[1] + 1, self.slot(self.floor + 0.3):self.slot(self.floor + 2) + 1]
        axis = 0 if side % 180 == 0 else 1
        block = np.moveaxis(block, axis, 0)
        block = block[::-1] if side < 180 else block  # looking against the direction of the side
        first = np.where(block.any(0), np.argmax(block, axis=0), len(block))
        rows = first[:, block.any((0, 1))]
        return float(np.minimum(rows * self.cell, 6).mean()) if rows.size else 0.0

    def slots(self, point):
        return np.clip((np.asarray(point) - self.lo) / self.cell, 0, np.array(self.solid.shape) - 1).astype(int)


# ---------------------------------------------------------------- doors

GRIP = re.compile(r"handle|pomo|manija|manilla|picaporte|tirador|knob|puxador|ma[cç]aneta", re.I)
DOOR = re.compile(r"puerta|\bdoor|porta\b|\bporte\b", re.I)


def panel(points):
    """(middle, across, bottom) of the leaf of a door: upright, thin, as wide and tall as a person needs; or None."""
    corners = points.reshape(-1, 3)
    lo, hi = corners.min(0), corners.max(0)
    if not (1.7 < hi[2] - lo[2] < 2.7 and 0.5 < np.hypot(*(hi - lo)[:2]) < 1.5):
        return None
    angles = np.radians(np.arange(0, 180, 1.5))
    ways = np.array([np.cos(angles), np.sin(angles)])
    along = corners[:, :2] @ ways
    size = np.ptp(along, axis=0)
    thin = int(np.argmin(size))
    if size[thin] > 0.12 or not 0.55 < size[(thin + 60) % 120] < 1.3:
        return None
    return (lo + hi) / 2, ways[:, thin], lo[2]


def plain(part):
    return part.rsplit("@", 1)[0]


def escape(name):
    return re.sub(r"([*?[])", r"[\1]", name)


def find_doors(names, points, owner, space):
    """Rules for the doors with a leaf and a handle, and how many more look like doors but lack one."""
    order = np.argsort(owner, kind="stable")
    first = np.searchsorted(owner[order], np.arange(len(names) + 1))
    box = np.full((len(names), 2, 3), np.nan)
    for n in np.flatnonzero(np.diff(first)):
        mine = points[order[first[n]:first[n + 1]]]
        box[n] = mine.min((0, 1)), mine.max((0, 1))

    def shape(objects):
        return points[np.concatenate([order[first[n]:first[n + 1]] for n in objects])]

    nodes = {}  # path -> objects under it
    for n, name in enumerate(names):
        if np.isnan(box[n, 0, 0]):
            continue
        parts = name.split("/")
        for i in range(len(parts)):
            nodes.setdefault("/".join(parts[:i + 1]), []).append(n)
    bounds = {path: (box[some, 0].min(0), box[some, 1].max(0)) for path, some in nodes.items()}
    rules, lonely, taken = [], set(), ()
    # From the outside in, so that the frame counts as part of its door.
    for path in sorted(nodes, key=lambda p: p.count("/")):
        if path.startswith(taken):
            continue
        lo, hi = bounds[path]
        if not (1.7 < hi[2] - lo[2] < 2.8 and 0.5 < np.hypot(*(hi - lo)[:2]) < 1.9):
            continue
        inner = {p: n for p, n in nodes.items() if p.startswith(path + "/")} if len(nodes[path]) > 1 else {}
        grips = [p for p in inner if (bounds[p][1] - bounds[p][0]).max() < 0.4
                 and 0.6 < (bounds[p][0] + bounds[p][1])[2] / 2 - lo[2] < 1.3]
        grips = [p for p in grips if GRIP.search(p[len(path):])] or grips
        held = {n for p in grips for n in inner[p]}
        leaf, best = None, np.inf
        for p in sorted(inner, key=lambda p: p.count("/")) if grips else ():
            rest = [n for n in inner[p] if n not in held]
            if rest and p not in grips and (found := panel(shape(rest))):
                # The handles sit on both faces of the leaf, off the centre of a casing.
                off = abs(np.mean([sum(bounds[g]) / 2 - found[0] for g in grips], axis=0)[:2] @ found[1])
                if off < best - 0.005:
                    leaf, best = (p, found), off
        if leaf is None or not grips:
            if DOOR.search(plain(path.split("/")[-1])) or panel(shape(nodes[path])) and not re.search("ventana|window|janela", path, re.I):
                lonely.add(path)
            continue
        middle, across, bottom = leaf[1]
        # A wardrobe has a back: people walk through a door.
        sides = [space.slots([*(middle[:2] + across * d), bottom + 1]) for d in (-0.45, 0.45)]
        if any(space.solid[tuple(s)] for s in sides):
            continue
        grip = min(grips, key=lambda p: (p.count("/"), p))
        rule = {role: escape(plain(p.split("/")[-1])) for role, p in (("door", path), ("leaf", leaf[0]), ("handle", grip))}
        # The panel may be one face of the leaf: the parts lying in it say how wide and thick the whole is.
        ways = np.array([across, [-across[1], across[0]]]).T
        flat = shape([n for n in inner[leaf[0]] if n not in held]).reshape(-1, 3)[:, :2] @ ways
        reach = np.array([0.03, 0.02])  # not the casings, 5 cm off
        more = set()
        for p in inner:
            other = shape(inner[p]).reshape(-1, 3)[:, :2] @ ways
            if (not p.startswith(leaf[0] + "/") and not leaf[0].startswith(p + "/") and p != leaf[0] and not held & set(inner[p])
                    and (other.min(0) >= flat.min(0) - reach).all() and (other.max(0) <= flat.max(0) + reach).all()
                    and np.ptp(other, axis=0)[1] > 0.9 * np.ptp(flat, axis=0)[1]):
                more.add(escape(plain(p.split("/")[-1])))
        more -= set(rule.values())
        if more:
            rule["leaf"] = [rule["leaf"], *sorted(more)]
        taken += (path + "/",)
        if rule not in rules:
            rules.append(rule)
    good = []
    for rule in rules:
        parts = [d for d in door_parts(names, [rule]).values() if any(first[n + 1] > first[n] for n in d["leaf"])]
        fits = [panel(shape(sorted(d["leaf"]))) is not None for d in parts]
        if fits and np.mean(fits) > 0.5:
            good.append(rule)
    known = door_parts(names, good)
    alone = [p for p in lonely if not any(p == k or p.startswith(k + "/") or k.startswith(p + "/") for k in known)]
    alone = [p for p in alone if not any(p != q and p.startswith(q + "/") for q in alone)]
    return good, [d for d in known if known[d]["leaf"] and known[d]["handle"]], alone


# ---------------------------------------------------------------- materials

LOOKS = [
    (r"(glass|vidrio|cristal|vidro)(?!.*(tile|block|mosaic|brick))", {"glass": True}),
    (r"mirror|espejo|espelho", {"roughness": 0.05, "metallic": 1.0, "bump": 0.0}),
    (r"chrome|cromad", {"roughness": 0.2, "metallic": 1.0, "bump": 0.0}),
    (r"^(?!.*(paint|pint|roof)).*(metal|alumin|steel|acero|inox|brass|bronce|silver|\bgold\b|hierro|tornillo)",
     {"roughness": 0.35, "metallic": 1.0, "bump": 0.1}),
    (r"polished|pulido", {"roughness": 0.35}),
    (r"marble|m[aá]rmol|granit|quartz|porcel|ceramic|cer[aá]mic|azulejo", {"roughness": 0.3, "bump": 0.2}),
    (r"brick|ladrillo|concrete|hormig|stucco|revoque|stone|piedra", {"roughness": 0.9, "bump": 0.6}),
    (r"wool|fabric|tecido|\btela\b|linen|cotton|carpet|alfombra|\brug\b|velvet|curtain|cortina", {"roughness": 0.95}),
    (r"wood|madera|\boak|roble|\bfir\b|douglas|\bpine\b|\bpino\b|walnut|nogal|\bmdf\b|veneer|maple|birch|teak|parquet",
     {"roughness": 0.45, "bump": 0.4}),
]


def looks(materials, area):
    """One rule per material whose name says what it is made of."""
    rules = {}
    for row, material in enumerate(materials):
        name = material["name"]
        if name == "default":
            continue
        rule = next((r for pattern, r in LOOKS if re.search(pattern, name, re.I)), None)
        if rule is None and not material["texture"] and min(material["color"]) > 0.95:
            rule = {"color": [0.92, 0.915, 0.9], "roughness": 0.85}  # nothing is pure white, and it would burn out
        if rule and (area[row] > 0.5 or "glass" in rule):
            rules[escape(name)] = rule
    return rules | {"default": {"color": [0.86, 0.85, 0.83], "roughness": 0.85}}


# ---------------------------------------------------------------- the config

def called(names):
    """What a room with these objects in it is, or None."""
    return next((room for room, words in ROOMS.items() if any(re.search(words, n, re.I) for n in names)), None)


def draft(points, area, front, owner, lines, scene):
    """(config without title and source, doubts)."""
    names, materials, doubts = scene["objects"], scene["materials"], []
    found = groups(points, area)
    if not found:
        sys.exit("[draft] nothing in the model stands up: there is no space to walk")
    weight = [area[mine].sum() for mine, _, _ in found]
    kept = [g for g, w in zip(found, weight) if w >= SMALL * weight[0]]
    lo, hi = (np.array(f([g[side] for g in kept], axis=0)) for f, side in ((np.min, 1), (np.max, 2)))
    lo, hi = lo - 0.05, hi + 0.05
    size = np.hypot(*(hi - lo)[:2])
    tall = hi[2] - lo[2]
    if not 1 < size < 300 or tall > 30:
        doubts.append(f"scale: the model measures {size:.1f} m across and {tall:.1f} m high, is it drawn in the right units?")
    centre = points.mean(1)
    glass = [i for i, m in enumerate(materials) if m["alpha"] < 0.95 or re.search(LOOKS[0][0], m["name"], re.I)]
    inside = ((centre >= lo) & (centre <= hi)).all(1) & (area > 1e-9)
    space = Space(points[inside], np.isin(front[inside], glass), lo, hi, [g[1:] for g in kept])
    if not space.floored:
        doubts.append(f"floor: the model has none, things stand on the ground at z = {space.floor:g}")
    # Foundations and what lies under the ground are never seen.
    lo[2] = max(lo[2], space.ground - 0.3)
    outside = ~((centre >= lo) & (centre <= hi)).all(1) & (area > 1e-9)
    left = [g for g in found[len(kept):] if outside[g[0]].any()]
    if left:
        spots = ", ".join(str(((low + high)[:2] / 2).round(1).tolist()) for _, low, high in left[:4])
        doubts.append(f"bounds: {len(left)} small things far from the rest are left out, near {spots}")

    doors, open_, alone = find_doors(names, points[inside], owner[inside], space)
    moving = {n for d in door_parts(names, doors).values() for n in d["leaf"] | d["handle"]}
    space.clear(np.isin(front[inside], glass) | np.isin(owner[inside], list(moving)))
    if alone:
        some = ", ".join(sorted({plain(p.split("/")[-1]) for p in alone})[:6])
        doubts.append(f"doors: {len(open_)} open; {len(alone)} upright panels without a handle stay closed ({some})")

    places, probes, lamps, unnamed = [], [], [], 0
    box = np.array([np.bincount(owner[inside], centre[inside][:, k] * area[inside], minlength=len(names)) for k in range(3)])
    middle = (box / np.maximum(np.bincount(owner[inside], area[inside], minlength=len(names)), 1e-9)).T
    present = np.isin(np.arange(len(names)), owner[inside])

    def add(name, position, look):
        nonlocal unnamed
        if name is None:
            unnamed += 1
            name = f"Ambiente {unnamed}"
        same = sum(p["name"] == name or p["name"].startswith(name + " ") for p in places)
        places.append({"name": f"{name} {same + 1}" if same else name, "position": position, "look": [round(float(c), 2) for c in look]})

    taken, air, body = np.zeros(space.solid.shape[:2], bool), None, None
    for floor, ground in [(space.floor, space.ground), *((u, None) for u in space.upper)]:
        rooms, around, free, level = space.rooms(floor, ground)
        if ground is not None:
            air, body = around, free
        for region in rooms:
            target = space.spot(*np.argwhere(region).mean(0))
            view = space.standing(region, free, level)
            if view is None:
                continue
            cells = space.slots(middle)
            here = present & region[cells[:, 0], cells[:, 1]] & (middle[:, 2] > floor - 0.2) & (middle[:, 2] < floor + 2.5)
            add(called([names[n] for n in np.flatnonzero(here)]), *view)
            if ground is not None:
                taken |= region
            above = space.solid[:, :, space.slot(floor + 1.9):]
            if above.any(2)[region].mean() > 0.9:
                first = space.height(space.slot(floor + 1.9) + int(np.median(np.argmax(above, axis=2)[region])))
                lamps.append({"position": [*(round(float(c), 2) for c in target), round(min(first - 0.3, floor + 2.3), 2)],
                              "power": 14, "color": [1.0, 0.9, 0.78]})
    if lamps:
        doubts.append(f"lamps: {len(lamps)} rooms have a ceiling and got a lamp in the middle, move them to where they are")

    # What is seen from outside: the largest building, and every group without rooms.
    side_of, unsure = 90, []
    for n, (mine, low, high) in enumerate(kept):
        i, j = space.slots(low), space.slots(high)
        rooms = taken[i[0]:j[0] + 1, i[1]:j[1] + 1].any()
        if n and rooms:
            continue
        depth = {side: space.depth(low, high, side) for side in SIDES}
        side = max(depth, key=depth.get)
        side_of = side if not n else side_of
        way, across = np.array(SIDES[side]), side % 180 == 0
        wide = (high - low)[1 if across else 0]
        away = float(np.clip(0.7 * max(wide, high[2] - low[2]), 2, 7))
        spot = (low + high)[:2] / 2 + way * ((high - low)[0 if across else 1] / 2 + away)
        clear = distance(~(body & air), round(FREE / space.cell)) * space.cell >= FREE - 1e-6
        where = np.argwhere(clear)
        if not len(where):
            continue
        near = where[np.argmin(np.hypot(*((where + 0.5) * space.cell + space.lo[:2] - spot).T))]
        name = "Frente"
        if not rooms:
            tops = np.array([plain(names[k].split("/")[0]) for k in owner[mine]])
            some, slot = np.unique(tops, return_inverse=True)
            name = str(some[np.argmax(np.bincount(slot, area[mine]))])
            name = called([names[k] for k in np.unique(owner[mine])]) if GENERIC.match(name) else name.capitalize()
        order = sorted(depth.values())
        if order[-1] - order[-2] < 0.3:
            unsure.append(name or f"Ambiente {unnamed + 1}")
        add(name, space.on_floor(*space.spot(*near), space.ground), [*(low + high)[:2] / 2, space.ground + min(1.2, (high[2] - low[2]) / 2)])
    if unsure:
        doubts.append(f"front: it is not clear from which side to look at {', '.join(unsure)}")
    if len(places) > PLACES:
        doubts.append(f"places: {len(places) - PLACES} smaller ones left out ({', '.join(p['name'] for p in places[PLACES:])})")
        places = places[:PLACES]
    if not places:
        sys.exit("[draft] no room to stand anywhere: the model has no free floor")
    if unnamed:
        doubts.append(f"names: {min(unnamed, len(places))} places are just numbered, and the rest are guesses from the names of objects")

    for place in places:
        x, y, z = place["position"]
        spot = [x, y, round(z + 1.4, 2)]
        if all(np.linalg.norm(np.subtract(spot, p)) > 1.2 for p in probes):
            probes.append(spot)
    plans = np.concatenate([points[outside][:, :, :2].reshape(-1, 2), lines.reshape(-1, 3)[:, :2]])
    middle = ((lo + hi) / 2)[:2]
    far = max(np.linalg.norm(np.array(p["position"][:2]) - middle) for p in places)
    beyond = np.linalg.norm(plans - middle, axis=1)
    beyond = beyond[beyond > size / 2 + 1]
    radius = max(30.0, 1.05 * far / WALK, 2 * size)
    drawings = bool(len(beyond))
    if drawings:
        radius = max(radius, min(150.0, beyond.max() + 5))
        doubts.append(f"drawings: flat plans reach {beyond.max():.0f} m from the centre; they are shown, set 'drawings' to false to hide them")
    azimuth = (side_of + 35) % 360
    doubts.append(f"sun: it comes from {azimuth} degrees, over the most open side; the model does not say where north is")
    config = {
        "bounds": {"min": lo.round(2).tolist(), "max": hi.round(2).tolist()},
        **({"drawings": True} if drawings else {}),
        "spawn": {k: places[0][k] for k in ("position", "look")},
        "stage": {"radius": round(radius), "baked_radius": round(size / 2 + 6), "center": middle.round(2).tolist(),
                  "z": round(space.ground, 3) + 0.0, "color": [0.70, 0.67, 0.62]},
        "character_height": HEIGHT,
        "places": [{"name": "Vista general", "target": [*middle.round(2).tolist(), round(space.ground, 2) + 0.0], "distance": round(0.75 * size + 4)}, *places],
        **({"doors": doors} if doors else {}),
        **({"lamps": lamps} if lamps else {}),
        "sun": {"azimuth": azimuth, "elevation": 40, "strength": 7.0, "color": [1.0, 0.85, 0.68], "angle": 1.5},
        "sky": {"zenith": [0.62, 0.78, 1.0], "horizon": [1.0, 0.95, 0.88], "strength": 0.9},
        "bake": {"size": 4096, "samples": 400, "probes": probes[:PLACES]},
        "references": [{"name": f"view-{n}", "eye": [*p["position"][:2], round(p["position"][2] + 1.6, 2)], "target": p["look"]}
                       for n, p in enumerate(places[:9], 1)],
        "materials": looks(materials, np.bincount(front[inside] + 1, area[inside], minlength=len(materials) + 1)[1:]),
    }
    return config, doubts


def choose_spawn(config, points, passable):
    """Start in the first place whose air touches the most of the model, and drop the places nobody can use."""
    best, start = -1.0, None
    for place in [p for p in config["places"] if "position" in p][:4]:
        _, share, _ = seen_from(points, passable, config["bounds"]["min"], config["bounds"]["max"], config["stage"]["z"],
                                [np.array(place["position"]) + [0, 0, 1]])
        if share > best + 0.05:
            best, start = share, place
    config["spawn"] = {k: start[k] for k in ("position", "look")}
    config["places"][0].update(config["spawn"])


def text(config):
    """JSON with one line per place, probe or rule, as a person would lay it out."""
    def one(value):
        return json.dumps(value, ensure_ascii=False)
    blocks = []
    for key, value in config.items():
        if key in ("places", "doors", "lamps", "references"):
            body = "[\n" + ",\n".join(f"    {one(v)}" for v in value) + "\n  ]"
        elif key == "materials":
            body = "{\n" + ",\n".join(f"    {one(k)}: {one(v)}" for k, v in value.items()) + "\n  }"
        else:
            body = one(value)
        blocks.append(f"  {one(key)}: {body}")
    return "{\n" + ",\n".join(blocks) + "\n}\n"


def config_path(name, out=None):
    """Where the config is written: repo spaces/ by default, <out>/ with --out."""
    folder = Path(out).resolve() if out else ROOT / "spaces"
    return folder / f"{name}.json"


def work_path(name, out=None):
    """Where the draft exports geometry: repo work/<name> by default, <out>/.work/<name> with --out."""
    if out:
        return Path(out).resolve() / ".work" / name
    return ROOT / "work" / name


def main():
    parser = argparse.ArgumentParser(prog="npm run draft --", description="Write <name>.json for a SketchUp file.")
    parser.add_argument("source", help="input/<file>.skp")
    parser.add_argument("name", nargs="?", help="name of the space, by default that of the file")
    parser.add_argument("--force", action="store_true", help="overwrite the config if there is one")
    parser.add_argument("--out", help="write <dir>/<name>.json and use <dir>/.work/<name>")
    given = parser.parse_args()
    source = Path(given.source).resolve()
    if not source.is_file():
        sys.exit(f"[draft] {given.source} does not exist")
    plain_stem = unicodedata.normalize("NFKD", source.stem).encode("ascii", "ignore").decode().lower()
    name = given.name or re.sub(r"[^a-z0-9]+", "-", plain_stem).strip("-")
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", name):
        sys.exit(f"[draft] '{name}' cannot be the name of a space: use lowercase letters, digits and hyphens")
    path = config_path(name, given.out)
    shown = f"spaces/{name}.json" if not given.out else str(path)
    if path.exists() and not given.force:
        sys.exit(f"[draft] {shown} already exists: give another name, or --force to overwrite it")
    work = work_path(name, given.out)
    skp_export.main(source, work)
    scene = json.loads((work / "scene.json").read_text("utf-8"))
    with np.load(work / "geometry.npz") as data:
        points, front, owner, lines = data["points"].reshape(-1, 3, 3), data["front"], data["object"], data["lines"]
    if not len(points):
        sys.exit("[draft] the file has no visible faces")
    config, doubts = draft(points, triangle_area(points), front, owner, lines, scene)
    kept = ((points.mean(1) >= config["bounds"]["min"]) & (points.mean(1) <= config["bounds"]["max"])).all(1)
    moving = {n for d in door_parts(scene["objects"], config.get("doors", [])).values() if d["leaf"] and d["handle"] for n in d["leaf"] | d["handle"]}
    passable = np.isin(owner, list(moving)) | np.isin(front, see_through(scene["materials"], config["materials"]))
    choose_spawn(config, points[kept], passable[kept])
    home = source.relative_to(ROOT) if source.is_relative_to(ROOT) else source
    config = {"title": source.stem.replace("_", " ").strip().capitalize(), "source": str(home), **config}
    # The same check the build runs: a place that fails it is of no use to anyone.
    errors, warnings = check(config, work)
    while bad := {p["name"] for p in config["places"][1:] if any(e.startswith(f"place '{p['name']}': ") for e in errors)}:
        config["places"] = [p for p in config["places"] if p["name"] not in bad]
        doubts.append(f"places: {', '.join(sorted(bad))} dropped, there is no room to stand or no way for the air to get there")
        errors, warnings = check(config, work)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text(config), "utf-8")
    print(f"[draft] {shown}: {len(config['places'])} places, {len(config.get('doors', []))} kinds of door, "
          f"{len(config['materials']) - 1} materials recognised")
    for line in [*doubts, *warnings]:
        print(f"[draft] look at {line}")
    for line in errors:
        print(f"[draft] to fix before building: {line}")
    if given.out:
        out = Path(given.out).resolve()
        print(f"[draft] then: render-fit preview {path} --out {out}")
    else:
        print(f"[draft] then: npm run space -- {shown} --preview")
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
