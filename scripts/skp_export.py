"""Read a .skp and write plain arrays Blender can load: geometry.npz (faces and edges), scene.json and textures/.

Coordinates are metres, Z up, exactly as in SketchUp. Hidden entities and hidden tags are skipped.
Each component is read once however many copies it has. A model over TRIANGLES gets its dense components
simplified by scripts/simplify.mjs, and the parts too dense for a lightmap marked in `dense`, with their
connected piece in `shell`.
Usage: skp_export.py model.skp out_dir
"""
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

import numpy as np
from openskp import SkpFile
from openskp._core import triangulate_face_3d
from openskp._face_groups import _invert_3x3, face_uv_basis, reconstruct_loop_vertices
from openskp.transforms import multiply_matrices

INCH = 0.0254
IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
TRIANGLES = 900_000  # placed triangles a page can carry; below this nothing is simplified
SIMPLE = 300  # components that place fewer triangles than this, counting copies, are left exact
DENSE = 400  # triangles per square metre from which light per vertex beats a lightmap
STRIP = 0.03  # metres; a part made mostly of triangles narrower than this gets no texels of its own


def slug(text):
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:60] or "unnamed"


class Mesh:
    """Visible geometry of one component, in its own axes. Paint is a material id, 0 for unpainted."""

    def __init__(self, definition, hidden):
        edges = {i: (e.v1_id, e.v2_id) for i, e in definition.edges.items()}
        vertices = {i: (v.x, v.y, v.z) for i, v in definition.vertices.items()}
        row = {i: n for n, i in enumerate(vertices)}
        points = np.array(list(vertices.values()), float).reshape(-1, 3)
        corners, owner, normals, basis, paint = [], [], [], [], []
        ways = ([], [])  # inverse texture transform of each side, or None for the default projection
        self.failed = 0
        for face in definition.faces.values():
            if face.hidden or hidden(face):
                continue
            loops = [l for l in (reconstruct_loop_vertices(l, edges) for l in face.loops) if len(l) > 2]
            if not loops:
                continue
            if len(loops) == 1 and len(loops[0]) == 3:
                triangles = loops
            else:
                try:
                    triangles = triangulate_face_3d(vertices, loops, face.normal)
                except Exception:
                    self.failed += 1
                    continue
            for t in triangles:
                corners.append([row[v] for v in t])
                owner.append(len(normals))
            normals.append(face.normal)
            basis.append(face_uv_basis(face.normal))
            paint.append((face.material_id or 0, face.back_material_id or 0))
            for way, transform in zip(ways, (face.uv_transform, face.uv_transform_back)):
                way.append(None if transform is None else _invert_3x3(transform))
        owner = np.array(owner, int)
        local = points[np.array(corners, int).reshape(-1, 3)]
        normals, basis = np.array(normals, float).reshape(-1, 3), np.array(basis, float).reshape(-1, 2, 3)
        flat = np.einsum("tcx,tax->tca", local, basis[owner])
        self.uv = [self.project(flat, owner, way) for way in ways]
        turned = np.einsum("tx,tx->t", np.cross(local[:, 1] - local[:, 0], local[:, 2] - local[:, 0]), normals[owner]) < 0
        for a in (local, *self.uv):
            a[turned] = a[turned][:, ::-1]
        self.points = local * INCH
        self.face = owner
        self.paint = np.array(paint, np.int64).reshape(-1, 2)[owner]
        self.dense = np.zeros(len(local), bool)
        self.shell = np.zeros(len(local), int)
        shown = [(row[e.v1_id], row[e.v2_id]) for e in definition.edges.values()
                 if not (e.hidden or e.soft or e.smooth or hidden(e))]
        self.lines = points[np.array(shown, int).reshape(-1, 2)] * INCH

    @staticmethod
    def project(flat, owner, ways):
        """Texture position in inches: still to be divided by the size of the material that ends up on the face."""
        uv = flat.copy()
        custom = np.array([w is not None for w in ways], bool)
        if custom.any():
            inverse = np.zeros((len(ways), 3, 3))
            inverse[custom] = np.array([w for w in ways if w is not None], float).reshape(-1, 3, 3)
            pick = custom[owner]
            h = np.einsum("tci,tij->tcj", np.concatenate([flat[pick], np.ones((pick.sum(), 3, 1))], 2), inverse[owner[pick]])
            q = np.where(np.abs(h[..., 2:]) < 1e-12, 1.0, h[..., 2:])
            uv[pick] = h[..., :2] / q
        return uv


