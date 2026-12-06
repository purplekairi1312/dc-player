#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 purplekairi1312
"""Build the CD player's 3D model from the BIOS's own data.

The FTRV log gives each object's object-space points and its matrix every frame; the scene dumps
give what was drawn. Every drawn vertex is linked to the object point that projects onto it
(x = 320 + 4000 X/Z, y = 240 + 4000 Y/Z, 1/w = 1/Z). Each object gets its motion rule, fitted to
all its matrices and rounded to the BIOS's angle units (65536 to a turn):

    R(t) = Rot(camAxis, camRate * t) . R(t0) . Rot(objAxis, objRate * t),  t in frames from t0

    model.py ftrv.bin dumpdir out.json frame [frame ...]
The first frame is the model's time 0; later frames add objects that frame shows and earlier
ones did not (like the disc's other side).
"""
import collections, hashlib, json, sys
import numpy as np
from scipy.optimize import least_squares
from scipy.spatial.transform import Rotation as Rot
import dcsf, ftrv

F_PROJ = 4000.0
UNIT = 360.0 / 65536
args = sys.argv[1:]
UNTIL = None
if "--until" in args:
    k = args.index("--until"); UNTIL = int(args[k + 1]); del args[k:k + 2]
log, dumpdir, out = args[0], args[1], args[2]
REFS = [int(a) for a in args[3:]]
mats, recs = ftrv.read(log)
if UNTIL is not None:
    recs = [r for r in recs if r[0] <= UNTIL]     # only the standing disc: before play is pressed

byframe = collections.defaultdict(lambda: collections.defaultdict(list))
normals_of = collections.defaultdict(lambda: collections.defaultdict(dict))   # frame -> matrix -> {point index: normal}
for k, (fr, pc, mi, vin, vout) in enumerate(recs):
    if abs(vin[3] - 1) < 1e-6:
        byframe[fr][mi].append(vin[:3])
        nxt = recs[k + 1] if k + 1 < len(recs) else None
        if nxt and abs(nxt[3][3]) < 1e-6 and nxt[2] == mi and nxt[0] == fr:
            normals_of[fr][mi][len(byframe[fr][mi]) - 1] = nxt[3][:3]
objects = collections.defaultdict(dict)          # key -> {frame: (matrix, points)}
normals = {}                                     # key -> [normal or None per point]
for fr, groups in byframe.items():
    seen = collections.Counter()
    for mi, pts in groups.items():
        key = hashlib.sha1(np.round(np.array(pts), 3).tobytes()).hexdigest()[:10]
        seen[key] += 1
        if seen[key] > 1:
            key += "-%d" % seen[key]        # the same mesh drawn again (the five pills, the icons): its own object
        objects[key][fr] = (np.array(mats[mi][1]).reshape(4, 4).T, np.array(pts))
        if key not in normals and normals_of[fr][mi]:
            normals[key] = [list(normals_of[fr][mi][i]) if i in normals_of[fr][mi] else None for i in range(len(pts))]


# ---- motion rules
def unit(th, ph):
    return np.array([np.sin(th) * np.cos(ph), np.sin(th) * np.sin(ph), np.cos(th)])


def angles(v):
    v = np.array(v, float) / np.linalg.norm(v)
    return np.arccos(np.clip(v[2], -1, 1)), np.arctan2(v[1], v[0])


def rot(axis, deg):
    return Rot.from_rotvec(np.array(axis) * np.radians(deg)).as_matrix()


def rule_matrix(rule, R0, t):
    return rot(rule["camAxis"], rule["camRate"] * UNIT * t) @ R0 @ rot(rule["objAxis"], rule["objRate"] * UNIT * t)


RULES_CACHE = "rules-cache.json"
try:
    _cache = json.load(open(RULES_CACHE))
except (OSError, ValueError):
    _cache = {}


def fit_rule(key, t0):
    ck = "%s@%d" % (key, t0)
    if ck in _cache:
        return _cache[ck]
    r = _fit_rule(key, t0)
    _cache[ck] = r
    json.dump(_cache, open(RULES_CACHE, "w"))
    return r


def _fit_rule(key, t0):
    frs = objects[key]
    fs = [f for f in sorted(frs) if f >= t0]
    if len(fs) < 20:
        return None
    R0 = frs[t0][0][:3, :3]
    static = {"camAxis": [0, 1, 0], "camRate": 0, "objAxis": [0, 0, 1], "objRate": 0, "err": 0.0}
    if max(np.abs(frs[f][0][:3, :3] - R0).max() for f in fs) < 1e-5:
        return static
    sample = fs[::4]

    def m(p, t):
        return rot(unit(p[0], p[1]), p[2] * t) @ R0 @ rot(unit(p[3], p[4]), p[5] * t)

    def res(p):
        return np.concatenate([(m(p, f - t0) - frs[f][0][:3, :3]).ravel() for f in sample])

    best = None
    for uv in ((0, 1, 0), (0, -0.976, 0.22), (1, 0, 0), (0, 0, 1)):
        for wv in ((0, 0, 1), (0, 1, 0), (1, 0, 0)):
            for a, b in ((0, 5), (-1.5, 5.5), (0.2, 0), (0, -0.2), (2, -2)):
                th, ph = angles(uv)
                th2, ph2 = angles(wv)
                r = least_squares(res, [th, ph, a, th2, ph2, b], method="lm", max_nfev=300)
                if best is None or r.cost < best.cost:
                    best = r
    p = best.x
    rule = {"camAxis": np.round(unit(p[0], p[1]), 6).tolist(), "camRate": round(p[2] / UNIT),
            "objAxis": np.round(unit(p[3], p[4]), 6).tolist(), "objRate": round(p[5] / UNIT)}
    err = max(np.abs(rule_matrix(rule, R0, f - t0) - frs[f][0][:3, :3]).max() for f in fs)
    rule["err"] = float(err)
    if err > 1e-3:
        rule["varies"] = True          # not one constant rule (e.g. a state change): handled elsewhere
    return rule


