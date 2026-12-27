"""Print what a .skp holds, in metres, Z up: tags, scenes and the instance tree by size."""
import sys
from collections import defaultdict
from openskp import SkpFile
from openskp.transforms import multiply_matrices as mm, transform_point as tp

model = SkpFile.open(sys.argv[1]).parse()
depth_max = int(sys.argv[2]) if len(sys.argv) > 2 else 2
IN = 0.0254
hidden = {l.name: l.hidden for l in model.layers}
print("hidden tags:", [n for n, h in hidden.items() if h])
print("camera:", model.camera)
for p in model.pages:
    print("page:", p.name, "eye", [round(v * IN, 2) for v in p.eye], "target", [round(v * IN, 2) for v in p.target], "fov", p.fov, "hidden", len(p.hidden_layers))

def bounds(d, X):
    lo, hi, n = [1e9] * 3, [-1e9] * 3, 0
    for f in d.faces.values():
        if f.hidden: continue
        n += 1
        for loop in f.loops[:1]:
            for eid, _ in loop:
                e = d.edges.get(eid)
                if not e: continue
                for vid in (e.v1_id, e.v2_id):
                    v = d.vertices[vid]; w = tp(X, v.x, v.y, v.z)
                    for k in range(3):
                        lo[k] = min(lo[k], w[k] * IN); hi[k] = max(hi[k], w[k] * IN)
    for i in d.instances:
        c = model.definitions.get(i.ref_idx)
        if i.hidden or not c: continue
        l2, h2, n2 = bounds(c, mm(X, i.matrix4x4)); n += n2
        lo = [min(a, b) for a, b in zip(lo, l2)]; hi = [max(a, b) for a, b in zip(hi, h2)]
    return lo, hi, n

def show(d, X, depth):
    if d.faces: print("  " * depth + f"[loose faces {len(d.faces)}] tags", {f.layer_name for f in d.faces.values()})
    rows = []
    for i in d.instances:
        c = model.definitions.get(i.ref_idx)
        if not c: continue
        M = mm(X, i.matrix4x4); lo, hi, n = bounds(c, M); rows.append((n, i, c, M, lo, hi))
    for n, i, c, M, lo, hi in sorted(rows, key=lambda r: -r[0])[:40]:
        m = model.materials_by_id.get(i.material_id)
        print("  " * depth + f"{(i.name or c.name)!r} n={n} tag={i.layer_name if hasattr(i,'layer_name') else i.layer} {'HIDDEN' if i.hidden else ''} mat={m.name if m else None} "
              + " ".join(f"{a:.2f}..{b:.2f}" for a, b in zip(lo, hi)) if n else "  " * depth + f"{(i.name or c.name)!r} empty")
        if n and depth + 1 < depth_max: show(c, M, depth + 1)

I = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]
lo, hi, n = bounds(model.root, I)
print("world", [round(v, 2) for v in lo], [round(v, 2) for v in hi], "faces", n)
show(model.root, I, 0)