def welded(points, step):
    """Vertex number of each corner, equal for corners in the same spot."""
    return np.unique(np.round(points.reshape(-1, 3) / step).astype(np.int64), axis=0, return_inverse=True)[1].reshape(-1, 3)


def shells(corners):
    """Connected piece of each triangle."""
    label = np.arange(corners.max() + 1)
    while True:
        low = label[corners].min(1)
        after = label.copy()
        np.minimum.at(after, corners.ravel(), np.repeat(low, 3))
        after = after[after]
        if (after == label).all():
            return np.unique(label[corners[:, 0]], return_inverse=True)[1]
        label = after


def triangle_area(points):
    return np.linalg.norm(np.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0]), axis=1) / 2


def bends(points, spot):
    """Triangles that meet another at a soft angle, as on a rounded surface. Corners and flat joints do not count."""
    normal = np.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0])
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-20)
    spot = spot.reshape(-1, 3)
    edge = np.sort(np.stack([spot, np.roll(spot, -1, 1)], 2).reshape(-1, 2), axis=1)
    order = np.lexsort(edge.T)
    edge, owner = edge[order], np.repeat(np.arange(len(points)), 3)[order]
    same = np.flatnonzero((edge[1:] == edge[:-1]).all(1))
    a, b = owner[same], owner[same + 1]
    turn = np.abs(np.einsum("ex,ex->e", normal[a], normal[b]))  # faces may be wound either way
    soft = (turn > np.cos(np.radians(45))) & (turn < np.cos(np.radians(1)))
    result = np.zeros(len(points), bool)
    result[a[soft]] = result[b[soft]] = True
    return result


def lay_texture(points, faces, old_faces, old_uv):
    """Texture coordinates for the triangles left, whose corners are all corners of old triangles.

    SketchUp often maps each face on its own, so neighbours need not agree and simplifying them together
    smears the texture. Each triangle continues the mapping of an old one that lies under it.
    """
    if not len(faces):
        return np.zeros((0, 3, 4))
    # Every old triangle around every corner of the new ones.
    order = np.argsort(old_faces.ravel(), kind="stable")
    count = np.bincount(old_faces.ravel(), minlength=len(points))
    first = np.cumsum(count) - count
    many = count[faces.ravel()]
    corner = np.repeat(np.arange(faces.size), many)
    around = order[np.repeat(first[faces.ravel()] - (np.cumsum(many) - many), many) + np.arange(len(corner))]
    old, new = around // 3, corner // 3

    def direction(v):
        length = np.linalg.norm(v, axis=-1, keepdims=True)
        return v / np.maximum(length, 1e-20)

    was, now = points[old_faces], points[faces]
    normal = np.cross(was[:, 1] - was[:, 0], was[:, 2] - was[:, 0])
    longest = np.linalg.norm(was - np.roll(was, 1, 1), axis=2).max(1)
    shape = np.linalg.norm(normal, axis=1) / np.maximum(longest, 1e-20) ** 2  # 0 for a sliver
    facing = np.einsum("nx,nx->n", direction(normal)[old], direction(np.cross(now[:, 1] - now[:, 0], now[:, 2] - now[:, 0]))[new])
    at = points[faces.ravel()][corner]
    towards = np.einsum("nx,nx->n", direction(was.mean(1)[old] - at), direction(now.mean(1)[new] - at))
    score = np.abs(facing) + towards + np.minimum(shape[old], 0.2) * 5
    best = np.lexsort((score, new))[np.cumsum(np.bincount(new, minlength=len(faces))) - 1]
    under = old[best]

    # Continue its mapping to the new corners.
    a, b, c = was[under].transpose(1, 0, 2)
    u, v, w = b - a, c - a, now - a[:, None]
    uu, vv, uv = (np.einsum("tx,tx->t", p, q)[:, None] for p, q in ((u, u), (v, v), (u, v)))
    wu, wv = np.einsum("tcx,tx->tc", w, u), np.einsum("tcx,tx->tc", w, v)
    size = np.maximum(uu * vv - uv * uv, 1e-30)
    s, t = (vv * wu - uv * wv) / size, (uu * wv - uv * wu) / size
    base = old_uv[under]
    result = base[:, :1] + s[..., None] * (base[:, 1:2] - base[:, :1]) + t[..., None] * (base[:, 2:] - base[:, :1])

    # Where the old mapping is continuous, take its exact value so that neighbours meet.
    for side in (slice(0, 2), slice(2, 4)):  # front and back are measured in their own units
        flat, seen = result[..., side].reshape(-1, 2), old_uv[..., side].reshape(-1, 2)[around]
        far = np.abs(seen - flat[corner]).max(1)
        near = np.lexsort((far, corner))[np.cumsum(many) - many]
        reach = np.abs(result[..., side] - np.roll(result[..., side], 1, 1)).max((1, 2)).repeat(3)
        snap = far[near] < 0.2 * reach
        flat[snap] = seen[near][snap]
        result[..., side] = flat.reshape(-1, 3, 2)
    return result


