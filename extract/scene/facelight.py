#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 purplekairi1312
"""The disc's rainbow layers are lit per face by the BIOS: a directional light along the view
(found in its code: d = -(N . L), base = ambient + d * diffuse, offset = spec * (d * d) ^ n),
and drawn flat. This fits each layer's ambient, diffuse and spec from the recording and puts
them in the model, so the player can light the faces as the disc turns.
    facelight.py dumpdir first last model.json
"""
import collections, json, sys
import numpy as np
from scipy.optimize import least_squares
import dcsf

dumpdir, A, B, path = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
POWER = 130
m = json.load(open(path))
flat = {p["tex"] for p in m["polys"] if p["pcw"]["texture"] and not p["pcw"]["gouraud"]}
samples = collections.defaultdict(list)
for f in range(A, B, 7):
    s = dcsf.read("%s/%06d.bin" % (dumpdir, f))
    def cam(i):
        x, y, iw = s["verts"][i][:3]
        Z = 1 / iw
        return np.array([(x - 320) * Z / 4000, (y - 240) * Z / 4000, Z])
    for pi, first, count in s["sorted"]:
        p = s["polys"]["tr"][pi]
        if "%x" % p["tex"] not in flat or (p["pcw"] >> 1) & 1:
            continue
        for k in range(first, first + count, 3):
            a, b, c = s["idx"][k:k + 3]
            N = np.cross(cam(b) - cam(a), cam(c) - cam(a))
            if np.linalg.norm(N) < 1e-9:
                continue
            N /= np.linalg.norm(N)
            v = s["verts"][c]
            samples[("%x" % p["tex"], v[3][3])].append((max(0.0, abs(N[2])), v[3], v[4]))
out = {}
for (tex, alpha), lst in samples.items():
    if len(lst) < 50:
        continue
    d = np.array([x[0] for x in lst]); C = np.array([x[1][:3] for x in lst], float); O = np.array([x[2][0] for x in lst], float)
    A_ = np.c_[np.ones(len(d)), d]
    amb, dif = [], []
    for ch in range(3):
        c, *_ = np.linalg.lstsq(A_, C[:, ch], rcond=None); amb.append(c[0] / 255); dif.append(c[1] / 255)
    x = (d * d) ** POWER
    spec = float((x @ O) / (x @ x)) / 255
    out.setdefault(tex, {})[str(alpha)] = {"ambient": amb, "diffuse": dif, "spec": spec, "power": POWER}
    print("%s alpha %d: ambient %s diffuse %s spec %.4f (%d faces)" % (tex, alpha, np.round(amb, 4), np.round(dif, 4), spec, len(lst)))
m["faceLight"] = out
json.dump(m, open(path, "w"))
