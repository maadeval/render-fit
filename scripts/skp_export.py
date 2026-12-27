"""Read a .skp and write plain arrays Blender can load: geometry.npz (faces and edges), scene.json and textures/.

Coordinates are metres, Z up, exactly as in SketchUp. Hidden entities and hidden tags are skipped.
Usage: skp_export.py model.skp out_dir
"""
import json
import re
import sys
from pathlib import Path

import numpy as np
from openskp import SkpFile
from openskp._core import triangulate_face_3d
from openskp._face_groups import compute_face_uv, face_uv_basis, reconstruct_loop_vertices
from openskp.transforms import multiply_matrices, transform_point

INCH = 0.0254
IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]


def slug(text):
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-") or "unnamed"


def main(source, out):
    out = Path(out)
    (out / "textures").mkdir(parents=True, exist_ok=True)
    model = SkpFile.open(source).parse()
    hidden_tags = {l.name for l in model.layers if l.hidden}

    materials, material_index = [], {}

    def material_id(mat):
        if mat is None:
            return -1
        if mat.name not in material_index:
            texture = None
            if mat.texture and mat.texture.data:
                data = mat.texture.data
                ext = "png" if data[:4] == b"\x89PNG" else "jpg"
                name = f"{len(materials):02d}-{slug(mat.name)}.{ext}"
                (out / "textures" / name).write_bytes(data)
                texture = {"file": f"textures/{name}", "size": [mat.texture.width * INCH, mat.texture.height * INCH]}
            material_index[mat.name] = len(materials)
            materials.append({
                "name": mat.name,
                "color": [c / 255 for c in mat.color[:3]],
                "alpha": mat.color[3] / 255 * mat.transparency,
                "texture": texture,
            })
        return material_index[mat.name]

    def tag_hidden(entity):
        name = getattr(entity, "layer_name", None)
        if not name:
            layer = model.layers_by_id.get(entity.layer)
            name = layer.name if layer else ""
        return name in hidden_tags

    points, uvs, back_uvs, fronts, backs, objects, faces, lines = [], [], [], [], [], [], [], []
    face_count = 0
    names = []
    failed = 0

    def walk(definition, matrix, inherited, path):
        nonlocal failed, face_count
        edges = {i: (e.v1_id, e.v2_id) for i, e in definition.edges.items()}
        vertices = {i: (v.x, v.y, v.z) for i, v in definition.vertices.items()}
        m = np.array(matrix, float).reshape(4, 4).T[:3, :3]
        mirrored = np.linalg.det(m) < 0
        object_id = None
        for face in definition.faces.values():
            if face.hidden or tag_hidden(face):
                continue
            loops = [l for l in (reconstruct_loop_vertices(l, edges) for l in face.loops) if len(l) > 2]
            if not loops:
                continue
            try:
                triangles = triangulate_face_3d(vertices, loops, face.normal)
            except Exception:
                failed += 1
                continue
            if object_id is None:
                object_id = len(names)
                names.append("/".join(path) or "loose")
            front = model.materials_by_id.get(face.material_id) or inherited
            back = model.materials_by_id.get(face.back_material_id) or inherited
            xr, yr = face_uv_basis(face.normal)

            def uv(p, mat, transform):
                size = (mat.texture.width, mat.texture.height) if mat and mat.texture else (1 / INCH, 1 / INCH)
                return compute_face_uv(p, xr, yr, transform, *size)

            face_count += 1
            for tri in triangles:
                local = np.array([vertices[v] for v in tri])
                if np.dot(np.cross(local[1] - local[0], local[2] - local[0]), face.normal) < 0:
                    local = local[::-1]
                corners = local[::-1] if mirrored else local
                points.append([[c * INCH for c in transform_point(matrix, *p)] for p in corners])
                uvs.append([uv(p, front, face.uv_transform) for p in corners])
                back_uvs.append([uv(p, back, face.uv_transform_back) for p in corners])
                fronts.append(material_id(front))
                backs.append(material_id(back))
                objects.append(object_id)
                faces.append(face_count)
        for edge in definition.edges.values():
            if not (edge.hidden or edge.soft or edge.smooth or tag_hidden(edge)):
                lines.append([[c * INCH for c in transform_point(matrix, *vertices[v])] for v in (edge.v1_id, edge.v2_id)])
        for instance in definition.instances:
            child = model.definitions.get(instance.ref_idx)
            if child is None or instance.hidden or tag_hidden(instance):
                continue
            walk(child, multiply_matrices(matrix, instance.matrix4x4),
                 model.materials_by_id.get(instance.material_id) or inherited,
                 path + [f"{instance.name or child.name}@{len(names)}"])

    walk(model.root, IDENTITY, None, [])
    np.savez_compressed(out / "geometry.npz", points=np.array(points), uv=np.array(uvs), back_uv=np.array(back_uvs),
                        front=np.array(fronts), back=np.array(backs), object=np.array(objects), face=np.array(faces),
                        lines=np.array(lines).reshape(-1, 2, 3))
    camera = model.camera
    (out / "scene.json").write_text(json.dumps({
        "source": Path(source).name, "materials": materials, "objects": names,
        "camera": camera and {"eye": [c * INCH for c in camera.eye], "target": [c * INCH for c in camera.target], "fov": camera.fov},
    }, indent=1, ensure_ascii=False))
    print(f"{len(points)} triangles, {len(lines)} edges, {len(names)} objects, {len(materials)} materials, {failed} faces failed")


if __name__ == "__main__":
    main(*sys.argv[1:3])