def simplify(meshes, copies, scales, folder):
    """Reduce the dense components together, with the smallest error that fits the budget."""
    chosen = [k for k, m in meshes.items() if len(m.points) > 40 and len(m.points) * copies[k] > SIMPLE]
    fixed = sum(len(m.points) * copies[k] for k, m in meshes.items() if k not in set(chosen))
    parts, sources, blobs, offset = [], [], [], 0

    def store(array):
        nonlocal offset
        blobs.append(array.tobytes())
        offset += len(blobs[-1])
        return offset - len(blobs[-1])

    for key in chosen:
        mesh = meshes[key]
        spot = welded(mesh.points, 1e-5 / scales[key])
        paints, paint = np.unique(mesh.paint, axis=0, return_inverse=True)
        paint = paint.ravel()
        # Pieces with different paint are reduced apart: the vertices they share must not move.
        pairs = np.unique(np.stack([spot.ravel(), np.repeat(paint, 3)], 1), axis=0)
        shared = np.bincount(pairs[:, 0], minlength=spot.max() + 1) > 1
        for number, colours in enumerate(paints):
            mine = paint == number
            corner = mesh.points[mine].reshape(-1, 3)
            _, first, index = np.unique(np.round(corner / (1e-4 / scales[key])).astype(np.int64), axis=0, return_index=True, return_inverse=True)
            corner, index = corner[first], index.reshape(-1, 3)
            sources.append((index, np.concatenate([uv[mine] for uv in mesh.uv], 2)))
            parts.append({"mesh": key, "paint": colours.tolist(), "copies": copies[key], "scale": scales[key],
                          "vertices": len(corner), "triangles": int(mine.sum()),
                          "position": store(corner.astype("<f4")),
                          "index": store(index.astype("<u4")), "lock": store(shared[spot[mine].ravel()[first]].astype("u1").repeat(4))})
    (folder / "dense.bin").write_bytes(b"".join(blobs))
    (folder / "dense.json").write_text(json.dumps({"budget": TRIANGLES - fixed, "parts": parts}))
    subprocess.run(["node", str(Path(__file__).with_name("simplify.mjs")), str(folder)], check=True)
    result = json.loads((folder / "reduced.json").read_text())
    index = np.fromfile(folder / "reduced.bin", "<u4").reshape(-1, 3)
    raw = np.memmap(folder / "dense.bin", np.uint8, "r")
    pieces = {}
    for part, source, (start, count) in zip(parts, sources, result["parts"]):
        n, pick = part["vertices"], index[start:start + count]
        points = raw[part["position"]:part["position"] + n * 12].view("<f4").reshape(-1, 3).astype(float)
        uv = lay_texture(points, pick, *source)
        points = points[pick]
        pieces.setdefault(part["mesh"], []).append((points, uv[..., :2], uv[..., 2:], np.tile(part["paint"], (count, 1))))
    for key, found in pieces.items():
        mesh = meshes[key]
        mesh.points, front, back, mesh.paint = (np.concatenate(a) for a in zip(*found))
        mesh.uv = [front, back]
        mesh.face = np.arange(len(mesh.points))
    for name in ("dense.bin", "dense.json", "reduced.bin", "reduced.json"):
        (folder / name).unlink()


