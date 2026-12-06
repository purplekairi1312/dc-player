#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 purplekairi1312
"""Record a static part of the screen exactly as the console drew it (e.g. the repeat light).

Takes every drawn triangle whose vertices all belong to objects placed at (x, y) in camera space
(found through the FTRV log), and stores it in screen space with its colours, uv and settings.
    overlay.py ftrv.bin dumpdir frame x y name model.json
"""
import json, struct, sys
import numpy as np
import dcsf

log, dumpdir, F, X0, Y0, NAME, MODEL = sys.argv[1], sys.argv[2], int(sys.argv[3]), float(sys.argv[4]), float(sys.argv[5]), sys.argv[6], sys.argv[7]
data = open(log, "rb").read()
o, n, cur, P = 0, len(data), None, []
want = F - 1
while o < n:
    t = data[o:o + 1]; o += 1
    if t == b"M":
        fr, = struct.unpack_from("<I", data, o); m = np.array(struct.unpack_from("<16f", data, o + 4)).reshape(4, 4).T; o += 68
        cur = m
    else:
        fr, pc = struct.unpack_from("<2I", data, o); vin = struct.unpack_from("<4f", data, o + 8); vout = struct.unpack_from("<4f", data, o + 24); o += 40
        if fr > want: break
        if fr == want and pc == 0x8c0d47d2 and abs(vin[3] - 1) < 1e-6 and abs(cur[0, 3] - X0) < 0.1 and abs(cur[1, 3] - Y0) < 0.1:
            x, y, z = vout[:3]; P.append((320 + 4000 * x / z, 240 + 4000 * y / z, 1 / z))
P = np.array(P)
s = dcsf.read("%s/%06d.bin" % (dumpdir, F))
mine = set()
for j, v in enumerate(s["verts"]):
    d = np.abs(P[:, 0] - v[0]) + np.abs(P[:, 1] - v[1])
    if d.min() < 0.05: mine.add(j)
tris = []
def add(lst, p, ids):
    if len(set(ids)) == 3 and all(i in mine for i in ids):
        tris.append({"list": lst, "tex": "%x" % p["tex"] if p["tex"] else "", "tsp": dcsf.tsp_fields(p["tsp"]), "pcw": dcsf.pcw_fields(p["pcw"]),
                     "v": [[s["verts"][i][0], s["verts"][i][1], s["verts"][i][2]] for i in ids],
                     "c": [list(s["verts"][i][3]) for i in ids], "f": [list(s["verts"][i][4]) for i in ids],
                     "uv": [[s["verts"][i][5], s["verts"][i][6]] for i in ids]})
for lst in ("op", "pt"):
    for p in s["polys"][lst]:
        ids = s["idx"][p["first"]:p["first"] + p["count"]]
        for k in range(2, len(ids)): add(lst, p, ids[k - 2:k + 1])
for pi, first, count in s["sorted"]:
    for k in range(first, first + count, 3): add("tr", s["polys"]["tr"][pi], s["idx"][k:k + 3])
m = json.load(open(MODEL))
m.setdefault("overlays", {})[NAME] = tris
json.dump(m, open(MODEL, "w"))
print("%s: %d points, %d triangles" % (NAME, len(P), len(tris)))
