"""Blender step: exported arrays -> clean mesh, PBR materials, baked light, GLB.

blender -b --factory-startup -P blender/build.py -- <space.json> <work_dir> <out_dir> [--preview]

Writes scene.glb (UV0 textures, UV1 lightmap; dense parts carry their light in COLOR_0), probe-<n>.hdr,
collision.glb and drawing.bin to out_dir,
and space.json, the float bakes lightmap.npy and sunlight.npy and the reference renders to work_dir.
"""
import fnmatch
import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.kdtree import KDTree
from mathutils.bvhtree import BVHTree

args = sys.argv[sys.argv.index("--") + 1:]
config = json.loads(Path(args[0]).read_text())
work, out = Path(args[1]).resolve(), Path(args[2]).resolve()
preview = "--preview" in args
out.mkdir(parents=True, exist_ok=True)

VOXEL = 0.05
REACH = 0.3  # metres between vertices that carry light, at most
PATCH = 0.0025  # square metres a triangle that carries light can cover
SPLIT = 0.0003  # distance between the two sides of a zero-thickness face


# ---------------------------------------------------------------- geometry

def load():
    data = np.load(work / "geometry.npz")
    scene = json.loads((work / "scene.json").read_text())
    points = data["points"]
    lo, hi = np.array(config["bounds"]["min"]), np.array(config["bounds"]["max"])
    centre = points.mean(1)
    inside = ((centre >= lo) & (centre <= hi)).all(1)
    area = np.linalg.norm(np.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0]), axis=1) / 2
    faces = [k for k in data.files if k != "lines"]
    solid = {k: data[k][inside & (area > 1e-9)] for k in faces}
    solid["door"], hinges = find_doors(solid, scene["objects"])
    # Outside the bounds there are only flat drawings: they are shown, not lit or walked into.
    flat = {k: data[k][~inside & (area > 1e-9)] for k in faces} if config.get("drawings") else None
    middle = data["lines"].mean(1)
    lines = data["lines"][~((middle >= lo) & (middle <= hi)).all(1)] if config.get("drawings") else np.zeros((0, 2, 3))
    return solid, hinges, flat, lines, scene


def find_doors(solid, names):
    """Split moving leaves from their frames: door number of each triangle (or -1), and [hinge, tip] of each door.

    The `leaf` parts of a door give a box; every face of that door inside it moves too, whatever part drew it.
    The hinge is the edge of that box farthest from the `handle`.
    """
    parts_of = {}  # door path -> {"all": objects, "leaf": objects, "handle": objects}
    for index, name in enumerate(names):
        parts = name.split("/")
        for rule in config.get("doors", []):
            for i, part in enumerate(parts):
                if fnmatch.fnmatchcase(part, rule["door"] + "@*"):
                    door = parts_of.setdefault("/".join(parts[:i + 1]), {"all": [], "leaf": [], "handle": []})
                    door["all"].append(index)
                    for role in ("leaf", "handle"):
                        wanted = [rule[role]] if isinstance(rule[role], str) else rule[role]
                        if any(fnmatch.fnmatchcase(p, w + "@*") for p in parts[i + 1:] for w in wanted):
                            door[role].append(index)
    result, hinges = np.full(len(solid["object"]), -1), []
    for path, door in parts_of.items():
        mine, leaf, handle = (np.isin(solid["object"], door[role]) for role in ("all", "leaf", "handle"))
        leaf &= ~handle
        if not leaf.any() or not handle.any():
            print(f"[doors] {path}: no leaf or no handle, left closed")
            continue
        corners = solid["points"][leaf]
        edges = (corners - np.roll(corners, 1, 1)).reshape(-1, 3)
        edges = edges[abs(edges[:, 2]) < 0.001][:, :2]
        length = np.linalg.norm(edges, axis=1)
        ways = edges[length > length.max() / 2] / length[length > length.max() / 2][:, None]
        # Long diagonals of thin faces are nearly right: the true direction gives the smallest box.
        flat = corners.reshape(-1, 3)[:, :2]
        along = min(ways, key=lambda w: np.ptp(flat @ w) * np.ptp(flat @ [-w[1], w[0]]))
        axes = np.array([[*along, 0], [-along[1], along[0], 0], [0, 0, 1]])
        local = corners.reshape(-1, 3) @ axes.T
        lo, hi = local.min(0), local.max(0)
        inside = ((solid["points"] @ axes.T >= lo - 0.012) & (solid["points"] @ axes.T <= hi + 0.012)).all((1, 2))
        _, face = np.unique(solid["face"], return_inverse=True)
        inside = np.bincount(face, ~inside)[face] == 0
        result[(mine & inside) | leaf | handle] = len(hinges)
        grip = (solid["points"][handle].reshape(-1, 3) @ axes[0]).mean()
        near, far = sorted((lo[0], hi[0]), key=lambda e: abs(e - grip))
        hinges.append([np.array([e, (lo[1] + hi[1]) / 2, lo[2]]) @ axes for e in (far, near)])
    return result, hinges


