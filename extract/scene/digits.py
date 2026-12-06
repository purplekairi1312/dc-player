#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 purplekairi1312
"""The BIOS's own digit shapes for TRACK and TIME.

The digits are untextured triangles drawn straight in screen space. Every triangle in the
number rows is put in the cell its centre falls in; the seconds cell, read while the clock
counts from 00:00, gives the shapes of 0-9 in the order they appear. Each cell's position comes
from the glyph "0" seen in it. Output: glyphs (triangles relative to the cell's left edge, with
colours) and the cells' positions, added to the model.
    digits.py dumpdir first_playing_frame last_frame model.json
"""
import collections, json, sys
import dcsf

dumpdir, F0, F1, model_path = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
Y0, Y1 = 130, 186
CELLS = {"track0": (95, 135.5), "track1": (135.5, 172), "time0": (428, 465.5), "time1": (465.5, 498.5),
         "colon": (498.5, 509.5), "time2": (509.5, 542.5), "time3": (542.5, 580)}


def cell_tris(f):
    s = dcsf.read("%s/%06d.bin" % (dumpdir, f))
    out = collections.defaultdict(list)
    for pi, first, count in s["sorted"]:
        p = s["polys"]["tr"][pi]
        if p["tex"]:
            continue
        for k in range(first, first + count, 3):
            vs = [s["verts"][i] for i in s["idx"][k:k + 3]]
            cx = sum(v[0] for v in vs) / 3
            cy = sum(v[1] for v in vs) / 3
            if not (Y0 < cy < Y1):
                continue
            for name, (a, b) in CELLS.items():
                if a <= cx < b:
                    out[name].append((vs, p["tsp"], p["pcw"]))
    return out


def signature(tris, x0):
    return tuple(sorted(tuple(sorted((round(v[0] - x0, 1), round(v[1], 1)) for v in vs)) for vs, _, _ in tris))


glyphs, order = {}, []
for f in range(F0, F1, 6):
    c = cell_tris(f).get("time3", [])
    if not c:
        continue
    x0 = min(v[0] for vs, _, _ in c for v in vs)
    sig = signature(c, CELLS["time3"][0])
    if sig not in glyphs:
        glyphs[sig] = (c, CELLS["time3"][0], f)
        order.append(sig)
    if len(order) == 10:
        break
print("distinct seconds glyphs:", len(order), "first seen at frames", [glyphs[s][2] for s in order])

first = cell_tris(F0)                            # 00:00 on screen, track 01: every time cell shows 0
zero = glyphs[order[0]]
zx = min(v[0] for vs, _, _ in zero[0] for v in vs)
positions = {}
for name in ("time0", "time1", "time2", "time3", "track0"):
    c = first.get(name, [])
    if c:
        positions[name] = min(v[0] for vs, _, _ in c for v in vs) - zx      # shift of this cell's 0 against the seconds cell's 0
track1 = first.get("track1", [])
print("cell shifts against the seconds cell:", {k: round(v, 2) for k, v in positions.items()})

def pack(tris, shift):
    return [{"v": [[round(v[0] - shift, 3), round(v[1], 3), v[2]] for v in vs], "c": [list(v[3]) for v in vs],
             "f": [list(v[4]) for v in vs], "tsp": dcsf.tsp_fields(tsp), "pcw": dcsf.pcw_fields(pcw)} for vs, tsp, pcw in tris]

m = json.load(open(model_path))
m["digits"] = {"glyphs": [pack(glyphs[s][0], 0) for s in order],          # in the seconds cell's place
               "shift": {k: v for k, v in positions.items()},
               "colon": pack(first.get("colon", []), 0),
               "trackOne": pack(track1, 0), "cells": CELLS, "rows": [Y0, Y1]}
json.dump(m, open(model_path, "w"))
print("saved: %d glyphs, colon %d triangles" % (len(order), len(first.get("colon", []))))
