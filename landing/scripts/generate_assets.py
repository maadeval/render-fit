#!/usr/bin/env python3
"""Generate the original 'Atelier Solar' demo space and bake it through render-fit's Cycles pipeline.

Runs:
1. Writes synthetic work/atelier/{geometry.npz, scene.json} + config atelier.json (no client .skp data).
2. Runs Blender headless with blender/build.py (Cycles lightmap + sunlight + HDR probes + GLBs + CAD drawing.bin).
3. Runs scripts/encode_lightmap.py and scripts/pack_web.mjs into landing/public/spaces/atelier/.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = ROOT / "landing" / "public" / "spaces" / "atelier"


def find_blender():
    if os.environ.get("BLENDER"):
        return os.environ["BLENDER"]
    mac = Path("/Applications/Blender.app/Contents/MacOS/Blender")
    if mac.exists():
        return str(mac)
    found = shutil.which("blender")
    if found:
        return found
    raise RuntimeError("Blender 5.3 not found; set BLENDER=/path/to/blender")


class Builder:
    def __init__(self):
        self.materials = []
        self.mat_index = {}
        self.objects = []
        self.points = []
        self.uvs = []
        self.fronts = []
        self.backs = []
        self.obj_ids = []
        self.faces = []
        self.shells = []
        self.lines = []
        self._face_id = 0
        self._shell_id = 0

    def material(self, name, color, alpha=1.0):
        if name in self.mat_index:
            return self.mat_index[name]
        idx = len(self.materials)
        self.mat_index[name] = idx
        self.materials.append({
            "name": name,
            "color": list(color),
            "alpha": float(alpha),
            "texture": None,
        })
        return idx

    def quad(self, obj_id, mat_id, p0, p1, p2, p3, back_mat=None):
        """Add one quad (ccw seen from outside) as two triangles sharing a face id."""
        p0, p1, p2, p3 = (np.asarray(p, float) for p in (p0, p1, p2, p3))
        u_axis = p1 - p0
        u_len = max(np.linalg.norm(u_axis), 1e-6)
        u_dir = u_axis / u_len
        normal = np.cross(u_axis, p3 - p0)
        n_len = np.linalg.norm(normal)
        if n_len < 1e-9:
            return
        v_dir = np.cross(normal / n_len, u_dir)

        def uv_of(pt):
            d = pt - p0
            return [float(d @ u_dir), float(d @ v_dir)]

        tris = [(p0, p1, p2), (p0, p2, p3)]
        t_uvs = [[uv_of(a), uv_of(b), uv_of(c)] for a, b, c in tris]
        b_mat = mat_id if back_mat is None else back_mat
        for tri, tuv in zip(tris, t_uvs):
            self.points.append(np.stack(tri))
            self.uvs.append(np.asarray(tuv, np.float32))
            self.fronts.append(mat_id)
            self.backs.append(b_mat)
            self.obj_ids.append(obj_id)
            self.faces.append(self._face_id)
            self.shells.append(self._shell_id)
        self._face_id += 1

    def box(self, obj_name, mat_id, x0, y0, z0, x1, y1, z1, skip=()):
        """Add an axis-aligned box with outward-facing normals (Z up)."""
        if obj_name in self.objects:
            obj_id = self.objects.index(obj_name)
        else:
            obj_id = len(self.objects)
            self.objects.append(obj_name)

        faces = {
            "bottom": ((x0, y1, z0), (x1, y1, z0), (x1, y0, z0), (x0, y0, z0)),
            "top": ((x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)),
            "south": ((x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1)),
            "north": ((x1, y1, z0), (x0, y1, z0), (x0, y1, z1), (x1, y1, z1)),
            "west": ((x0, y1, z0), (x0, y0, z0), (x0, y0, z1), (x0, y1, z1)),
            "east": ((x1, y0, z0), (x1, y1, z0), (x1, y1, z1), (x1, y0, z1)),
        }
        for side, corners in faces.items():
            if side not in skip:
                self.quad(obj_id, mat_id, *corners)
        self._shell_id += 1

    def line(self, a, b):
        self.lines.append([list(a), list(b)])

    def save(self, work_dir):
        work = Path(work_dir)
        (work / "textures").mkdir(parents=True, exist_ok=True)
        points = np.stack(self.points).astype(np.float64)
        uv = np.stack(self.uvs).astype(np.float32)
        front = np.asarray(self.fronts, np.int64)
        back = np.asarray(self.backs, np.int64)
        obj = np.asarray(self.obj_ids, np.int64)
        face = np.asarray(self.faces, np.int64)
        dense = np.zeros(len(points), dtype=bool)
        shell = np.asarray(self.shells, np.int64)
        lines = np.asarray(self.lines, np.float32) if self.lines else np.zeros((0, 2, 3), np.float32)

        area = np.linalg.norm(np.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0]), axis=1) / 2
        for idx, mat in enumerate(self.materials):
            mine = front == idx
            mat["area"] = float(area[mine].sum())
            mat["repeat"] = 1.0

        np.savez(
            work / "geometry.npz",
            points=points,
            uv=uv,
            back_uv=uv,
            front=front,
            back=back,
            object=obj,
            face=face,
            dense=dense,
            shell=shell,
            lines=lines,
        )
        (work / "scene.json").write_text(json.dumps({
            "source": "atelier-solar.skp",
            "materials": self.materials,
            "objects": self.objects,
            "camera": None,
        }, indent=1))


def build_atelier_geometry():
    b = Builder()
    plaster = b.material("lime_plaster", (0.94, 0.91, 0.86))
    travertine = b.material("travertine_floor", (0.84, 0.79, 0.72))
    terracotta = b.material("terracotta_patio", (0.77, 0.48, 0.34))
    oak = b.material("warm_oak", (0.63, 0.43, 0.27))
    bronze = b.material("dark_bronze", (0.18, 0.16, 0.15))
    brass = b.material("brushed_brass", (0.82, 0.65, 0.34))
    glass = b.material("clear_glass", (0.88, 0.94, 0.95), alpha=0.22)
    concrete = b.material("board_concrete", (0.73, 0.71, 0.68))
    cobalt = b.material("cobalt_ceramic", (0.16, 0.37, 0.78))
    clay_art = b.material("sculpted_clay", (0.85, 0.37, 0.20))
    foliage = b.material("olive_foliage", (0.34, 0.46, 0.28))
    maquette = b.material("paper_maquette", (0.98, 0.97, 0.94))

    # Floors: interior studio/gallery + flush courtyard terrace
    b.box("FloorStudio@1", travertine, -4.2, -3.2, -0.18, 4.2, 1.4, 0.0)
    b.box("FloorPatio@2", terracotta, -4.2, 1.4, -0.18, 4.2, 4.2, 0.0)

    # South back wall with warm gallery niche frame
    b.box("WallSouth@3", plaster, -4.2, -3.2, 0.0, 4.2, -2.96, 3.10)
    b.box("GalleryFrame@4", bronze, 1.95, -2.96, 1.05, 3.45, -2.90, 2.35)
    b.box("GalleryCanvas@5", maquette, 2.03, -2.90, 1.13, 3.37, -2.87, 2.27)
    b.box("GalleryAccent@6", cobalt, 2.22, -2.87, 1.32, 2.86, -2.85, 1.95)
    b.box("GallerySunDisc@7", clay_art, 2.92, -2.87, 1.58, 3.22, -2.85, 1.88)

    # West wall with wide sunlit window (y in [-1.8, 0.35], z in [0.9, 2.45])
    b.box("WallWestS@8", plaster, -4.2, -2.96, 0.0, -3.96, -1.8, 3.10)
    b.box("WallWestN@9", plaster, -4.2, 0.35, 0.0, -3.96, 1.4, 3.10)
    b.box("WallWestSill@10", plaster, -4.2, -1.8, 0.0, -3.96, 0.35, 0.90)
    b.box("WallWestHead@11", plaster, -4.2, -1.8, 2.45, -3.96, 0.35, 3.10)
    b.box("WestMullion@12", bronze, -4.12, -1.82, 0.88, -4.04, -1.76, 2.47)
    b.box("WestMullion2@13", bronze, -4.12, 0.31, 0.88, -4.04, 0.37, 2.47)
    b.box("WestGlass@14", glass, -4.10, -1.76, 0.90, -4.06, 0.31, 2.45)

    # East wall
    b.box("WallEast@15", plaster, 3.96, -2.96, 0.0, 4.2, 1.4, 3.10)

    # Interior divider wall between Studio (west) and Gallery (east), wide passage y in [-0.75, 1.18]
    b.box("DividerWall@16", plaster, 1.05, -2.96, 0.0, 1.27, -0.75, 3.10)
    b.box("DividerBeam@17", plaster, 1.05, -0.75, 2.55, 1.27, 1.18, 3.10)

    # North courtyard facade (y in [1.18, 1.42]) with picture window + hinged door + gallery slot window
    # Picture window x in [-3.1, -1.15], z in [0.85, 2.45]
    b.box("NorthLeftCol@18", plaster, -4.2, 1.18, 0.0, -3.1, 1.42, 3.10)
    b.box("NorthWinSill@19", plaster, -3.1, 1.18, 0.0, -1.15, 1.42, 0.85)
    b.box("NorthWinHead@20", plaster, -3.1, 1.18, 2.45, -1.15, 1.42, 3.10)
    b.box("NorthMidPier@21", plaster, -1.15, 1.18, 0.0, -0.60, 1.42, 3.10)
    b.box("NorthWinGlass@22", glass, -3.08, 1.28, 0.85, -1.17, 1.32, 2.45)

    # Doorway opening x in [-0.60, 0.45], z in [0.0, 2.26]
    b.box("NorthDoorHead@23", plaster, -0.60, 1.18, 2.26, 0.45, 1.42, 3.10)
    b.box("PuertaPatio@24/MarcoIzq@25", oak, -0.60, 1.17, 0.0, -0.56, 1.43, 2.26)
    b.box("PuertaPatio@24/MarcoDer@26", oak, 0.41, 1.17, 0.0, 0.45, 1.43, 2.26)
    b.box("PuertaPatio@24/Hoja@27", oak, -0.555, 1.27, 0.015, 0.405, 1.32, 2.23)
    b.box("PuertaPatio@24/Manija@28", brass, 0.25, 1.21, 0.98, 0.35, 1.38, 1.04)

    # East section of north wall with vertical sun-slot window x in [2.35, 2.85], z in [0.55, 2.45]
    b.box("NorthRightPier@29", plaster, 0.45, 1.18, 0.0, 2.35, 1.42, 3.10)
    b.box("NorthSlotSill@30", plaster, 2.35, 1.18, 0.0, 2.85, 1.42, 0.55)
    b.box("NorthSlotHead@31", plaster, 2.35, 1.18, 2.45, 2.85, 1.42, 3.10)
    b.box("NorthEastEnd@32", plaster, 2.85, 1.18, 0.0, 4.2, 1.42, 3.10)
    b.box("NorthSlotGlass@33", glass, 2.36, 1.28, 0.55, 2.84, 1.32, 2.45)

    # Roof with skylight opening x in [-2.55, -0.75], y in [-1.85, -0.45]
    b.box("RoofSouth@34", plaster, -4.35, -3.35, 3.10, 4.35, -1.85, 3.28)
    b.box("RoofNorth@35", plaster, -4.35, -0.45, 3.10, 4.35, 1.72, 3.28)
    b.box("RoofWest@36", plaster, -4.35, -1.85, 3.10, -2.55, -0.45, 3.28)
    b.box("RoofEast@37", plaster, -0.75, -1.85, 3.10, 4.35, -0.45, 3.28)
    b.box("SkylightLouver1@38", oak, -2.55, -1.42, 3.08, -0.75, -1.35, 3.30)
    b.box("SkylightLouver2@39", oak, -2.55, -0.95, 3.08, -0.75, -0.88, 3.30)
    b.box("SkylightGlass@40", glass, -2.54, -1.84, 3.29, -0.76, -0.46, 3.32)

    # Studio drafting table (x in [-2.65, -1.25], y in [-1.75, -0.85]) + architectural maquette
    b.box("TableTop@41", oak, -2.65, -1.75, 0.73, -1.25, -0.85, 0.78)
    for idx, (lx, ly) in enumerate(((-2.60, -1.70), (-1.30, -1.70), (-2.60, -0.90), (-1.30, -0.90))):
        b.box(f"TableLeg{idx}@42", oak, lx - 0.035, ly - 0.035, 0.0, lx + 0.035, ly + 0.035, 0.73)
    b.box("MaquetteBase@43", concrete, -2.25, -1.52, 0.78, -1.65, -1.08, 0.81)
    b.box("MaquetteTower@44", maquette, -2.18, -1.44, 0.81, -1.92, -1.18, 1.06)
    b.box("MaquetteWing@45", maquette, -1.92, -1.38, 0.81, -1.72, -1.16, 0.94)
    b.box("MaquetteRoof@46", clay_art, -2.16, -1.42, 1.06, -1.94, -1.20, 1.10)

    # Studio back shelving ledge along south wall
    b.box("StudioCredenza@47", oak, -3.55, -2.94, 0.0, -1.45, -2.52, 0.58)

    # Gallery exhibition plinth + geometric sculpture (leaves wide walking space around it)
    b.box("GalleryPlinth@48", concrete, 2.40, -1.85, 0.0, 3.02, -1.23, 0.88)
    b.box("SculptureBase@49", clay_art, 2.56, -1.69, 0.88, 2.86, -1.39, 1.26)
    b.box("SculptureCrown@50", brass, 2.63, -1.62, 1.26, 2.79, -1.46, 1.44)

    # Courtyard architectural bench & Mediterranean planter
    b.box("PatioBench@51", concrete, -3.95, 2.35, 0.0, -3.35, 3.85, 0.45)
    b.box("PatioWallLow@52", plaster, -4.2, 3.98, 0.0, -1.4, 4.2, 0.68)
    b.box("PlanterBox@53", concrete, 2.45, 2.65, 0.0, 3.95, 3.95, 0.55)
    b.box("OliveTrunk@54", oak, 3.12, 3.22, 0.55, 3.28, 3.38, 1.35)
    b.box("OliveCanopyA@55", foliage, 2.72, 2.85, 1.32, 3.68, 3.75, 2.02)
    b.box("OliveCanopyB@56", foliage, 2.92, 3.02, 2.02, 3.52, 3.58, 2.38)

    # CAD architectural extension lines outside bounds (drawings: true)
    z_line = 0.002
    for x in (-4.2, -0.60, 0.45, 1.16, 4.2):
        b.line((x, -5.6, z_line), (x, -3.65, z_line))
        b.line((x - 0.14, -5.2, z_line), (x + 0.14, -4.92, z_line))
        b.line((x, 4.55, z_line), (x, 6.2, z_line))
    b.line((-4.6, -5.06, z_line), (4.6, -5.06, z_line))
    for y in (-3.2, 1.30, 4.2):
        b.line((-6.6, y, z_line), (-4.65, y, z_line))
        b.line((4.65, y, z_line), (6.6, y, z_line))
    b.line((-6.1, -3.55, z_line), (-6.1, 4.55, z_line))
    # Architectural north compass cross at (+5.8, +5.4)
    cx, cy = 5.6, 5.3
    b.line((cx - 0.45, cy, z_line), (cx + 0.45, cy, z_line))
    b.line((cx, cy - 0.45, z_line), (cx, cy + 0.65, z_line))
    b.line((cx - 0.16, cy + 0.42, z_line), (cx, cy + 0.65, z_line))
    b.line((cx + 0.16, cy + 0.42, z_line), (cx, cy + 0.65, z_line))

    return b


def atelier_config():
    return {
        "title": "Atelier Solar",
        "source": "atelier-solar.skp",
        "bounds": {"min": [-4.5, -3.5, -0.35], "max": [4.5, 4.4, 3.55]},
        "drawings": True,
        "spawn": {"position": [-0.25, -0.15, 0.0], "look": [-1.85, -1.25, 0.9]},
        "stage": {
            "center": [0.0, 0.45],
            "radius": 12.5,
            "baked_radius": 6.4,
            "z": 0.0,
            "color": [0.93, 0.91, 0.88],
        },
        "character_height": 1.72,
        "places": [
            {
                "name": "Vista aérea",
                "position": [-0.15, 2.35, 0.0],
                "look": [-0.15, 0.2, 1.0],
                "target": [0.0, 0.15, 1.15],
                "distance": 10.6,
            },
            {
                "name": "Estudio",
                "position": [-0.30, -0.20, 0.0],
                "look": [-1.95, -1.30, 0.92],
            },
            {
                "name": "Galería",
                "position": [1.85, -0.20, 0.0],
                "look": [2.75, -1.95, 1.15],
            },
            {
                "name": "Patio",
                "position": [-0.08, 2.55, 0.0],
                "look": [-0.08, 0.60, 1.25],
            },
        ],
        "doors": [
            {"door": "PuertaPatio", "leaf": "Hoja", "handle": "Manija"},
        ],
        "lamps": [
            {"position": [-1.8, -2.1, 2.75], "power": 110, "color": [1.0, 0.88, 0.72]},
            {"position": [2.6, -1.4, 2.75], "power": 145, "color": [1.0, 0.84, 0.66]},
        ],
        "sun": {
            "azimuth": 56,
            "elevation": 42,
            "strength": 4.2,
            "color": [1.0, 0.95, 0.87],
            "angle": 1.2,
        },
        "sky": {
            "zenith": [0.42, 0.61, 0.88],
            "horizon": [0.92, 0.89, 0.84],
            "strength": 0.95,
        },
        "bake": {
            "size": 1024,
            "samples": 96,
            "probes": [
                [-0.5, -0.6, 1.45],
                [2.2, -0.8, 1.45],
                [-0.1, 2.5, 1.55],
            ],
        },
        "references": [],
        "materials": {
            "lime_plaster": {"roughness": 0.78},
            "travertine_floor": {"roughness": 0.52},
            "terracotta_patio": {"roughness": 0.65},
            "warm_oak": {"roughness": 0.46},
            "dark_bronze": {"roughness": 0.32, "metallic": 0.75},
            "brushed_brass": {"roughness": 0.24, "metallic": 0.88},
            "clear_glass": {"glass": True},
            "board_concrete": {"roughness": 0.72},
            "cobalt_ceramic": {"roughness": 0.28},
            "sculpted_clay": {"roughness": 0.58},
            "olive_foliage": {"roughness": 0.82},
            "paper_maquette": {"roughness": 0.68},
        },
    }


def main():
    blender = find_blender()
    python_exe = sys.executable
    with tempfile.TemporaryDirectory(prefix="rf-atelier-") as tmp:
        tmp_path = Path(tmp)
        work_dir = tmp_path / "work"
        stage_out = tmp_path / "out"
        work_dir.mkdir(parents=True)
        stage_out.mkdir(parents=True)

        builder = build_atelier_geometry()
        builder.save(work_dir)
        cfg_path = tmp_path / "atelier.json"
        cfg_path.write_text(json.dumps(atelier_config(), indent=2, ensure_ascii=False))

        print("[atelier] baking space in Blender Cycles...")
        subprocess.run(
            [
                blender,
                "-b",
                "--factory-startup",
                "--python-exit-code",
                "1",
                "-P",
                str(ROOT / "blender" / "build.py"),
                "--",
                str(cfg_path),
                str(work_dir),
                str(stage_out),
            ],
            check=True,
        )
        print("[atelier] encoding lightmaps...")
        subprocess.run(
            [python_exe, "-I", str(ROOT / "scripts" / "encode_lightmap.py"), str(work_dir), str(stage_out)],
            check=True,
        )
        print("[atelier] packing GLBs...")
        subprocess.run(
            ["node", str(ROOT / "scripts" / "pack_web.mjs"), str(stage_out)],
            check=True,
        )

        if OUT_DIR.exists():
            shutil.rmtree(OUT_DIR)
        OUT_DIR.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(stage_out, OUT_DIR)
        (OUT_DIR.parent / "index.json").write_text(
            json.dumps([{"name": "atelier", "title": "Atelier Solar"}], indent=2) + "\n"
        )
        total_bytes = sum(f.stat().st_size for f in OUT_DIR.rglob("*") if f.is_file())
        print(f"[atelier] ready in {OUT_DIR} ({total_bytes / 1e6:.2f} MB)")


if __name__ == "__main__":
    main()
