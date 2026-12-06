#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 purplekairi1312
"""Summarise a long FTRV log frame by frame: which objects the BIOS drew and with what matrix.

Streams the log once and writes one JSON line per frame:
  {"f": frame, "o": {key: [npoints, [12 matrix values], first_point]}}
so the states (playing, lit buttons, presses, digits) can be studied without re-reading 1 GB.
    states.py ftrv.bin out.jsonl
"""
import hashlib, json, struct, sys
import numpy as np

src, dst = sys.argv[1], sys.argv[2]
out = open(dst, "w")
cur_frame, mats_now, groups = None, None, {}
matrices = {}


def flush():
    if cur_frame is None:
        return
    o = {}
    seen = {}
    for mi, pts in groups.items():
        arr = np.round(np.array(pts), 3)
        key = hashlib.sha1(arr.tobytes()).hexdigest()[:10]
        seen[key] = seen.get(key, 0) + 1
        if seen[key] > 1:
            key += "-%d" % seen[key]
        M = matrices[mi]
        o[key] = [len(pts), [round(x, 5) for x in (M[0], M[4], M[8], M[12], M[1], M[5], M[9], M[13], M[2], M[6], M[10], M[14])],
                  [float(v) for v in arr[0]]]
    out.write(json.dumps({"f": cur_frame, "o": o}) + "\n")


with open(src, "rb") as f:
    data = f.read()
o, n, mi_now = 0, len(data), None
while o < n:
    t = data[o:o + 1]
    o += 1
    if t == b"M":
        if o + 68 > n:
            break
        fr, = struct.unpack_from("<I", data, o)
        m = struct.unpack_from("<16f", data, o + 4)
        o += 68
        mi_now = len(matrices)
        matrices[mi_now] = m
    elif t == b"V":
        if o + 40 > n:
            break
        fr, pc = struct.unpack_from("<2I", data, o)
        vin = struct.unpack_from("<4f", data, o + 8)
        o += 40
        if fr != cur_frame:
            flush()
            cur_frame, groups = fr, {}
        if abs(vin[3] - 1) < 1e-6:
            groups.setdefault(mi_now, []).append(vin[:3])
    else:
        raise ValueError("bad record at %d" % o)
flush()
out.close()
print("done")
