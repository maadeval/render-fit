"""Blender step: exported arrays -> clean mesh, PBR materials, baked light, GLB.

blender -b --factory-startup -P blender/build.py -- <space.json> <work_dir> <out_dir> [--preview]

Writes scene.glb (UV0 textures, UV1 lightmap), probe-<n>.hdr, collision.glb and drawing.bin to out_dir,
and space.json, the float bakes lightmap.npy and sunlight.npy and the reference renders to work_dir.
"""
import fnmatch
import json
import math
import random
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
random.seed(1)

VOXEL = 0.05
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
                        if any(fnmatch.fnmatchcase(p, rule[role] + "@*") for p in parts[i + 1:]):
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


def air_voxels(points, passable):
    """Flood the empty space from the spawn point: everything the visitor could ever be in."""
    pad = 1.0
    lo = np.array(config["bounds"]["min"]) - pad
    hi = np.array(config["bounds"]["max"]) + pad
    shape = np.ceil((hi - lo) / VOXEL).astype(int)
    solid = np.zeros(shape, bool)
    for a, b, c in points[~passable]:
        n = max(2, int(max(np.linalg.norm(b - a), np.linalg.norm(c - a), np.linalg.norm(c - b)) / (VOXEL * 0.5)) + 1)
        i, j = np.meshgrid(np.arange(n + 1), np.arange(n + 1))
        inside = i + j <= n
        u, v = i[inside][:, None] / n, j[inside][:, None] / n
        cells = ((a + (b - a) * u + (c - a) * v - lo) / VOXEL).astype(int)
        solid[tuple(np.clip(cells, 0, shape - 1).T)] = True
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


def visible_sides(points, passable):
    """SketchUp faces have no reliable outside. A side counts only if it can be seen from the air."""
    air, lo, shape = air_voxels(points, passable)
    tree = BVHTree.FromPolygons(points.reshape(-1, 3).tolist(), [(3 * i, 3 * i + 1, 3 * i + 2) for i in range(len(points))])

    normals = np.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0])

    def look(origin, normal):
        """(reaches open air, sides hit on the way)"""
        hits = set()
        for _ in range(40):
            d = Vector((random.gauss(0, 1), random.gauss(0, 1), random.gauss(0, 1))).normalized()
            d = (d + normal * 1.01).normalized()
            _, _, index, distance = tree.ray_cast(origin, d, 3.0)
            t = np.arange(VOXEL, 3.0 if index is None else distance, VOXEL)[:, None]
            cells = ((np.array(origin) + np.array(d) * t - lo) / VOXEL).astype(int)
            outside = ((cells < 0) | (cells >= shape)).any(1)
            if outside.any() or air[tuple(cells.T)].any():
                return True, hits
            if index is not None:
                hits.add((index, 0 if np.dot(normals[index], d) < 0 else 1))
        return False, hits

    result = np.zeros((len(points), 2), bool)
    pending = {}
    for i, (a, b, c) in enumerate(points):
        normal = Vector(normals[i]).normalized()
        spots = [(a + b + c) / 3] + [a * u + b * v + c * (1 - u - v) for u, v in ((.8, .1), (.1, .8), (.1, .1))]
        for side, n in enumerate((normal, -normal)):
            hits = set()
            for p in spots:
                open_air, found = look(Vector(p) + n * 0.0005, n)
                hits |= found
                if open_air:
                    result[i, side] = True
                    break
            if not result[i, side]:
                pending[i, side] = hits
    # Slots thinner than a voxel hold no air cell: a side facing a visible side is visible too.
    # Two rounds reach what shows through a slot without filling every closed cabinet.
    for _ in range(2):
        found = [key for key, hits in pending.items() if any(result[h] for h in hits)]
        for key in found:
            result[key] = True
            del pending[key]
    return result