# ---- linking drawn vertices to object points (the log's frames run one behind the screen)
OFF = -1


def link_table(ref):
    P, owner = [], []
    for key, frs in objects.items():
        if ref + OFF not in frs:
            continue
        M, pts = frs[ref + OFF]
        cam = pts @ M[:3, :3].T + M[:3, 3]
        for i, (X, Y, Z) in enumerate(cam):
            if Z > 0:
                P.append((320 + F_PROJ * X / Z, 240 + F_PROJ * Y / Z, 1 / Z))
                owner.append((key, i))
    return np.array(P), owner


turning_keys = {}
for ref in REFS:
    for key, frs in objects.items():
        if ref + OFF in frs and key not in turning_keys and len(frs) >= 20:
            r = fit_rule(key, min(f for f in frs if f >= REFS[0] + OFF))
            if r and not r.get("varies") and r["camRate"]:
                turning_keys[key] = r
print("turning parts:", sorted(turning_keys))

model = {"focal": F_PROJ, "unit": "1/65536 turn per frame", "objects": {}, "polys": []}
have = set()                                 # objects already in the model
for ref in REFS:
    scene = dcsf.read("%s/%06d.bin" % (dumpdir, ref))
    P, owner = link_table(ref)
    SV = np.array([v[:3] for v in scene["verts"]])
    link = []
    for v in SV:
        d = np.abs(P[:, 0] - v[0]) + np.abs(P[:, 1] - v[1])
        j = int(d.argmin())
        link.append(owner[j] if d[j] < 0.05 and abs(P[j, 2] - v[2]) < 1e-4 * v[2] else None)
    sorted_tris = collections.defaultdict(list)
    for pi, first, count in scene["sorted"]:
        for k in range(first, first + count, 3):
            sorted_tris[pi].append(tuple(scene["idx"][k:k + 3]))
    added = 0
    for listname in ("op", "pt", "tr"):
        for n, p in enumerate(scene["polys"][listname]):
            if listname == "tr" and scene["sorted"]:
                tris = sorted_tris.get(n, [])
            else:
                ids = scene["idx"][p["first"]:p["first"] + p["count"]]
                tris = [tuple(ids[k - 2:k + 1]) for k in range(2, len(ids))]
            tris = [t for t in tris if len(set(t)) == 3]
            tris.sort(key=max)                   # the order the BIOS sent them (strip order): Flycast keeps it for ties
            if not tris:
                continue
            keys = {link[i][0] for t in tris for i in t if link[i]}
            turning = {k for k in keys if k in turning_keys}
            if ref != REFS[0] and not turning:
                continue                     # only the turning parts differ between frames
            local, verts = {}, []
            for t in tris:
                for i in t:
                    if i in local:
                        continue
                    local[i] = len(verts)
                    v = scene["verts"][i]
                    l = link[i] if not (listname == "op" and n == 0) else None
                    env = 0
                    if l and l[0] in normals and normals[l[0]][l[1]] is not None:
                        Mr = objects[l[0]][ref + OFF][0][:3, :3]
                        nc = Mr @ np.array(normals[l[0]][l[1]])
                        if abs(0.5 * nc[0] + 0.5 - v[5]) < 1e-3 and abs(0.5 * nc[1] + 0.5 - v[6]) < 1e-3:
                            env = 1
                    verts.append({"env": env, "o": l[0] if l else None, "i": int(l[1]) if l else None,
                                  "s": [round(v[0], 3), round(v[1], 3), v[2]],
                                  "uv": [v[5], v[6]], "c": list(v[3]), "f": list(v[4])})
            faces = []
            for t in tris:
                a, b, c = (scene["verts"][i] for i in t)
                faces.append(1 if (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0 else -1)
            sides = {}
            for k in turning:
                M = objects[k][ref + OFF][0]
                n = np.array(turning_keys[k]["objAxis"])
                w = M[:3, :3] @ n
                sides[k] = 1 if -(w @ M[:3, 3]) > 0 else -1
            model["polys"].append({"sides": sides, "list": listname, "tex": "%x" % p["tex"] if p["tex"] else "",
                                   "tsp": dcsf.tsp_fields(p["tsp"]), "pcw": dcsf.pcw_fields(p["pcw"]),
                                   "isp": dcsf.isp_fields(p["isp"]), "v": verts,
                                   "tris": [[local[i] for i in t] for t in tris], "facing": faces,
                                   "fromFrame": ref})
            added += 1
            for v in verts:
                key = v["o"]
                if key and key not in model["objects"]:
                    t0 = ref + OFF
                    M, pts = objects[key][t0]
                    model["objects"][key] = {"normals": normals.get(key), "points": np.round(pts, 5).tolist(), "matrix": np.round(M, 7).tolist(),
                                             "t0": t0 - (REFS[0] + OFF), "rule": fit_rule(key, t0)}
            have |= keys
    print("frame %d: %d polygons added, %d of %d vertices linked" % (ref, added, sum(1 for l in link if l), len(link)))

json.dump(model, open(out, "w"))
for key, o in sorted(model["objects"].items(), key=lambda kv: -len(kv[1]["points"])):
    r = o["rule"]
    print("  %s %4d pts t0=%+d  %s" % (key, len(o["points"]), o["t0"],
          "no rule" if not r else ("VARIES" if r.get("varies") else
          "cam %s %+d, own %s %+d (err %.0e)" % (r["camAxis"], r["camRate"], r["objAxis"], r["objRate"], r["err"]))))