def refine(data):
    """Split the big triangles of the dense parts: light per vertex needs vertices where the light changes.

    Only longest edges are split, and on both sides, so no sliver and no crack appears. The pieces keep the
    face number of their triangle.
    """
    dense = data["dense"].astype(bool)
    if not dense.any():
        return data
    rest = {k: v[~dense] for k, v in data.items()}
    data = {k: v[dense] for k, v in data.items()}
    points = data["points"]
    corners = np.concatenate([points, data["uv"], data["back_uv"]], 2)
    _, spot = np.unique(np.round(points.reshape(-1, 3) / 0.0001).astype(np.int64), axis=0, return_inverse=True)
    spot, source = spot.reshape(-1, 3), np.arange(len(points))
    while True:
        ends = np.sort(np.stack([spot, np.roll(spot, -1, 1)], 2).reshape(-1, 2), axis=1)
        keys, first, edge = np.unique(ends[:, 0] * (spot.max() + 1) + ends[:, 1], return_index=True, return_inverse=True)
        p = corners[..., :3]
        # One length per edge, so that the triangles around it agree on which is the longest.
        length = np.linalg.norm(p - np.roll(p, -1, 1), axis=2).ravel()[first]
        rank = np.empty(len(keys), int)
        rank[np.argsort(length, kind="stable")] = np.arange(len(keys))
        edge = edge.reshape(-1, 3)
        longest = rank[edge].argmax(1)
        top = edge[np.arange(len(edge)), longest]
        area = np.linalg.norm(np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]), axis=1) / 2
        cut = length > REACH
        cut[top[area > PATCH]] = True
        if not cut.any():
            break
        while True:
            more = top[cut[edge].any(1)]
            if cut[more].all():
                break
            cut[more] = True
        touched = cut[edge].any(1)
        turn = (longest[touched, None] + np.arange(3)) % 3
        row = np.flatnonzero(touched)[:, None]
        c, s, e, own = corners[row, turn], spot[row, turn], edge[row, turn], source[touched]
        middle, number = (c + np.roll(c, -1, 1)) / 2, spot.max() + 1 + e
        a, b = cut[e[:, 1]], cut[e[:, 2]]
        pieces = []
        for some, names in ((~a, ("m0", 1, 2)), (a, ("m0", 1, "m1")), (a, ("m0", "m1", 2)),
                            (~b, (0, "m0", 2)), (b, (0, "m0", "m2")), (b, ("m0", 2, "m2"))):
            pick = [(middle, number, int(n[1])) if isinstance(n, str) else (c, s, n) for n in names]
            pieces.append((np.stack([x[some, i] for x, _, i in pick], 1), np.stack([y[some, i] for _, y, i in pick], 1), own[some]))
        corners = np.concatenate([corners[~touched], *(x for x, _, _ in pieces)])
        spot = np.concatenate([spot[~touched], *(y for _, y, _ in pieces)])
        source = np.concatenate([source[~touched], *(z for _, _, z in pieces)])
    fine = {k: v[source] for k, v in data.items()}
    fine["points"], fine["uv"], fine["back_uv"] = corners[..., :3], corners[..., 3:5], corners[..., 5:]
    return {k: np.concatenate([rest[k], fine[k]]) for k in rest}