def main(source, out):
    out = Path(out)
    (out / "textures").mkdir(parents=True, exist_ok=True)
    # Reading a big file takes minutes: skip it when neither the file nor this step changed.
    seen = Path(source).stat()
    code = b"".join(Path(__file__).with_name(n).read_bytes() for n in ("skp_export.py", "simplify.mjs"))
    stamp = f"{Path(source).resolve()} {seen.st_size} {seen.st_mtime_ns} {hashlib.sha256(code).hexdigest()}"
    stamped = out / "export.stamp"
    if stamped.exists() and stamped.read_text() == stamp and (out / "geometry.npz").exists():
        print("[export] nothing changed since the last export")
        return
    stamped.unlink(missing_ok=True)
    for old in (out / "textures").iterdir():
        old.unlink()

    model = SkpFile.open(source).parse()
    hidden_tags = {l.name for l in model.layers if l.hidden}

    def tag_hidden(entity):
        name = getattr(entity, "layer_name", None)
        if not name:
            layer = model.layers_by_id.get(entity.layer)
            name = layer.name if layer else ""
        return name in hidden_tags

    meshes, copies, scales, placed = {}, {}, {}, []
    count = 0  # placements with something to show

    def walk(key, definition, matrix, inherited, path):
        nonlocal count
        if key not in meshes:
            meshes[key], copies[key], scales[key] = Mesh(definition, tag_hidden), 0, 0
        m = np.array(matrix, float).reshape(4, 4).T[:3]
        if len(meshes[key].points):
            count += 1
            copies[key] += 1
            scales[key] = max(scales[key], *np.linalg.norm(m[:, :3], axis=0))
        if len(meshes[key].points) or len(meshes[key].lines):
            placed.append((key, m, inherited, "/".join(path) or "loose"))
        for instance in definition.instances:
            child = model.definitions.get(instance.ref_idx)
            if child is None or instance.hidden or tag_hidden(instance):
                continue
            walk(instance.ref_idx, child, multiply_matrices(matrix, instance.matrix4x4),
                 instance.material_id if instance.material_id in model.materials_by_id else inherited,
                 path + [f"{instance.name or child.name}@{count}".replace("/", "|")])  # names may hold URLs

    walk(None, model.root, IDENTITY, 0, [])
    total = sum(len(m.points) * copies[k] for k, m in meshes.items())
    print(f"[export] {total} triangles placed, {sum(len(m.points) for m in meshes.values())} of them distinct, {len(placed)} placements")
    if total > TRIANGLES:
        simplify(meshes, copies, scales, out)
        for key, mesh in meshes.items():
            if not len(mesh.points):
                continue
            # Components can be drawn at any scale: measure them at the size they are placed.
            spot = welded(mesh.points, 1e-4 / scales[key])
            shell = shells(spot)
            each = triangle_area(mesh.points) * scales[key] ** 2
            longest = np.linalg.norm(mesh.points - np.roll(mesh.points, 1, 1), axis=2).max(1) * scales[key]
            size, area = np.bincount(shell), np.bincount(shell, each)
            strips = np.bincount(shell, each * (2 * each < STRIP * longest))
            # A pleated curtain or a cushion, not the edge of a board: their facets are smaller than a texel.
            curved = (size > 50) & ((strips > 0.5 * area) | (np.bincount(shell, bends(mesh.points, spot)) > 0.5 * size))
            mesh.dense, mesh.shell = ((size > DENSE * area) | curved)[shell], shell

    # Material ids of the file -> rows of scene.json, in order of appearance.
    materials, rows = [], {0: -1}

    def material_row(number):
        if number in rows:
            return rows[number]
        mat = model.materials_by_id.get(number)
        if mat is None:
            rows[number] = -1
            return -1
        texture = None
        if mat.texture and mat.texture.data:
            data = mat.texture.data
            ext = "png" if data[:4] == b"\x89PNG" else "jpg"
            name = f"{len(materials):02d}-{slug(mat.name)}.{ext}"
            (out / "textures" / name).write_bytes(data)
            texture = {"file": f"textures/{name}", "size": [mat.texture.width * INCH, mat.texture.height * INCH]}
        rows[number] = len(materials)
        materials.append({"name": mat.name, "color": [c / 255 for c in mat.color[:3]],
                          "alpha": mat.color[3] / 255 * mat.transparency, "texture": texture})
        return rows[number]

    tile = {}

    def tile_size(number):
        if number not in tile:
            mat = model.materials_by_id.get(number)
            tile[number] = (mat.texture.width, mat.texture.height) if mat and mat.texture else (1 / INCH, 1 / INCH)
        return tile[number]

    known = set(model.materials_by_id)
    columns = {k: [] for k in ("points", "uv", "back_uv", "front", "back", "object", "face", "dense", "shell", "lines")}
    names, faces, pieces = [], 0, 0
    for key, m, inherited, path in placed:
        mesh = meshes[key]
        turn, move = m[:, :3], m[:, 3] * INCH
        if len(mesh.lines):
            columns["lines"].append((mesh.lines @ turn.T + move).astype(np.float32))
        if not len(mesh.points):
            continue
        order = [2, 1, 0] if np.linalg.det(turn) < 0 else [0, 1, 2]
        columns["points"].append((mesh.points @ turn.T + move)[:, order])
        for side, (uv_name, name) in enumerate((("uv", "front"), ("back_uv", "back"))):
            used, slot = np.unique(mesh.paint[:, side], return_inverse=True)
            used = [n if n in known else inherited for n in used.tolist()]
            size = np.array([tile_size(n) for n in used])
            columns[uv_name].append((mesh.uv[side] / size[slot][:, None])[:, order].astype(np.float32))
            columns[name].append(np.array([material_row(n) for n in used])[slot])
        columns["object"].append(np.full(len(mesh.points), len(names)))
        columns["face"].append(mesh.face + faces)
        columns["dense"].append(mesh.dense)
        columns["shell"].append(mesh.shell + pieces)
        faces += mesh.face.max() + 1
        pieces += mesh.shell.max() + 1
        names.append(path)
    empty = {"lines": np.zeros((0, 2, 3))}
    columns = {k: np.concatenate(v) if v else empty.get(k, np.zeros(0)) for k, v in columns.items()}

    # How much surface each texture covers, and how large one repeat of it is, set the pixels it deserves.
    area = triangle_area(columns["points"])
    u, v = columns["uv"][:, 1] - columns["uv"][:, 0], columns["uv"][:, 2] - columns["uv"][:, 0]
    span = np.abs(u[:, 0] * v[:, 1] - u[:, 1] * v[:, 0]) / 2
    for row, material in enumerate(materials):
        mine = columns["front"] == row
        material["area"] = float(area[mine].sum())
        material["repeat"] = float(np.sqrt(area[mine].sum() / max(span[mine].sum(), 1e-9)))
    np.savez(out / "geometry.npz", **columns)
    camera = model.camera
    (out / "scene.json").write_text(json.dumps({
        "source": Path(source).name, "materials": materials, "objects": names,
        "camera": camera and {"eye": [c * INCH for c in camera.eye], "target": [c * INCH for c in camera.target], "fov": camera.fov},
    }, indent=1, ensure_ascii=False))
    stamped.write_text(stamp)
    dense = columns["dense"]
    print(f"[export] {len(area)} triangles ({dense.sum()} dense), {len(columns['lines'])} edges, {len(names)} objects, "
          f"{len(materials)} materials, {sum(m.failed * copies[k] for k, m in meshes.items())} faces failed")


if __name__ == "__main__":
    main(*sys.argv[1:3])