def build_mesh(data, hinges, materials):
    points = data["points"]
    glassy = [i for i, m in enumerate(materials) if m.get("glass")]
    # Doors open and glass lets see through: what is behind them counts as visible.
    sides = visible_sides(points, (data["door"] >= 0) | np.isin(data["front"], glassy))
    # Decide per face: triangles of one face must not end up on different planes.
    _, face = np.unique(data["face"], return_inverse=True)
    for side in (0, 1):
        sides[:, side] = np.bincount(face, sides[:, side])[face] > 0
    print(f"[mesh] {len(points)} triangles; front only {(sides[:, 0] & ~sides[:, 1]).sum()}, back only "
          f"{(~sides[:, 0] & sides[:, 1]).sum()}, both {sides.all(1).sum()}, never seen {(~sides.any(1)).sum()}")
    default = len(materials) - 1
    # Each face reflects what its nearest probe sees; each door is its own object.
    weight = np.bincount(face)[:, None]
    middle = np.stack([np.bincount(face, points.mean(1)[:, k]) for k in range(3)], 1) / weight
    probes = np.array(config["bake"]["probes"])
    nearest = np.linalg.norm(middle[:, None] - probes[None], axis=2).argmin(1)[face]
    group = np.where(data["door"] >= 0, len(probes) + data["door"], nearest)
    verts, uvs, mats, groups = [], [], [], []
    for i, tri in enumerate(points):
        normal = np.cross(tri[1] - tri[0], tri[2] - tri[0])
        normal /= np.linalg.norm(normal)
        for side in (0, 1):
            if not sides[i, side]:
                continue
            own, other = (("front", "uv"), ("back", "back_uv"))[::1 if side == 0 else -1]
            # An unpainted side takes the paint of the other one.
            material, uv = (data[own[0]][i], data[own[1]][i]) if data[own[0]][i] >= 0 else (data[other[0]][i], data[other[1]][i])
            offset = normal * (SPLIT if side == 0 else -SPLIT) if sides[i].all() else 0
            order = [0, 1, 2] if side == 0 else [2, 1, 0]
            verts += (tri + offset)[order].tolist()
            uvs += uv[order].tolist()
            mats.append(material if material >= 0 else default)
            groups.append(group[i])
    verts, uvs, mats = np.array(verts).reshape(-1, 3, 3), np.array(uvs).reshape(-1, 3, 2), np.array(mats, np.int32)
    groups, glass = np.array(groups), np.isin(mats, glassy)
    # Glass goes to its own objects: it is not baked and must let the light in.
    opaque, clear = [], []
    for g in np.unique(groups):
        door = g - len(probes)
        name, origin = f"space-{g}", np.zeros(3)
        if door >= 0:
            name, origin = f"door-{door}", hinges[door][0]
        for made, suffix, pick in ((opaque, "", ~glass), (clear, "-glass", glass)):
            pick = pick & (groups == g)
            if pick.any():
                obj = make_object(name + suffix, verts[pick] - origin, uvs[pick], mats[pick], materials)
                obj.location = origin
                made.append(obj)
    return opaque, clear


def make_object(name, verts, uvs, mats, materials):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts.reshape(-1, 3).tolist(), [], [(3 * i, 3 * i + 1, 3 * i + 2) for i in range(len(mats))])
    mesh.uv_layers.new(name="UVMap").data.foreach_set("uv", uvs.reshape(-1))
    used, slots = np.unique(mats, return_inverse=True)
    for i in used:
        mesh.materials.append(materials[i])
    mesh.polygons.foreach_set("material_index", slots.astype(np.int32))
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0001)
    bm.to_mesh(mesh)
    bm.free()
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
    if rule.get("glass") or spec["alpha"] < 0.95:
        material["glass"] = True
        bsdf.inputs["Base Color"].default_value = (0.9, 0.95, 0.95, 1)
        bsdf.inputs["Roughness"].default_value = 0.03
        bsdf.inputs["Alpha"].default_value = 0.12
        return material
    if spec["texture"]:
        path = work / spec["texture"]["file"]
        colour = tree.nodes.new("ShaderNodeTexImage")
        colour.image = bpy.data.images.load(str(path))
        tree.links.new(colour.outputs["Color"], bsdf.inputs["Base Color"])
        normal = tree.nodes.new("ShaderNodeTexImage")
        normal.image = bpy.data.images.load(str(path.with_name(path.stem + "-normal.png")))
        normal.image.colorspace_settings.name = "Non-Color"
        mapping = tree.nodes.new("ShaderNodeNormalMap")
        mapping.uv_map = "UVMap"
        mapping.inputs["Strength"].default_value = rule.get("bump", 0.4)
        tree.links.new(normal.outputs["Color"], mapping.inputs["Color"])
        tree.links.new(mapping.outputs["Normal"], bsdf.inputs["Normal"])
    return material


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
    bpy.ops.uv.pack_islands(rotate=True, scale=True, margin_method="FRACTION", margin=3 / config["bake"]["size"], shape_method="AABB")
    bpy.ops.object.mode_set(mode="OBJECT")


