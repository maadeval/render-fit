"""Blender step: exported arrays -> clean mesh, PBR materials, baked light, GLB.

blender -b --factory-startup -P blender/build.py -- <space.json> <work_dir> <out_dir> [--preview]

Writes scene.glb (UV0 textures, UV1 lightmap), probe.hdr, collision.glb and space.json to out_dir,
and the float bakes lightmap.npy and sunlight.npy plus two reference renders to work_dir.
"""
import fnmatch
import json
import math
import random
import sys
from collections import deque
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector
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
    keep = ((centre >= lo) & (centre <= hi)).all(1)
    area = np.linalg.norm(np.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0]), axis=1) / 2
    keep &= area > 1e-9
    return {k: data[k][keep] for k in data.files}, scene


def air_voxels(points):
    """Flood the empty space from the spawn point: everything the visitor could ever be in."""
    pad = 1.0
    lo = np.array(config["bounds"]["min"]) - pad
    hi = np.array(config["bounds"]["max"]) + pad
    shape = np.ceil((hi - lo) / VOXEL).astype(int)
    solid = np.zeros(shape, bool)
    for a, b, c in points:
        n = max(2, int(max(np.linalg.norm(b - a), np.linalg.norm(c - a), np.linalg.norm(c - b)) / (VOXEL * 0.5)) + 1)
        i, j = np.meshgrid(np.arange(n + 1), np.arange(n + 1))
        inside = i + j <= n
        u, v = i[inside][:, None] / n, j[inside][:, None] / n
        cells = ((a + (b - a) * u + (c - a) * v - lo) / VOXEL).astype(int)
        solid[tuple(np.clip(cells, 0, shape - 1).T)] = True
    air = np.zeros(shape, bool)
    start = tuple(((np.array(config["spawn"]["position"]) + [0, 0, 1.0] - lo) / VOXEL).astype(int))
    if solid[start]:
        raise SystemExit("spawn point is inside something solid")
    air[start] = True
    queue = deque([start])
    while queue:
        cell = queue.popleft()
        for axis in range(3):
            for step in (-1, 1):
                nxt = list(cell)
                nxt[axis] += step
                nxt = tuple(nxt)
                if 0 <= nxt[axis] < shape[axis] and not solid[nxt] and not air[nxt]:
                    air[nxt] = True
                    queue.append(nxt)
    return air, lo, shape


def visible_sides(points):
    """SketchUp faces have no reliable outside. A side counts only if it can be seen from the air."""
    air, lo, shape = air_voxels(points)
    tree = BVHTree.FromPolygons(points.reshape(-1, 3).tolist(), [(3 * i, 3 * i + 1, 3 * i + 2) for i in range(len(points))])

    normals = np.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0])

    def look(origin, normal):
        """(reaches open air, sides hit on the way)"""
        hits = set()
        for _ in range(40):
            d = Vector((random.gauss(0, 1), random.gauss(0, 1), random.gauss(0, 1))).normalized()
            d = (d + normal * 1.01).normalized()
            _, _, index, distance = tree.ray_cast(origin, d, 3.0)
            for t in np.arange(VOXEL, 3.0 if index is None else distance, VOXEL):
                cell = ((np.array(origin + d * float(t)) - lo) / VOXEL).astype(int)
                if (cell < 0).any() or (cell >= shape).any() or air[tuple(cell)]:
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


def build_mesh(data, materials):
    points = data["points"]
    sides = visible_sides(points)
    # Decide per face: triangles of one face must not end up on different planes.
    _, face = np.unique(data["face"], return_inverse=True)
    for side in (0, 1):
        sides[:, side] = np.bincount(face, sides[:, side])[face] > 0
    print(f"[mesh] {len(points)} triangles; front only {(sides[:, 0] & ~sides[:, 1]).sum()}, back only "
          f"{(~sides[:, 0] & sides[:, 1]).sum()}, both {sides.all(1).sum()}, never seen {(~sides.any(1)).sum()}")
    default = len(materials) - 1
    verts, uvs, mats = [], [], []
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
    verts, uvs, mats = np.array(verts).reshape(-1, 3, 3), np.array(uvs).reshape(-1, 3, 2), np.array(mats, np.int32)
    glass = np.isin(mats, [i for i, m in enumerate(materials) if m.get("glass")])
    # Glass goes to its own object: it is not baked and must let the light in.
    return [make_object(name, verts[pick], uvs[pick], mats[pick], materials) if pick.any() else None
            for name, pick in (("space", ~glass), ("glass", glass))]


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
    bmesh.ops.create_circle(bm, cap_ends=True, segments=96, radius=stage["radius"])
    mesh = bpy.data.meshes.new("stage")
    bm.to_mesh(mesh)
    bm.free()
    mesh.uv_layers.new(name="UVMap")
    mesh.materials.append(material)
    obj = link("stage", mesh)
    obj.location = (centre[0], centre[1], stage["z"] - 0.002)
    return obj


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
    return towards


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