def air_voxels(points, passable):
    """Flood the empty space from the spawn point: everything the visitor could ever be in."""
    pad = 1.0
    lo = np.array(config["bounds"]["min"]) - pad
    hi = np.array(config["bounds"]["max"]) + pad
    shape = np.ceil((hi - lo) / VOXEL).astype(int)
    solid = np.zeros(shape, bool)
    walls = points[~passable]
    longest = np.linalg.norm(walls - np.roll(walls, 1, 1), axis=2).max(1)
    pieces = np.maximum(2, (longest / (VOXEL * 0.5)).astype(int) + 1)
    for n in np.unique(pieces):
        i, j = np.meshgrid(np.arange(n + 1), np.arange(n + 1))
        inside = i + j <= n
        u, v = i[inside][:, None] / n, j[inside][:, None] / n
        same = walls[pieces == n]
        for some in np.array_split(same, len(same) * len(u) // 4_000_000 + 1):
            a, b, c = (some[:, k, None] for k in range(3))
            cells = ((a + (b - a) * u + (c - a) * v - lo) / VOXEL).astype(int)
            solid[tuple(np.clip(cells, 0, shape - 1).reshape(-1, 3).T)] = True
    # Nobody looks from under the ground.
    solid[:, :, :max(0, int((config["stage"]["z"] - lo[2]) / VOXEL))] = True
    air = np.zeros(shape, bool)
    # A visitor who starts farther out comes in from the edge of the grid, which is open air.
    start = tuple(np.clip((np.array(config["spawn"]["position"]) + [0, 0, 1.0] - lo) / VOXEL, 0, shape - 1).astype(int))
    if solid[start]:
        raise SystemExit("spawn point is inside something solid")
    air[start] = True
    free, count = ~solid, 0
    while air.sum() != count:
        count = air.sum()
        for axis in range(3):
            a, f = np.moveaxis(air, axis, 0), np.moveaxis(free, axis, 0)
            for order in (range(1, len(a)), range(len(a) - 2, -1, -1)):
                step = order.step
                for i in order:
                    a[i] |= a[i - step] & f[i]
    return air, lo, shape


def visible_sides(points, passable, dense):
    """SketchUp faces have no reliable outside. A side counts only if it can be seen from the air.

    Sides are numbered 2 * triangle + (0 front, 1 back).
    """
    air, lo, shape = air_voxels(points, passable)
    tree = BVHTree.FromPolygons(points.reshape(-1, 3).tolist(), np.arange(len(points) * 3).reshape(-1, 3).tolist())
    normals = unit(np.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0]))
    facing = np.stack([normals, -normals], 1).reshape(-1, 3)
    rng = np.random.default_rng(1)

    def look(sides, corner_weights):
        """One ray from each side: (reaches open air, side hit or -1)"""
        way = facing[sides]
        origin = np.einsum("tcx,c->tx", points[sides // 2], corner_weights) + way * 0.0005
        d = unit(unit(rng.normal(size=way.shape)) + way * 1.01)
        found = [tree.ray_cast(o, v, 3.0)[2:] for o, v in zip(origin.tolist(), d.tolist())]
        hit = np.array([-1 if i is None else i for i, _ in found], int)
        reach = np.array([3.0 if t is None else t for _, t in found])
        seen, left = np.zeros(len(sides), bool), np.arange(len(sides))
        for t in np.arange(VOXEL, 3.0, VOXEL):
            left = left[(reach[left] > t) & ~seen[left]]
            if not len(left):
                break
            cells = ((origin[left] + d[left] * t - lo) / VOXEL).astype(int)
            outside = ((cells < 0) | (cells >= shape)).any(1)
            seen[left] = outside | air[tuple(np.clip(cells, 0, shape - 1).T)]
        back = np.einsum("tx,tx->t", normals[hit], d) >= 0
        return seen, np.where(hit < 0, -1, hit * 2 + back)

    result = np.zeros(len(points) * 2, bool)
    pairs = []  # (side still unseen, side it looks at)
    # A dense part has many triangles to find its way out; a big face deserves a careful look.
    for some, spots, rays in ((np.repeat(~dense, 2), 4, 40), (np.repeat(dense, 2), 1, 16)):
        pending = np.flatnonzero(some)
        for corner_weights in ((1 / 3, 1 / 3, 1 / 3), (.8, .1, .1), (.1, .8, .1), (.1, .1, .8))[:spots]:
            for _ in range(rays):
                if not len(pending):
                    break
                seen, hit = look(pending, corner_weights)
                result[pending[seen]] = True
                pairs.append(np.stack([pending, hit], 1)[~seen & (hit >= 0)])
                pending = pending[~seen]
    pairs = np.concatenate(pairs) if pairs else np.zeros((0, 2), int)
    pairs = np.unique(pairs[~result[pairs[:, 0]]], axis=0)
    # Slots thinner than a voxel hold no air cell: a side facing a visible side is visible too.
    # Two rounds reach what shows through a slot without filling every closed cabinet.
    for _ in range(2):
        result[pairs[result[pairs[:, 1]], 0]] = True
    return result.reshape(-1, 2)


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-20)


def split_direction(points, normals, dense):
    """Which way each corner moves to part the two sides of a face. Curved parts must move together or they tear."""
    way = np.repeat(normals[:, None], 3, 1)
    if dense.any():
        _, spot = np.unique(np.round(points[dense].reshape(-1, 3) / 0.0001).astype(np.int64), axis=0, return_inverse=True)
        spot, corner = spot.ravel(), way[dense].reshape(-1, 3)
        total = unit(np.stack([np.bincount(spot, corner[:, k]) for k in range(3)], 1))[spot]
        along = np.einsum("cx,cx->c", total, corner)
        way[dense] = np.where(np.abs(along)[:, None] > 0.3, total * np.sign(along)[:, None], corner).reshape(-1, 3, 3)
    return way


def build_mesh(data, hinges, materials):
    data = refine(data)
    points, dense = data["points"], data["dense"].astype(bool)
    glassy = [i for i, m in enumerate(materials) if m.get("glass")]
    sheer = [i for i, m in enumerate(materials) if m.get("glass") or m.get("sheer")]
    # Doors open, glass and curtains let see through: what is behind them counts as visible.
    sides = visible_sides(points, (data["door"] >= 0) | np.isin(data["front"], sheer), dense)
    # Decide per face: triangles of one face must not end up on different planes.
    _, face = np.unique(data["face"], return_inverse=True)
    for side in (0, 1):
        sides[:, side] = np.bincount(face, sides[:, side])[face] > 0
    print(f"[mesh] {len(points)} triangles; front only {(sides[:, 0] & ~sides[:, 1]).sum()}, back only "
          f"{(~sides[:, 0] & sides[:, 1]).sum()}, both {sides.all(1).sum()}, never seen {(~sides.any(1)).sum()}")
    # A dense part is one skin: its triangles share normals and light only if they all move to the same layer,
    # and one that no ray saw among others that were is a hole.
    _, shell = np.unique(data["shell"], return_inverse=True)
    size = np.linalg.norm(np.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0]), axis=1)
    whole, front, back = (np.bincount(shell, w) for w in (size, size * sides[:, 0], size * sides[:, 1]))
    lost = np.flatnonzero(dense & ~sides.any(1) & (np.maximum(front, back) > 0.3 * whole)[shell])
    sides[lost, (back > front)[shell][lost].astype(int)] = True
    layered = sides.all(1)
    layered |= dense & (np.bincount(shell, layered) > 0)[shell]
    default = len(materials) - 1
    # Each face (dense part) reflects what its nearest probe sees; each door is its own object.
    _, face = np.unique(np.where(dense, -1 - shell, face), return_inverse=True)
    weight = np.bincount(face)[:, None]
    middle = np.stack([np.bincount(face, points.mean(1)[:, k]) for k in range(3)], 1) / weight
    probes = np.array(config["bake"]["probes"])
    nearest = np.linalg.norm(middle[:, None] - probes[None], axis=2).argmin(1)[face]
    group = np.where(data["door"] >= 0, len(probes) + data["door"], nearest)
    away = split_direction(points, unit(np.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0])), dense)
    made = []
    for side, own, other in ((0, ("front", "uv"), ("back", "back_uv")), (1, ("back", "back_uv"), ("front", "uv"))):
        pick = np.flatnonzero(sides[:, side])
        # An unpainted side takes the paint of the other one.
        painted = data[own[0]][pick] >= 0
        paint = np.where(painted, data[own[0]][pick], data[other[0]][pick])
        uv = np.where(painted[:, None, None], data[own[1]][pick], data[other[1]][pick])
        moved = points[pick] + away[pick] * np.where(layered[pick], SPLIT if side == 0 else -SPLIT, 0)[:, None, None]
        order = [0, 1, 2] if side == 0 else [2, 1, 0]
        made.append((pick, moved[:, order], uv[:, order], np.where(paint >= 0, paint, default)))
    pick, verts, uvs, mats = (np.concatenate(a) for a in zip(*made))
    # Both sides of a curtain are there, each with its own paint: rays must meet only the one they see.
    curtain = [i for i, m in enumerate(materials) if m.get("sheer")]
    veil = (np.isin(data["front"], curtain) | np.isin(data["back"], curtain))[pick] & ~np.isin(mats, glassy)
    for i in np.unique(mats[veil]):
        materials[i]["veil"] = True
    order = np.argsort(pick, kind="stable")
    pick, verts, uvs, mats, veil = pick[order], verts[order], uvs[order], mats[order].astype(np.int32), veil[order]
    groups, glass = group[pick], np.isin(mats, glassy)
    fine = dense[pick] & (groups < len(probes)) & ~glass
    # Glass goes to its own objects: it is not baked and must let the light in.
    opaque, detail, clear = [], [], []
    for g in np.unique(groups):
        door = g - len(probes)
        name, origin = f"space-{g}", np.zeros(3)
        if door >= 0:
            name, origin = f"door-{door}", hinges[door][0]
        for made, title, chosen in ((opaque, name, ~glass & ~fine), (detail, f"detail-{g}", fine), (clear, name + "-glass", glass)):
            chosen = chosen & (groups == g)
            if chosen.any():
                obj = make_object(title, verts[chosen] - origin, uvs[chosen], mats[chosen], materials, smooth=made is detail, veil=veil[chosen])
                obj.location = origin
                made.append(obj)
    return opaque, detail, clear


