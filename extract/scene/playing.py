#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 purplekairi1312
"""The play transition: the disc's angles (turn, tilt, spin) as the console swings it down.
    playing.py states.jsonl press_frame model.json
"""
import json, sys
import numpy as np
from scipy.spatial.transform import Rotation as Rot

states, press, path = sys.argv[1], int(sys.argv[2]), sys.argv[3]
F = {}
for l in open(states):
    r = json.loads(l)
    for k, v in r["o"].items():
        if k == "aa24971a62":
            F[r["f"]] = np.array(v[1]).reshape(3, 4)[:, :3]
U = 65536 / 360
ang = {f: Rot.from_matrix(F[f]).as_euler("YXZ", degrees=True) * U for f in range(press - 6, press + 25)}
turn = np.unwrap(np.radians([ang[f][0] / U for f in range(press, press + 18)])) * 180 / np.pi * U
tilt = [ang[f][1] for f in range(press, press + 18)]
spin = np.unwrap(np.radians([ang[f][2] / U for f in range(press, press + 25)])) * 180 / np.pi * U
m = json.load(open(path))
m["playing"] = {"turn": 32768, "tilt": 12288, "spinRate": -2048,
                "transition": {"frames": 17, "turnFraction": ((turn - turn[0]) / (turn[-1] - turn[0])).round(5).tolist(),
                               "tiltFraction": (np.array(tilt) / tilt[-1]).round(5).tolist(),
                               "spinSteps": np.diff(spin).round(1).tolist()[:20]}}
json.dump(m, open(path, "w"))
print("play transition saved")
