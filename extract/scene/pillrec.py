#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 purplekairi1312
"""Record the buttons as the console draws them, in 3D.

Every button is a pill (72 points) and an icon (4 points), each with its own matrix; all five share
the meshes and differ only in their place (x). The lit button rocks on a global 30-frame clock.
For one lit button (30 frames, one per phase) and one unlit button, every drawn triangle is linked
to its object's points through the FTRV log, and kept with its colours, uv and polygon settings.
The renderer can then draw any button lit or unlit at its own place: lighting and reflections
depend only on the rotation, which is the same for every button.

    pillrec.py ftrv.bin dumpdir lit_x unlit_x first_lit_frame model.json
"""
import collections, json, struct, sys
import numpy as np
import dcsf

log, dumpdir = sys.argv[1], sys.argv[2]
LIT_X, UNLIT_X, F0, MODEL = float(sys.argv[3]), float(sys.argv[4]), int(sys.argv[5]), sys.argv[6]
FRAMES = list(range(F0, F0 + 30))
OFF = -1                                     # log frames run one behind the screen
want = {f + OFF for f in FRAMES} | {1990 + OFF}

data = open(log, "rb").read()
o, n, mats, cur = 0, len(data), [], None
pts = collections.defaultdict(lambda: collections.defaultdict(list))   # log frame -> matrix -> [(in, out)]
last = max(want)
while o < n:
    t = data[o:o + 1]; o += 1
    if t == b"M":
        fr, = struct.unpack_from("<I", data, o); m = struct.unpack_from("<16f", data, o + 4); o += 68
        mats.append(np.array(m).reshape(4, 4).T); cur = len(mats) - 1
    else:
        fr, pc = struct.unpack_from("<2I", data, o)
        vin = struct.unpack_from("<4f", data, o + 8); vout = struct.unpack_from("<4f", data, o + 24); o += 40
        if fr > last:
            break
        if fr in want and pc == 0x8c0d47d2 and abs(vin[3] - 1) < 1e-6:
            pts[fr][cur].append((vin[:3], vout[:3]))


def button(fr, x):
    """The pill and icon matrices of the button at x: {"pill"|"icon": (matrix, [(in, out)])}."""
    out = {}
    for mi, lst in pts[fr].items():
        M = mats[mi]
        if abs(M[0, 3] - x) < 0.05 and abs(M[1, 3] - 14.84) < 0.05:
            name = {72: "pill", 4: "icon"}.get(len(lst))
            if name:
                out[name] = (M, lst)
    return out


def record(f, x):
    b = button(f + OFF, x)
    s = dcsf.read("%s/%06d.bin" % (dumpdir, f))
    P, owner = [], []
    for name, (M, lst) in b.items():
        for i, (vin, vout) in enumerate(lst):
            X, Y, Z = vout
            P.append((320 + 4000 * X / Z, 240 + 4000 * Y / Z, 1 / Z)); owner.append((name, i))
    P = np.array(P)
    link = {}
    for j, v in enumerate(s["verts"]):
        if v[1] < 370:
            continue
        d = np.abs(P[:, 0] - v[0]) + np.abs(P[:, 1] - v[1])
        k = int(d.argmin())
        if d[k] < 0.05 and abs(P[k, 2] - v[2]) < 1e-4 * v[2]:
            link[j] = owner[k]
    tris = []
    def add(lst, p, ids):
        if len(set(ids)) < 3 or not all(i in link for i in ids):
            return
        objs = {link[i][0] for i in ids}
        if len(objs) != 1:
            return
        tris.append({"obj": objs.pop(), "list": lst, "tex": "%x" % p["tex"] if p["tex"] else "",
                     "tsp": dcsf.tsp_fields(p["tsp"]), "pcw": dcsf.pcw_fields(p["pcw"]), "isp": dcsf.isp_fields(p["isp"]),
                     "v": [{"i": link[i][1], "c": list(s["verts"][i][3]), "f": list(s["verts"][i][4]),
                            "uv": [s["verts"][i][5], s["verts"][i][6]]} for i in ids]})
    for lst in ("op", "pt"):
        for p in s["polys"][lst]:
            ids = s["idx"][p["first"]:p["first"] + p["count"]]
            for k in range(2, len(ids)):
                add(lst, p, ids[k - 2:k + 1])
    for pi, first, count in s["sorted"]:
        add("tr", s["polys"]["tr"][pi], s["idx"][first:first + 3] if count == 3 else None) if False else None
        for k in range(first, first + count, 3):
            add("tr", s["polys"]["tr"][pi], s["idx"][k:k + 3])
    pose = {name: np.round(M, 6).tolist() for name, (M, lst) in b.items()}
    points = {name: [list(map(float, vin)) for vin, vout in lst] for name, (M, lst) in b.items()}
    return tris, pose, points


lit = []
for f in FRAMES:
    tris, pose, points = record(f, LIT_X)
    lit.append({"phase": (f + OFF) % 30, "tris": tris, "pose": pose})
    print("lit frame %d (phase %d): %d triangles (%s)" % (f, (f + OFF) % 30, len(tris),
          dict(collections.Counter(t["obj"] for t in tris))))
unlit_tris, unlit_pose, points = record(F0, UNLIT_X)
print("unlit: %d triangles (%s)" % (len(unlit_tris), dict(collections.Counter(t["obj"] for t in unlit_tris))))

# each button's own icon texture (the icons share one quad and differ only in their picture)
icons = {}
XS = {"prev": -11.95, "stop": -4.02, "play": 3.91, "next": 11.84, "repeat": 19.77}
for name, x in XS.items():
    for f in (F0, 1990):
        tr, pose_, pts_ = record(f, x)
        t = [t for t in tr if t["obj"] == "icon"]
        if t:
            icons[name] = {"tex": t[0]["tex"], "tsp": t[0]["tsp"]}
            break
print("icons:", {k: v["tex"] for k, v in icons.items()})

m = json.load(open(MODEL))
m["buttons"] = {"points": points, "litX": LIT_X, "unlitX": UNLIT_X, "lit": sorted(lit, key=lambda e: e["phase"]),
                "unlit": {"tris": unlit_tris, "pose": unlit_pose},
                "order": ["prev", "stop", "play", "next", "repeat"], "icons": icons, "x": [-11.95, -4.02, 3.91, 11.84, 19.77]}
json.dump(m, open(MODEL, "w"))
print("saved")
