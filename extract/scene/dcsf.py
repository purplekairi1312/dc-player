#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 purplekairi1312
"""Read the scene dumps written by the modified Flycast (FLYCAST_SCENE_DUMP).

One file per frame: the PowerVR scene the BIOS sent for that frame. See the
format at sceneDump() in the Flycast patch (extract/flycast-dc-player.patch).
"""
import struct
import sys

VERT = struct.Struct("<3f4B4B2f")      # x y z, col[4], spc[4], u v  (28 bytes)
POLY = struct.Struct("<8I")             # first count tsp tcw pcw isp texhash tileclip
PASS = struct.Struct("<5I")
SORT = struct.Struct("<3I")
LISTS = ("op", "pt", "tr")


def bits(v, lo, n):
    return (v >> lo) & ((1 << n) - 1)


def tsp_fields(t):
    return {"texv": bits(t, 0, 3), "texu": bits(t, 3, 3), "shad": bits(t, 6, 2), "filter": bits(t, 13, 2),
            "clampv": bits(t, 15, 1), "clampu": bits(t, 16, 1), "flipv": bits(t, 17, 1), "flipu": bits(t, 18, 1),
            "ignoretexa": bits(t, 19, 1), "usealpha": bits(t, 20, 1), "fog": bits(t, 22, 2),
            "dst": bits(t, 26, 3), "src": bits(t, 29, 3)}


def isp_fields(i):
    return {"zwritedis": bits(i, 26, 1), "cull": bits(i, 27, 2), "depth": bits(i, 29, 3),
            "texture": bits(i, 25, 1), "offset": bits(i, 24, 1), "gouraud": bits(i, 23, 1)}


def pcw_fields(p):
    return {"texture": bits(p, 3, 1), "offset": bits(p, 2, 1), "gouraud": bits(p, 1, 1), "coltype": bits(p, 4, 2)}


def read(path):
    d = open(path, "rb").read()
    assert d[:4] == b"DCSF", path
    ver, frame, nv, ni, nop, npt, ntr, npass, nsort = struct.unpack_from("<9I", d, 4)
    o = 40
    verts = []
    for k in range(nv):
        x, y, z, c0, c1, c2, c3, s0, s1, s2, s3, u, v = VERT.unpack_from(d, o)
        verts.append((x, y, z, (c0, c1, c2, c3), (s0, s1, s2, s3), u, v))
        o += VERT.size
    idx = list(struct.unpack_from("<%dI" % ni, d, o)); o += 4 * ni
    polys = {}
    for name, n in zip(LISTS, (nop, npt, ntr)):
        polys[name] = []
        for k in range(n):
            first, count, tsp, tcw, pcw, isp, th, tc = POLY.unpack_from(d, o)
            polys[name].append({"first": first, "count": count, "tsp": tsp, "tcw": tcw, "pcw": pcw, "isp": isp,
                                "tex": th, "tileclip": tc})
            o += POLY.size
    passes = [PASS.unpack_from(d, o + k * PASS.size) for k in range(npass)]; o += npass * PASS.size
    sorted_ = [SORT.unpack_from(d, o + k * SORT.size) for k in range(nsort)]
    return {"frame": frame, "verts": verts, "idx": idx, "polys": polys, "passes": passes, "sorted": sorted_}


def poly_box(scene, p):
    """Screen box of a polygon (its vertex indices come from idx[first:first+count])."""
    ids = [i for i in scene["idx"][p["first"]:p["first"] + p["count"]] if i < len(scene["verts"])]
    if not ids:
        return None
    xs = [scene["verts"][i][0] for i in ids]; ys = [scene["verts"][i][1] for i in ids]
    return (min(xs), min(ys), max(xs), max(ys), len(set(ids)))


if __name__ == "__main__":
    s = read(sys.argv[1])
    print("frame", s["frame"], "verts", len(s["verts"]), "idx", len(s["idx"]),
          {k: len(v) for k, v in s["polys"].items()}, "passes", s["passes"], "sorted", len(s["sorted"]))
    for name in LISTS:
        for n, p in enumerate(s["polys"][name]):
            b = poly_box(s, p)
            t = tsp_fields(p["tsp"])
            print("%s%-3d tex %08x %3dx%-3d src%d dst%d shad%d ua%d box %s" % (
                name, n, p["tex"], 8 << t["texu"], 8 << t["texv"], t["src"], t["dst"], t["shad"], t["usealpha"],
                "(%.0f,%.0f)-(%.0f,%.0f) %d verts" % b if b else "-"))