def make_object(name, verts, uvs, mats, materials, smooth=False, veil=None):
    mesh = bpy.data.meshes.new(name)
    count = len(mats)
    mesh.vertices.add(count * 3)
    mesh.vertices.foreach_set("co", verts.astype(np.float32).ravel())
    mesh.loops.add(count * 3)
    mesh.loops.foreach_set("vertex_index", np.arange(count * 3, dtype=np.int32))
    mesh.polygons.add(count)
    mesh.polygons.foreach_set("loop_start", np.arange(0, count * 3, 3, dtype=np.int32))
    mesh.update(calc_edges=True)
    mesh.uv_layers.new(name="UVMap").data.foreach_set("uv", uvs.astype(np.float32).ravel())
    used, slots = np.unique(mats, return_inverse=True)
    for i in used:
        mesh.materials.append(materials[i])
    mesh.polygons.foreach_set("material_index", slots.astype(np.int32))
    if veil is not None and veil.any():
        mesh.attributes.new("veil", "FLOAT", "FACE").data.foreach_set("value", veil.astype(np.float32))
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0001)
    bm.to_mesh(mesh)
    bm.free()
    if smooth:
        mesh.shade_smooth()
        mesh.set_sharp_from_angle(angle=math.radians(45))
    else:
        mesh.shade_flat()
    return link(name, mesh)


def link(name, mesh):
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def build_stage(material):
    stage = config["stage"]
    centre = [(a + b) / 2 for a, b in zip(config["bounds"]["min"], config["bounds"]["max"])]
    bm = bmesh.new()
    bmesh.ops.create_circle(bm, cap_ends=True, segments=96, radius=stage.get("baked_radius", stage["radius"]))
    mesh = bpy.data.meshes.new("stage")
    bm.to_mesh(mesh)
    bm.free()
    mesh.uv_layers.new(name="UVMap")
    mesh.materials.append(material)
    obj = link("stage", mesh)
    obj.location = (centre[0], centre[1], stage["z"] - 0.002)
    return obj


def extend_stage(stage):
    """After the bake: carry the ground on to its full radius with the light found at the edge."""
    wide, near = config["stage"]["radius"], config["stage"].get("baked_radius", config["stage"]["radius"])
    if wide <= near:
        return
    centre = Vector(stage_centre()) - stage.location
    bm = bmesh.new()
    bm.from_mesh(stage.data)
    bm.faces.ensure_lookup_table()
    light = {loop.vert: {layer: loop[layer].uv.copy() for layer in bm.loops.layers.uv.values()} for loop in bm.faces[0].loops}
    rim = list(bm.faces[0].verts)
    outer = []
    for v in rim:
        way = v.co.normalized()
        # Where this direction leaves the full disc, whose centre may be elsewhere.
        b = way.dot(centre)
        outer.append(bm.verts.new(way * (b + math.sqrt(b * b - centre.length_squared + wide * wide))))
    for i in range(len(rim)):
        j = (i + 1) % len(rim)
        face = bm.faces.new((rim[i], outer[i], outer[j], rim[j]))
        for loop, source in zip(face.loops, (rim[i], rim[i], rim[j], rim[j])):
            for layer, uv in light[source].items():
                loop[layer].uv = uv
    bm.to_mesh(stage.data)
    bm.free()