def bake(objects, name, direct_only=False):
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
    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT"} if direct_only else {"DIRECT", "INDIRECT"}, margin=6, margin_type="EXTEND", use_clear=True)
    for material in bpy.data.materials:
        node = material.node_tree and material.node_tree.nodes.get("bake-target")
        if node:
            material.node_tree.nodes.remove(node)
    pixels = np.zeros(size * size * 4, np.float32)
    image.pixels.foreach_get(pixels)
    light = pixels.reshape(size, size, 4)[::-1, :, :3]
    np.save(work / f"{name}.npy", light)
    print("[bake]", name, size, "mean", light.mean().round(3), "p99.5", np.percentile(light, 99.5).round(3))


def render_probe():
    """Panorama from the middle of the space: reflections, and light for the character."""
    scene = bpy.context.scene
    camera = bpy.data.cameras.new("probe")
    camera.type = "PANO"
    camera.panorama_type = "EQUIRECTANGULAR"
    obj = bpy.data.objects.new("probe", camera)
    obj.location = config["bake"]["probe"]
    obj.rotation_euler = (math.pi / 2, 0, -math.pi / 2)  # centre of the image looks at +X, as three.js expects
    scene.collection.objects.link(obj)
    scene.camera = obj
    scene.render.resolution_x, scene.render.resolution_y = 1024, 512
    scene.cycles.samples = 256
    scene.render.image_settings.file_format = "HDR"
    scene.render.filepath = str(out / "probe.hdr")
    bpy.ops.render.render(write_still=True)


def render_reference():
    """The same view in Cycles, to compare with the web page."""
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
    for name, eye, target in (("in", (2.5, -10.9, 1.6), (1.35, -8.4, 0.95)), ("out", (6.2, -11.6, 2.3), (1.6, -9.6, 1.1))):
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
    return [p[0], p[2], -p[1]]


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    data, scene = load()
    specs = scene["materials"] + [{"name": "default", "color": [0.8, 0.8, 0.8], "alpha": 1, "texture": None}]
    materials = [build_material(s) for s in specs]
    space, glass = build_mesh(data, materials)
    if glass:
        glass.hide_render = True
    stage = build_stage(build_material({"name": "stage", "color": config["stage"]["color"], "alpha": 1, "texture": None}))

    baked = [space, stage]
    lightmap_uvs(baked)
    towards_sun = build_light()
    setup_cycles(32 if preview else config["bake"]["samples"])
    bake(baked, "lightmap")
    # Sun alone, so the page knows exactly where the character can cast a shadow.
    background = bpy.context.scene.world.node_tree.nodes["Background"].inputs["Strength"]
    sky_strength, background.default_value = background.default_value, 0
    bpy.context.scene.cycles.samples = 64
    bake(baked, "sunlight", direct_only=True)
    background.default_value = sky_strength
    for obj in baked:
        obj.data.uv_layers.active = obj.data.uv_layers["UVMap"]
        obj.data.uv_layers["UVMap"].active_render = True
    render_probe()
    render_reference()
    export([o for o in (space, stage, glass) if o], "scene.glb", export_image_format="AUTO", export_tangents=False)
    export([o for o in (space, stage, glass) if o], "collision.glb", export_materials="NONE", export_normals=False, export_texcoords=False)

    centre = [(a + b) / 2 for a, b in zip(config["bounds"]["min"], config["bounds"]["max"])]
    (work / "space.json").write_text(json.dumps({
        "spawn": to_web(config["spawn"]["position"]), "look": to_web(config["spawn"]["look"]),
        "stage": {"center": to_web([centre[0], centre[1], config["stage"]["z"]]), "radius": config["stage"]["radius"]},
        "probe": to_web(config["bake"]["probe"]), "title": config.get("title"),
        "sun": {"direction": to_web(towards_sun), "color": config["sun"]["color"], "strength": config["sun"]["strength"]}, "characterHeight": config["character_height"],
    }))
    bpy.ops.wm.save_as_mainfile(filepath=str(work / "space.blend"))


main()
