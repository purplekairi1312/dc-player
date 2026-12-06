#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 purplekairi1312
"""Read the FTRV log: the BIOS's matrices and every vector it transformed."""
import struct, collections, sys
def read(path):
    d = open(path, "rb").read(); o = 0; mats = []; recs = []; cur = None
    while o < len(d):
        t = d[o:o+1]; o += 1
        if (t == b"M" and o + 68 > len(d)) or (t == b"V" and o + 40 > len(d)):
            break                       # the last record, cut off when the emulator quit
        if t == b"M":
            fr, = struct.unpack_from("<I", d, o); m = struct.unpack_from("<16f", d, o + 4); o += 68
            mats.append((fr, m)); cur = len(mats) - 1
        elif t == b"V":
            fr, pc = struct.unpack_from("<2I", d, o); vin = struct.unpack_from("<4f", d, o + 8); vout = struct.unpack_from("<4f", d, o + 24); o += 40
            recs.append((fr, pc, cur, vin, vout))
        else:
            raise ValueError("bad record at %d" % o)
    return mats, recs
if __name__ == "__main__":
    mats, recs = read(sys.argv[1])
    print("matrices", len(mats), "vectors", len(recs))
    byframe = collections.Counter(r[0] for r in recs); print("vectors per frame", dict(byframe))
    f0 = min(byframe)
    pcs = collections.Counter(r[1] for r in recs if r[0] == f0)
    print("FTRV call sites in frame %d:" % f0, [("%08x" % pc, n) for pc, n in pcs.most_common(12)])
    ms = collections.Counter(r[2] for r in recs if r[0] == f0)
    print("matrices used in frame %d: %d, biggest users %s" % (f0, len(ms), ms.most_common(8)))
    w = collections.Counter(round(r[3][3], 3) for r in recs if r[0] == f0)
    print("input w values:", w.most_common(5))