def stage_centre():
    lo, hi = config["bounds"]["min"], config["bounds"]["max"]
    x, y = config["stage"].get("center", [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2])
    return [x, y, config["stage"]["z"] - 0.002]


# ---------------------------------------------------------------- materials

def linear(color):
    return [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in color]


def rule_for(name):
    for pattern, rule in config["materials"].items():
        if fnmatch.fnmatchcase(name, pattern):
            return rule
    return {}


def build_material(spec):
    rule = rule_for(spec["name"])
    material = bpy.data.materials.new(spec["name"])
    material.use_nodes = True
    tree = material.node_tree
    bsdf = tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*linear(rule.get("color", spec["color"])), 1)
    bsdf.inputs["Roughness"].default_value = rule.get("roughness", 0.6)
    bsdf.inputs["Metallic"].default_value = rule.get("metallic", 0.0)
    material.use_backface_culling = True
    if rule.get("glass") or spec["alpha"] <= 0.5:
        material["glass"] = True
        bsdf.inputs["Base Color"].default_value = (0.9, 0.95, 0.95, 1)
        bsdf.inputs["Roughness"].default_value = 0.03
        bsdf.inputs["Alpha"].default_value = 0.12
        return material
    if spec["alpha"] < 0.95:  # a curtain, not a window: it keeps its paint and catches light
        material["sheer"] = True
        bsdf.inputs["Alpha"].default_value = spec["alpha"]
    if spec["texture"]:
        path = work / spec["texture"]["file"]
        colour = tree.nodes.new("ShaderNodeTexImage")
        colour.image = bpy.data.images.load(str(next(path.parent.glob(f"{path.stem}-web.*"), path)))
        tree.links.new(colour.outputs["Color"], bsdf.inputs["Base Color"])
        if not path.with_name(path.stem + "-normal.png").exists():  # too small to deserve relief
            return material
        normal = tree.nodes.new("ShaderNodeTexImage")
        normal.image = bpy.data.images.load(str(path.with_name(path.stem + "-normal.png")))
        normal.image.colorspace_settings.name = "Non-Color"
        mapping = tree.nodes.new("ShaderNodeNormalMap")
        mapping.uv_map = "UVMap"
        mapping.inputs["Strength"].default_value = rule.get("bump", 0.4)
        tree.links.new(normal.outputs["Color"], mapping.inputs["Color"])
        tree.links.new(mapping.outputs["Normal"], bsdf.inputs["Normal"])
    return material


def hide_backs(materials):
    """Let Cycles see curtains as the page does: from behind, a side is not there. Returns how to undo it."""
    added = []
    for material in (m for m in materials if m.get("veil")):
        tree = material.node_tree
        output = next(n for n in tree.nodes if n.type == "OUTPUT_MATERIAL")
        surface = output.inputs["Surface"].links[0].from_socket
        veil, side, both, clear, mix = (tree.nodes.new(f"ShaderNode{n}") for n in
                                        ("Attribute", "NewGeometry", "Math", "BsdfTransparent", "MixShader"))
        veil.attribute_name = "veil"
        both.operation = "MULTIPLY"
        tree.links.new(veil.outputs["Fac"], both.inputs[0])
        tree.links.new(side.outputs["Backfacing"], both.inputs[1])
        tree.links.new(both.outputs[0], mix.inputs[0])
        tree.links.new(surface, mix.inputs[1])
        tree.links.new(clear.outputs[0], mix.inputs[2])
        tree.links.new(mix.outputs[0], output.inputs["Surface"])
        added.append((tree, surface, output, (veil, side, both, clear, mix)))

    def undo():  # the exporter only understands the plain material
        for tree, surface, output, nodes in added:
            tree.links.new(surface, output.inputs["Surface"])
            for node in nodes:
                tree.nodes.remove(node)
    return undo


# ---------------------------------------------------------------- light

def build_light():
    scene = bpy.context.scene
    sun, sky = config["sun"], config["sky"]
    data = bpy.data.lights.new("sun", "SUN")
    data.energy, data.color, data.angle = sun["strength"], sun["color"], math.radians(sun["angle"])
    obj = bpy.data.objects.new("sun", data)
    scene.collection.objects.link(obj)
    az, el = math.radians(sun["azimuth"]), math.radians(sun["elevation"])
    towards = Vector((math.cos(el) * math.cos(az), math.cos(el) * math.sin(az), math.sin(el)))
    obj.rotation_euler = towards.to_track_quat("Z", "Y").to_euler()

    world = bpy.data.worlds.new("sky")
    scene.world = world
    world.use_nodes = True
    tree = world.node_tree
    coords = tree.nodes.new("ShaderNodeTexCoord")
    split = tree.nodes.new("ShaderNodeSeparateXYZ")
    ramp = tree.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].color = (*sky["horizon"], 1)
    ramp.color_ramp.elements[1].color = (*sky["zenith"], 1)
    ramp.color_ramp.elements[1].position = 0.7
    tree.links.new(coords.outputs["Generated"], split.inputs[0])
    tree.links.new(split.outputs["Z"], ramp.inputs[0])
    background = tree.nodes["Background"]
    tree.links.new(ramp.outputs[0], background.inputs["Color"])
    background.inputs["Strength"].default_value = sky["strength"]
    lamps = []
    for i, lamp in enumerate(config.get("lamps", [])):
        data = bpy.data.lights.new(f"lamp-{i}", "POINT")
        data.energy, data.color, data.shadow_soft_size = lamp["power"], lamp["color"], 0.08
        obj = bpy.data.objects.new(f"lamp-{i}", data)
        obj.location = lamp["position"]
        scene.collection.objects.link(obj)
        lamps.append(obj)
    return towards, lamps