def bake(objects, name, direct_only=False, positions=False):
    size = config["bake"]["size"] // (4 if preview else 1)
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
                        margin=6, margin_type="EXTEND", use_clear=True)
    for material in bpy.data.materials:
        node = material.node_tree and material.node_tree.nodes.get("bake-target")
        if node:
            material.node_tree.nodes.remove(node)
    pixels = np.zeros(size * size * 4, np.float32)
    image.pixels.foreach_get(pixels)
    return pixels.reshape(size, size, 4)[::-1, :, :3]


def save_bake(name, light):
    np.save(work / f"{name}.npy", light)
    print("[bake]", name, light.shape[1], "mean", light.mean().round(3), "p99.5", np.percentile(light, 99.5).round(3))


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
    space, glass = build_mesh(data, hinges, materials)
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
    # Sun alone, so the page knows exactly where the character can cast a shadow.
    background = bpy.context.scene.world.node_tree.nodes["Background"].inputs["Strength"]
    sky_strength, background.default_value = background.default_value, 0
    for lamp in lamps:
        lamp.hide_render = True
    samples, bpy.context.scene.cycles.samples = bpy.context.scene.cycles.samples, 64
    save_bake("sunlight", denoise(bake(baked, "sunlight", direct_only=True)))
    bpy.context.scene.cycles.samples = 1
    save_bake("lightmap", denoise(fill_contacts(light, bake(baked, "position", positions=True))))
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
    drawing = []
    if flat and len(flat["points"]):
        paint = np.where(flat["front"] >= 0, flat["front"], len(materials) - 1).astype(np.int32)
        # Seen from above whatever way the face was drawn.
        up = np.cross(flat["points"][:, 1] - flat["points"][:, 0], flat["points"][:, 2] - flat["points"][:, 0])[:, 2] > 0
        points = np.where(up[:, None, None], flat["points"], flat["points"][:, ::-1])
        drawing = [make_object("drawing", points, flat["uv"], paint, materials)]
    export([*space, stage, *glass, *drawing], "scene.glb", export_image_format="AUTO", export_tangents=False)
    walls = [o for o in (*space, stage, *glass) if not o.name.startswith("door-")]
    export(walls, "collision.glb", export_materials="NONE", export_normals=False, export_texcoords=False)

    places = [{k: to_web(v) if isinstance(v, list) else v for k, v in p.items()} for p in config.get("places", [])]
    (work / "space.json").write_text(json.dumps({
        "spawn": to_web(config["spawn"]["position"]), "look": to_web(config["spawn"]["look"]),
        "stage": {"center": to_web([*stage_centre()[:2], config["stage"]["z"]]), "radius": config["stage"]["radius"]},
        "probes": [to_web(p) for p in config["bake"]["probes"]], "title": config.get("title"),
        "places": places, "doors": [{"hinge": to_web(h), "tip": to_web(t)} for h, t in hinges], "drawing": export_lines(lines),
        "sun": {"direction": to_web(towards_sun), "color": config["sun"]["color"], "strength": config["sun"]["strength"]}, "characterHeight": config["character_height"],
    }))
    bpy.ops.wm.save_as_mainfile(filepath=str(work / "space.blend"))


main()
