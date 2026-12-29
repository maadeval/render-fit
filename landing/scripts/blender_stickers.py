"""Headless Blender Cycles scene builder for the 4 landing sticker renders.

blender -b --factory-startup --python-exit-code 1 -P landing/scripts/blender_stickers.py -- <raw_out_dir>
"""
import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector

OUT = Path(sys.argv[sys.argv.index("--") + 1]).resolve()
OUT.mkdir(parents=True, exist_ok=True)


def srgb(r, g, b):
    """Convert sRGB (0..1) tuple to linear RGB for Blender Cycles shader inputs."""
    return tuple(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in (r, g, b))


def reset_scene(width=768, height=768, samples=96, exposure=-0.35):
    bpy.ops.wm.read_factory_settings(use_empty=True)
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
    scene.render.film_transparent = True
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - High Contrast"
    scene.view_settings.exposure = exposure

    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs["Color"].default_value = (*srgb(0.66, 0.75, 0.92), 1.0)
    bg.inputs["Strength"].default_value = 0.34
    return scene


def mat_principled(name, color_srgb, roughness=0.42, metallic=0.0, emission_srgb=None, emission_strength=0.0, transmission=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*srgb(*color_srgb), 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if "Transmission Weight" in bsdf.inputs:
        bsdf.inputs["Transmission Weight"].default_value = transmission
    elif "Transmission" in bsdf.inputs:
        bsdf.inputs["Transmission"] = transmission
    if emission_srgb is not None and "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (*srgb(*emission_srgb), 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return m


def add_box(name, loc, scale, mat, rot=(0, 0, 0), bevel=0.025):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if bevel > 0:
        mod = obj.modifiers.new("Bevel", "BEVEL")
        mod.width = bevel
        mod.segments = 2
    obj.data.materials.append(mat)
    return obj


def add_cyl(name, loc, radius, depth, mat, rot=(0, 0, 0), vertices=32):
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=depth, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    bpy.ops.object.shade_smooth()
    obj.data.materials.append(mat)
    return obj


def add_sphere(name, loc, radius, mat):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=36, ring_count=20, radius=radius, location=loc)
    obj = bpy.context.active_object
    obj.name = name
    bpy.ops.object.shade_smooth()
    obj.data.materials.append(mat)
    return obj