def setup_cycles(samples):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    for kind in ("METAL", "OPTIX", "CUDA", "HIP", "ONEAPI"):
        try:
            prefs.compute_device_type = kind
            prefs.get_devices()
        except TypeError:
            continue
        gpus = [d for d in prefs.devices if d.type == kind]
        if gpus:
            for d in prefs.devices:
                d.use = d.type == kind
            scene.cycles.device = "GPU"
            break
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 10
    scene.cycles.diffuse_bounces = 8
    scene.cycles.sample_clamp_indirect = 6
    print("[cycles]", scene.cycles.device, samples, "samples")


# ---------------------------------------------------------------- bake

def lightmap_size():
    return config["bake"]["size"] // (4 if preview else 1)


def lightmap_uvs(objects):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        layer = obj.data.uv_layers.new(name="Lightmap")
        obj.data.uv_layers.active = layer
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(40), island_margin=0.0, area_weight=0.0, scale_to_bounds=False)
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.average_islands_scale()
    bpy.ops.object.mode_set(mode="OBJECT")
    # The stage is big and plain: give it fewer texels than the furniture.
    for obj in objects:
        if obj.name == "stage":
            layer = obj.data.uv_layers["Lightmap"].data
            uv = np.zeros(len(layer) * 2)
            layer.foreach_get("uv", uv)
            layer.foreach_set("uv", uv * 0.35)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.pack_islands(rotate=True, scale=True, margin_method="FRACTION", margin=3 / lightmap_size(), shape_method="AABB")
    bpy.ops.object.mode_set(mode="OBJECT")


def bake(objects, name, direct_only=False, positions=False):
    size = lightmap_size()
    image = bpy.data.images.new(name, size, size, float_buffer=True, alpha=False)
    image.colorspace_settings.name = "Non-Color"
    for material in {s.material for o in objects for s in o.material_slots}:
        node = material.node_tree.nodes.new("ShaderNodeTexImage")
        node.image = image
        node.name = "bake-target"
        material.node_tree.nodes.active = node
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.object.bake(type="POSITION" if positions else "DIFFUSE", pass_filter={"DIRECT"} if direct_only else {"DIRECT", "INDIRECT"},
                        margin=0, use_clear=True)  # see spread()
    for material in bpy.data.materials:
        node = material.node_tree and material.node_tree.nodes.get("bake-target")
        if node:
            material.node_tree.nodes.remove(node)
    pixels = np.zeros(size * size * 4, np.float32)
    image.pixels.foreach_get(pixels)
    # One invalid pixel would spread through the denoiser and leave no valid light range.
    return np.nan_to_num(pixels.reshape(size, size, 4)[::-1, :, :3], posinf=0, neginf=0)


def bake_vertices(objects, direct_only=False):
    """Light at each vertex of the dense parts, one array per object."""
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        colours = obj.data.color_attributes
        colours.active_color = colours.get("light") or colours.new("light", "FLOAT_COLOR", "POINT")
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT"} if direct_only else {"DIRECT", "INDIRECT"}, target="VERTEX_COLORS")
    result = []
    for obj in objects:
        colour = np.zeros(len(obj.data.vertices) * 4, np.float32)
        obj.data.color_attributes["light"].data.foreach_get("color", colour)
        result.append(np.nan_to_num(colour.reshape(-1, 4)[:, :3]).clip(0))
    return result


def even_out(mesh, light, dark=0.04, rounds=4):
    """Vertices pressed against something bake black and drag their triangles down: take light from the neighbours."""
    ends = np.zeros(len(mesh.edges) * 2, np.int32)
    mesh.edges.foreach_get("vertices", ends)
    a, b = ends.reshape(-1, 2).T
    a, b = np.concatenate([a, b]), np.concatenate([b, a])
    light = light.copy()
    for _ in range(rounds):
        lit = light.max(1) > dark
        use = lit[b] & ~lit[a]
        count = np.bincount(a[use], minlength=len(light))
        near = np.stack([np.bincount(a[use], light[b[use], k], len(light)) for k in range(3)], 1) / np.maximum(count, 1)[:, None]
        light = np.where((count > 0)[:, None], np.maximum(light, near * 0.6), light)
    return light


def store_light(objects, light, sun, top):
    """COLOR_0 as the page reads it: square root of the light, and the share of direct sun in alpha."""
    full = config["sun"]["strength"] * config["sun"]["color"][0] / math.pi
    for obj, all_light, sun_light in zip(objects, light, sun):
        colour = np.empty((len(all_light), 4), np.float32)
        colour[:, :3] = np.sqrt((even_out(obj.data, all_light) / top).clip(0, 1))
        colour[:, 3] = (sun_light[:, 0] / full).clip(0, 1)
        obj.data.color_attributes["light"].data.foreach_set("color", colour.ravel())


def save_bake(name, light):
    np.save(work / f"{name}.npy", light)
    print("[bake]", name, light.shape[1], "mean", light.mean().round(3), "p99.5", np.percentile(light, 99.5).round(3))
    return light


