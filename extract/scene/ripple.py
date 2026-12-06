#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 purplekairi1312
"""The cloud plane's ripple, as the BIOS computes it: a 13x13 grid whose height is

    z = 0.2 * cos(10000 * r - 250 * t + phase)     (angles in 1/65536 of a turn, r = distance)

Fits the phase at the model's time 0 and marks the plane's objects in the model as rippling.
    ripple.py ftrv.bin model.json first_ref_frame
"""
import collections, json, sys
import numpy as np
from scipy.optimize import least_squares
import ftrv

args = sys.argv[1:]
UNTIL = None
if "--until" in args:
    k = args.index("--until"); UNTIL = int(args[k + 1]); del args[k:k + 2]
log, path, ref = args[0], args[1], int(args[2])
T0 = ref - 1                                   # the model's time 0 in log frames
U = 2 * np.pi / 65536
mats, recs = ftrv.read(log)
byframe = collections.defaultdict(lambda: collections.defaultdict(list))
for fr, pc, mi, vin, vout in recs:
    if UNTIL is not None and fr > UNTIL:
        continue
    if abs(vin[3] - 1) < 1e-6:
        byframe[fr][mi].append(vin[:3])
F, X, Y, Z = [], [], [], []
for fr, g in byframe.items():
    for mi, pts in g.items():
        if len(pts) == 169:
            for x, y, z in pts:
                F.append(fr - T0); X.append(x); Y.append(y); Z.append(z)
F, X, Y, Z = map(np.array, (F, X, Y, Z))
R = np.hypot(X, Y)
fit = least_squares(lambda p: 0.2 * np.cos(10000 * U * R - 250 * U * F + p[0]) - Z, [0.0])
phase = float(fit.x[0] % (2 * np.pi))
err = float(np.abs(0.2 * np.cos(10000 * U * R - 250 * U * F + phase) - Z).max())
print("phase at time 0: %.5f rad, max error %.4f over %d points" % (phase, err, len(Z)))

m = json.load(open(path))
n = 0
for key, o in m["objects"].items():
    if len(o["points"]) == 169 and (not o["rule"] or o["rule"].get("varies")):
        o["rule"] = {"camAxis": [0, 1, 0], "camRate": 0, "objAxis": [0, 0, 1], "objRate": 0, "err": 0.0,
                     "ripple": {"amp": 0.2, "k": 10000, "w": 250, "phase": phase - 250 * U * o["t0"]}}
        n += 1
json.dump(m, open(path, "w"))
print("rippling objects:", n)
