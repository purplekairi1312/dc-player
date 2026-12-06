#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 purplekairi1312
"""Write the finished scene for dc-player: assets/scene.json and the textures it uses (assets/tex/).
    export.py model.json texdir assetsdir
"""
import json, os, shutil, sys

src, texdir, out = sys.argv[1], sys.argv[2], sys.argv[3]
m = json.load(open(src))

# the disc label: the texture of the disc's 4-point part that is only ever drawn on one side
# (the Dreamcast label picture; the other side's quad shows from both sides)
seen = {}
for p in m["polys"]:
    for k in {v["o"] for v in p["v"] if v["o"]}:
        o = m["objects"][k]; r = o["rule"]
        if r and not r.get("varies") and r["camRate"] == -280 and len(o["points"]) <= 6 and p["tex"]:
            seen.setdefault((k, p["tex"]), set()).update(p["sides"].values())
label = next((tex for (k, tex), sides in seen.items() if sides == {1}), None)
m["labelTex"] = label

def rnd(x):
    if isinstance(x, float):
        return round(x, 5)
    if isinstance(x, list):
        return [rnd(v) for v in x]
    if isinstance(x, dict):
        return {k: rnd(v) for k, v in x.items()}
    return x

m = rnd(m)
tex = set()
def walk(x):
    if isinstance(x, dict):
        if isinstance(x.get("tex"), str) and x["tex"]:
            tex.add(x["tex"])
        for v in x.values(): walk(v)
    elif isinstance(x, list):
        for v in x: walk(v)
walk(m)
os.makedirs(os.path.join(out, "tex"), exist_ok=True)
for t in sorted(tex):
    shutil.copy(os.path.join(texdir, t + ".png"), os.path.join(out, "tex", t + ".png"))
json.dump(m, open(os.path.join(out, "scene.json"), "w"), separators=(",", ":"))
print("scene.json %d KB, %d textures, label %s" % (os.path.getsize(os.path.join(out, "scene.json")) // 1024, len(tex), label))