def fill_contacts(light, position, cell=0.03, reach=0.2, dark=0.04):
    """Give surfaces pressed against others a share of the light nearby.

    The edge of a closed door or the inside of a hairline gap bakes black, but it shows when the door
    opens or through the gap. Black areas farther than `reach` metres from any light stay black.
    """
    covered, level = position.any(2), light.max(2)
    cells = np.floor(position / cell).astype(np.int64) + 4096
    key = (cells[..., 0] << 26) | (cells[..., 1] << 13) | cells[..., 2]
    lit = covered & (level > dark)
    keys, where = np.unique(key[lit], return_inverse=True)
    count = np.bincount(where)
    glow = np.stack([np.bincount(where, light[lit][:, k]) for k in range(3)], 1) / count[:, None]
    tree = KDTree(len(keys))
    for i, k in enumerate(keys.tolist()):
        tree.insert((k >> 26, (k >> 13) & 8191, k & 8191), i)
    tree.balance()
    unlit = covered & ~lit
    keys, where = np.unique(key[unlit], return_inverse=True)
    fill = np.zeros((len(keys), 3), np.float32)
    for i, k in enumerate(keys.tolist()):
        _, index, distance = tree.find((k >> 26, (k >> 13) & 8191, k & 8191))
        fill[i] = glow[index] * 0.6 * max(0, 1 - distance * cell / reach)
    result = light.copy()
    result[unlit] = np.maximum(light[unlit], fill[where])
    return result


def spread(light, covered, rounds=6):
    """Carry the light past the edge of each island, for filtering and compression, never over another island.

    Blender's own margin is drawn object by object and writes over the edges of the objects baked before.
    """
    light, covered = light.copy(), covered.copy()
    height, width = covered.shape
    around = [(y, x) for y in (-1, 0, 1) for x in (-1, 0, 1) if y or x]
    for _ in range(rounds):
        near = covered.copy()
        near[1:] |= covered[:-1]
        near[:-1] |= covered[1:]
        column = near.copy()
        near[:, 1:] |= column[:, :-1]
        near[:, :-1] |= column[:, 1:]
        rows, columns = np.nonzero(near & ~covered)
        total, count = np.zeros((len(rows), 3), np.float32), np.zeros(len(rows), np.float32)
        for y, x in around:
            r, c = np.clip(rows + y, 0, height - 1), np.clip(columns + x, 0, width - 1)
            some = covered[r, c]
            total[some] += light[r[some], c[some]]
            count += some
        some = count > 0
        light[rows[some], columns[some]] = total[some] / count[some, None]
        covered[rows[some], columns[some]] = True
    return light


def denoise(light):
    """Clean a bake with Blender's denoiser, through a scene that only composites."""
    height, width = light.shape[:2]
    pixels = np.ones((height, width, 4), np.float32)
    pixels[..., :3] = light[::-1]
    source = bpy.data.images.new("noisy", width, height, float_buffer=True)
    source.colorspace_settings.name = "Non-Color"
    source.pixels.foreach_set(pixels.ravel())
    source.update()
    scene = bpy.data.scenes.new("denoise")
    scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = width, height, 100
    scene.camera = bpy.data.objects.new("denoise", bpy.data.cameras.new("denoise"))
    scene.collection.objects.link(scene.camera)
    scene.view_settings.view_transform = "Raw"
    scene.render.image_settings.file_format = "OPEN_EXR"
    scene.render.image_settings.color_depth = "32"
    scene.render.filepath = str(work / "denoised.exr")
    tree = bpy.data.node_groups.new("denoise", "CompositorNodeTree")
    tree.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
    image, clean, output = (tree.nodes.new(t) for t in ("CompositorNodeImage", "CompositorNodeDenoise", "NodeGroupOutput"))
    image.image = source
    tree.links.new(image.outputs[0], clean.inputs[0])
    tree.links.new(clean.outputs[0], output.inputs[0])
    scene.compositing_node_group = tree
    bpy.ops.render.render(write_still=True, scene=scene.name)
    result = bpy.data.images.load(scene.render.filepath)
    result.colorspace_settings.name = "Non-Color"
    pixels = np.empty(height * width * result.channels, np.float32)
    result.pixels.foreach_get(pixels)
    bpy.data.scenes.remove(scene)
    return pixels.reshape(height, width, -1)[::-1, :, :3].clip(0)


def render_probe(index, position):
    """Panorama from inside the space: reflections, and light for the character."""
    scene = bpy.context.scene
    camera = bpy.data.cameras.new("probe")
    camera.type = "PANO"
    camera.panorama_type = "EQUIRECTANGULAR"
    obj = bpy.data.objects.new("probe", camera)
    obj.location = position
    obj.rotation_euler = (math.pi / 2, 0, -math.pi / 2)  # centre of the image looks at +X, as three.js expects
    scene.collection.objects.link(obj)
    scene.camera = obj
    scene.render.resolution_x, scene.render.resolution_y = 512, 256
    scene.cycles.samples = 256
    scene.render.image_settings.file_format = "HDR"
    scene.render.filepath = str(out / f"probe-{index}.hdr")
    bpy.ops.render.render(write_still=True)


def render_reference():
    """The views in the config, in Cycles, to compare with the web page."""
    scene = bpy.context.scene
    camera = bpy.data.cameras.new("reference")
    obj = bpy.data.objects.new("reference", camera)
    scene.collection.objects.link(obj)
    scene.camera = obj
    camera.angle = math.radians(60)
    camera.clip_start = 0.02
    scene.render.resolution_x, scene.render.resolution_y = 1280, 800
    scene.cycles.samples = 128
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "AgX"
    for view in config.get("references", []):
        name, eye, target = view["name"], view["eye"], view["target"]
        obj.location = eye
        obj.rotation_euler = (Vector(target) - Vector(eye)).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = str(work / f"reference-{name}.png")
        bpy.ops.render.render(write_still=True)