def setup_camera_and_lights(eye, target, ortho_scale=None, sun_energy=4.4, sun_vec=(0.56, -0.38, 0.72)):
    scene = bpy.context.scene
    cam_data = bpy.data.cameras.new("Cam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = ortho_scale or 4.0
    cam = bpy.data.objects.new("Cam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    cam.location = eye
    cam.rotation_euler = (Vector(target) - Vector(eye)).to_track_quat("-Z", "Y").to_euler()

    sun_data = bpy.data.lights.new("KeySun", "SUN")
    sun_data.energy = sun_energy
    sun_data.color = srgb(1.0, 0.92, 0.78)
    sun_data.angle = math.radians(3.2)
    sun = bpy.data.objects.new("KeySun", sun_data)
    scene.collection.objects.link(sun)
    sun.rotation_euler = Vector(sun_vec).to_track_quat("Z", "Y").to_euler()

    fill_data = bpy.data.lights.new("Fill", "AREA")
    fill_data.energy = 55
    fill_data.size = 4.5
    fill_data.color = srgb(0.75, 0.85, 1.0)
    fill = bpy.data.objects.new("Fill", fill_data)
    scene.collection.objects.link(fill)
    fill.location = (-3.6, -3.2, 3.2)
    fill.rotation_euler = (Vector((0, 0, 0.7)) - fill.location).to_track_quat("-Z", "Y").to_euler()


def build_walker(origin, yaw, coat_mat, dark_mat, head_mat):
    ox, oy, oz = origin
    c, s = math.cos(yaw), math.sin(yaw)

    def place(lx, ly, lz):
        return (ox + lx * c - ly * s, oy + lx * s + ly * c, oz + lz)

    add_sphere("WalkerHead", place(0, 0, 1.18), 0.14, head_mat)
    add_box("WalkerTorso", place(0, 0, 0.80), (0.30, 0.18, 0.40), coat_mat, rot=(0, 0, yaw), bevel=0.04)
    add_box("WalkerLegL", place(-0.08, 0.07, 0.34), (0.11, 0.12, 0.50), dark_mat, rot=(math.radians(18), 0, yaw), bevel=0.02)
    add_box("WalkerLegR", place(0.08, -0.07, 0.34), (0.11, 0.12, 0.50), dark_mat, rot=(math.radians(-18), 0, yaw), bevel=0.02)
    add_box("WalkerArmL", place(-0.21, -0.05, 0.78), (0.09, 0.10, 0.36), coat_mat, rot=(math.radians(-20), 0, yaw), bevel=0.02)
    add_box("WalkerArmR", place(0.21, 0.06, 0.78), (0.09, 0.10, 0.36), coat_mat, rot=(math.radians(22), 0, yaw), bevel=0.02)


def render_hero():
    scene = reset_scene(width=900, height=700, samples=112, exposure=-0.30)
    plaster = mat_principled("Plaster", (0.93, 0.89, 0.82), roughness=0.68)
    slab_edge = mat_principled("SlabEdge", (0.24, 0.25, 0.29), roughness=0.55)
    travertine = mat_principled("Travertine", (0.85, 0.78, 0.67), roughness=0.50)
    terracotta = mat_principled("Terracotta", (0.80, 0.34, 0.19), roughness=0.52)
    walnut = mat_principled("Walnut", (0.42, 0.24, 0.13), roughness=0.40)
    cobalt = mat_principled("Cobalt", (0.12, 0.34, 0.82), roughness=0.32)
    crimson = mat_principled("Crimson", (0.88, 0.26, 0.16), roughness=0.34)
    charcoal = mat_principled("Charcoal", (0.14, 0.16, 0.20), roughness=0.42)
    foliage = mat_principled("Foliage", (0.17, 0.44, 0.22), roughness=0.62)
    foliage_hi = mat_principled("FoliageHi", (0.26, 0.56, 0.28), roughness=0.58)
    brass = mat_principled("Brass", (0.95, 0.72, 0.24), roughness=0.20, metallic=0.88)
    ivory = mat_principled("Ivory", (0.97, 0.94, 0.88), roughness=0.40)

    # Crisp dark architectural plinth + sunlit studio & terracotta patio slabs
    add_box("UnderPlinth", (-0.15, 0.05, -0.22), (4.65, 3.95, 0.20), slab_edge, bevel=0.04)
    add_box("StudioFloor", (-0.95, 0.05, -0.06), (2.95, 3.80, 0.14), travertine, bevel=0.03)
    add_box("PatioFloor", (1.32, 0.05, -0.05), (1.72, 3.80, 0.14), terracotta, bevel=0.03)

    # Clean L-cutaway walls (unobstructed interior view!)
    add_box("WallWest", (-2.28, 0.05, 1.18), (0.26, 3.80, 2.36), plaster, bevel=0.03)
    add_box("WallNorth", (-0.55, 1.82, 1.18), (3.65, 0.26, 2.36), plaster, bevel=0.03)
    add_box("PatioParapet", (1.72, 1.82, 0.52), (0.92, 0.26, 1.04), plaster, bevel=0.03)

    # Framed modern architectural art on north wall
    add_box("ArtFrame", (-1.05, 1.66, 1.34), (1.22, 0.08, 1.02), charcoal, bevel=0.015)
    add_box("ArtCanvas", (-1.05, 1.63, 1.34), (1.08, 0.06, 0.88), ivory, bevel=0.01)
    add_box("ArtBlue", (-1.26, 1.60, 1.32), (0.48, 0.05, 0.58), cobalt, bevel=0.01)
    add_cyl("ArtSun", (-0.78, 1.60, 1.44), 0.19, 0.06, crimson, rot=(math.radians(90), 0, 0))

    # Partial Pergola Skylight casting bold Cycles shadow stripes into the room
    add_box("PergolaBeam", (-1.30, 1.15, 2.38), (2.20, 1.45, 0.16), plaster, bevel=0.025)
    for i in range(5):
        add_box(f"Louver{i}", (-2.05 + i * 0.36, -0.05, 2.36), (0.13, 1.15, 0.16), walnut, bevel=0.015)

    # Low divider pier + open hinged dark-walnut door leading to terracotta patio
    add_box("DoorPierBack", (0.46, 1.26, 1.18), (0.24, 1.08, 2.36), plaster, bevel=0.025)
    add_box("DoorHeader", (0.46, 0.52, 2.08), (0.24, 1.56, 0.56), plaster, bevel=0.025)
    add_box("OpenDoor", (0.82, 0.38, 0.88), (0.82, 0.09, 1.74), walnut, rot=(0, 0, math.radians(-38)), bevel=0.015)
    add_sphere("DoorHandle", (1.08, 0.18, 0.88), 0.06, brass)

    # Rich walnut drafting table + vibrant architectural maquette
    add_box("TableTop", (-1.36, -0.48, 0.64), (1.15, 0.78, 0.09), walnut, bevel=0.015)
    for lx in (-1.82, -0.90):
        for ly in (-0.78, -0.18):
            add_box(f"Leg_{lx}_{ly}", (lx, ly, 0.30), (0.08, 0.08, 0.60), walnut, bevel=0.01)
    add_box("MaqPad", (-1.35, -0.47, 0.72), (0.56, 0.42, 0.05), ivory, bevel=0.008)
    add_box("MaqTower", (-1.44, -0.46, 0.88), (0.26, 0.24, 0.28), cobalt, bevel=0.01)
    add_box("MaqPavilion", (-1.18, -0.45, 0.82), (0.22, 0.22, 0.16), crimson, bevel=0.01)

    # Courtyard planter + deep emerald olive tree
    add_box("Planter", (1.58, 1.10, 0.34), (0.78, 0.78, 0.56), ivory, bevel=0.03)
    add_cyl("Trunk", (1.58, 1.10, 0.82), 0.08, 0.58, walnut)
    add_sphere("CrownMain", (1.56, 1.10, 1.32), 0.44, foliage)
    add_sphere("CrownTop", (1.76, 0.94, 1.56), 0.30, foliage_hi)

    # Bold cobalt-coated character striding toward the open patio doorway
    build_walker((-0.14, -0.35, 0.02), math.radians(-20), cobalt, charcoal, brass)

    setup_camera_and_lights(eye=(4.8, -5.3, 4.25), target=(-0.05, 0.12, 0.96), ortho_scale=6.15, sun_energy=4.6)
    scene.render.filepath = str(OUT / "hero-atelier.png")
    bpy.ops.render.render(write_still=True)


def render_stage_skp():
    scene = reset_scene(width=640, height=640, samples=96, exposure=-0.30)
    cream = mat_principled("SkpCream", (0.95, 0.92, 0.85), roughness=0.55)
    blue_face = mat_principled("SkpBlue", (0.24, 0.44, 0.78), roughness=0.48)
    terracotta = mat_principled("SkpRoof", (0.84, 0.32, 0.18), roughness=0.46)
    axis_r = mat_principled("AxisR", (0.88, 0.14, 0.18), roughness=0.28)
    axis_g = mat_principled("AxisG", (0.10, 0.64, 0.28), roughness=0.28)
    axis_b = mat_principled("AxisB", (0.12, 0.36, 0.90), roughness=0.28)
    ink = mat_principled("EdgeInk", (0.13, 0.15, 0.20), roughness=0.40)

    # Architectural SketchUp massing model with crisp CAD R/G/B axes
    add_box("BasePad", (0.05, 0.05, -0.10), (2.50, 2.35, 0.20), ink, bevel=0.03)
    add_box("MainMass", (-0.18, 0.14, 0.68), (1.60, 1.44, 1.36), cream, bevel=0.025)
    add_box("RoofCap", (-0.18, 0.14, 1.42), (1.68, 1.52, 0.14), terracotta, bevel=0.02)
    add_box("UpperLoft", (-0.38, 0.24, 1.78), (1.02, 0.98, 0.60), cream, bevel=0.02)
    add_box("SideWing", (0.78, -0.20, 0.46), (0.74, 1.06, 0.92), blue_face, bevel=0.025)
    add_box("WindowCut", (-0.22, -0.59, 0.78), (0.78, 0.08, 0.56), ink, bevel=0.01)
    add_box("DoorCut", (0.78, -0.74, 0.38), (0.36, 0.08, 0.72), ink, bevel=0.01)

    ox, oy, oz = -1.25, -1.16, 0.05
    add_cyl("AxisX", (ox + 0.80, oy, oz), 0.055, 1.60, axis_r, rot=(0, math.radians(90), 0))
    add_cyl("AxisY", (ox, oy + 0.80, oz), 0.055, 1.60, axis_g, rot=(math.radians(90), 0, 0))
    add_cyl("AxisZ", (ox, oy, oz + 0.92), 0.055, 1.84, axis_b)
    add_sphere("OriginDot", (ox, oy, oz), 0.11, cream)

    setup_camera_and_lights(eye=(3.8, -4.1, 3.3), target=(-0.05, 0.0, 0.80), ortho_scale=3.95, sun_energy=4.5)
    scene.render.filepath = str(OUT / "stage-skp.png")
    bpy.ops.render.render(write_still=True)


def render_stage_cycles():
    scene = reset_scene(width=640, height=640, samples=112, exposure=-0.30)
    ivory = mat_principled("WarmWall", (0.94, 0.90, 0.82), roughness=0.58)
    crimson = mat_principled("LeftBounce", (0.86, 0.24, 0.15), roughness=0.48)
    cobalt = mat_principled("RightWall", (0.12, 0.34, 0.82), roughness=0.48)
    chrome = mat_principled("ProbeChrome", (0.96, 0.97, 1.0), roughness=0.03, metallic=1.0)
    charcoal = mat_principled("Plinth", (0.14, 0.16, 0.20), roughness=0.40)
    sun_mat = mat_principled(
        "SunOrb",
        (1.0, 0.68, 0.12),
        roughness=0.18,
        emission_srgb=(1.0, 0.62, 0.10),
        emission_strength=4.2,
    )

    # Classic global-illumination Cornell box (red wall + blue wall + chrome reflection probe + sun orb)
    add_box("Base", (0.0, 0.0, -0.10), (2.40, 2.40, 0.20), charcoal, bevel=0.03)
    add_box("Floor", (0.0, 0.0, 0.02), (2.26, 2.26, 0.08), ivory, bevel=0.02)
    add_box("LeftWall", (-1.08, 0.0, 0.98), (0.20, 2.34, 1.96), crimson, bevel=0.03)
    add_box("BackWall", (0.08, 1.08, 0.98), (2.18, 0.20, 1.96), cobalt, bevel=0.03)
    add_box("RoofRim", (-0.20, 0.42, 1.98), (1.88, 1.38, 0.16), ivory, bevel=0.025)

    add_cyl("ProbeStand", (0.04, 0.02, 0.30), 0.24, 0.52, charcoal)
    add_sphere("ProbeSphere", (0.04, 0.02, 0.94), 0.46, chrome)
    add_sphere("CyclesSun", (0.82, -0.52, 2.20), 0.34, sun_mat)

    setup_camera_and_lights(eye=(3.8, -4.0, 3.15), target=(0.0, 0.08, 0.98), ortho_scale=4.0, sun_energy=4.8)
    scene.render.filepath = str(OUT / "stage-cycles.png")
    bpy.ops.render.render(write_still=True)


def render_stage_web():
    scene = reset_scene(width=640, height=640, samples=96, exposure=-0.30)
    disc = mat_principled("StageDisc", (0.20, 0.22, 0.27), roughness=0.52)
    path_tile = mat_principled("PathTile", (0.93, 0.88, 0.79), roughness=0.50)
    ring = mat_principled("StageRing", (0.14, 0.38, 0.86), roughness=0.35)
    arch = mat_principled("PortalWall", (0.95, 0.91, 0.84), roughness=0.58)
    walnut = mat_principled("PortalDoor", (0.44, 0.24, 0.12), roughness=0.40)
    crimson = mat_principled("WalkerCoat", (0.90, 0.28, 0.15), roughness=0.32)
    charcoal = mat_principled("WalkerLegs", (0.12, 0.14, 0.18), roughness=0.40)
    brass = mat_principled("Brass", (0.96, 0.74, 0.24), roughness=0.20, metallic=0.88)

    # Dark contrasted stage disc with cobalt rim & warm sunlit walkway tile
    add_cyl("StageRim", (0.0, 0.0, -0.12), 1.52, 0.12, ring, vertices=48)
    add_cyl("StageBase", (0.0, 0.0, -0.08), 1.43, 0.16, disc, vertices=48)
    add_box("WalkStrip", (0.0, -0.10, 0.01), (0.92, 2.15, 0.05), path_tile, bevel=0.015)

    # Architectural doorway portal + wide-open walnut door swung to the right (clear backdrop behind walker!)
    add_box("PortalLeft", (-0.68, 0.32, 0.98), (0.36, 0.28, 1.96), arch, bevel=0.025)
    add_box("PortalRight", (0.68, 0.32, 0.98), (0.36, 0.28, 1.96), arch, bevel=0.025)
    add_box("PortalHead", (0.0, 0.32, 1.84), (1.72, 0.28, 0.32), arch, bevel=0.025)
    add_box("SwungDoor", (0.86, -0.02, 0.84), (0.80, 0.08, 1.66), walnut, rot=(0, 0, math.radians(-58)), bevel=0.015)
    add_sphere("Knob", (1.06, -0.32, 0.84), 0.065, brass)

    # Bold crimson/brass walker striding forward through the open portal
    build_walker((-0.06, -0.25, 0.03), math.radians(-16), crimson, charcoal, brass)

    setup_camera_and_lights(eye=(3.7, -4.1, 3.05), target=(0.0, 0.05, 0.86), ortho_scale=3.95, sun_energy=4.6)
    scene.render.filepath = str(OUT / "stage-web.png")
    bpy.ops.render.render(write_still=True)


render_hero()
render_stage_skp()
render_stage_cycles()
render_stage_web()
print("[stickers] raw Cycles renders complete")