# ---------------------------------------------------------------- export

def export(objects, name, **options):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.ops.export_scene.gltf(filepath=str(out / name), use_selection=True, export_yup=True, export_animations=False, **options)


def to_web(p):
    return [float(p[0]), float(p[2]), -float(p[1])]


def export_lines(lines):
    """Drawing edges as 16-bit steps of their box: x, y, z of both ends, already in web axes."""
    if not len(lines):
        return None
    points = np.stack([lines[..., 0], lines[..., 2], -lines[..., 1]], -1)
    lo, size = points.min((0, 1)), np.ptp(points, (0, 1)).max()
    steps = ((points - lo) / size * 65535).round().astype("<u2")
    steps = steps[(steps[:, 0] != steps[:, 1]).any(1)]
    swap = [tuple(a) > tuple(b) for a, b in steps.tolist()]
    steps[swap] = steps[swap][:, ::-1]
    steps = np.unique(steps.reshape(-1, 6), axis=0)
    (out / "drawing.bin").write_bytes(steps.tobytes())
    print(f"[drawing] {len(steps)} lines")
    return {"origin": lo.tolist(), "size": float(size)}


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    data, hinges, flat, lines, scene = load()
    specs = scene["materials"] + [{"name": "default", "color": [0.8, 0.8, 0.8], "alpha": 1, "texture": None}]
    materials = [build_material(s) for s in specs]
    space, detail, glass = build_mesh(data, hinges, materials)
    show_backs = hide_backs(materials)
    for obj in glass:
        obj.hide_render = True
    stage = build_stage(build_material({"name": "stage", "color": config["stage"]["color"], "alpha": 1, "texture": None}))

    baked = [*space, stage]
    lightmap_uvs(baked)
    towards_sun, lamps = build_light()
    setup_cycles(32 if preview else config["bake"]["samples"])
    # Metal has no diffuse light to bake, but the page needs to know how lit it is.
    metals = [m.node_tree.nodes["Principled BSDF"].inputs["Metallic"] for m in materials]
    metallic = [m.default_value for m in metals]
    for m in metals:
        m.default_value = 0
    light = bake(baked, "lightmap")
    fine_light = bake_vertices(detail) if detail else []
    # Sun alone, so the page knows exactly where the character can cast a shadow.
    background = bpy.context.scene.world.node_tree.nodes["Background"].inputs["Strength"]
    sky_strength, background.default_value = background.default_value, 0
    for lamp in lamps:
        lamp.hide_render = True
    samples, bpy.context.scene.cycles.samples = bpy.context.scene.cycles.samples, 1
    position = bake(baked, "position", positions=True)
    covered = position.any(2)
    bpy.context.scene.cycles.samples = 64
    save_bake("sunlight", denoise(spread(bake(baked, "sunlight", direct_only=True), covered)))
    fine_sun = bake_vertices(detail, direct_only=True) if detail else []
    light = save_bake("lightmap", denoise(spread(fill_contacts(light, position), covered)))
    light_range = float(np.percentile(light.max(axis=2), 99.7))
    store_light(detail, fine_light, fine_sun, light_range)
    bpy.context.scene.cycles.samples = samples
    for m, value in zip(metals, metallic):
        m.default_value = value
    background.default_value = sky_strength
    for lamp in lamps:
        lamp.hide_render = False
    for obj in baked:
        obj.data.uv_layers.active = obj.data.uv_layers["UVMap"]
        obj.data.uv_layers["UVMap"].active_render = True
    extend_stage(stage)
    for i, position in enumerate(config["bake"]["probes"]):
        render_probe(i, position)
    render_reference()
    show_backs()
    drawing = []
    if flat and len(flat["points"]):
        paint = np.where(flat["front"] >= 0, flat["front"], len(materials) - 1).astype(np.int32)
        # Seen from above whatever way the face was drawn.
        up = np.cross(flat["points"][:, 1] - flat["points"][:, 0], flat["points"][:, 2] - flat["points"][:, 0])[:, 2] > 0
        points = np.where(up[:, None, None], flat["points"], flat["points"][:, ::-1])
        drawing = [make_object("drawing", points, flat["uv"], paint, materials)]
    export([*space, *detail, stage, *glass, *drawing], "scene.glb", export_image_format="AUTO", export_tangents=False,
           export_vertex_color="ACTIVE")
    walls = [o for o in (*space, *detail, stage, *glass) if not o.name.startswith("door-")]
    export(walls, "collision.glb", export_materials="NONE", export_normals=False, export_texcoords=False,
           export_vertex_color="NONE")

    places = [{k: to_web(v) if isinstance(v, list) else v for k, v in p.items()} for p in config.get("places", [])]
    (work / "space.json").write_text(json.dumps({
        "spawn": to_web(config["spawn"]["position"]), "look": to_web(config["spawn"]["look"]),
        "stage": {"center": to_web([*stage_centre()[:2], config["stage"]["z"]]), "radius": config["stage"]["radius"]},
        "probes": [to_web(p) for p in config["bake"]["probes"]], "title": config.get("title"),
        "places": places, "doors": [{"hinge": to_web(h), "tip": to_web(t)} for h, t in hinges], "drawing": export_lines(lines),
        "sun": {"direction": to_web(towards_sun), "color": config["sun"]["color"], "strength": config["sun"]["strength"]}, "characterHeight": config["character_height"],
        "lightmapRange": light_range,
    }))
    bpy.ops.wm.save_as_mainfile(filepath=str(work / "space.blend"))


main()
