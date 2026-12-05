#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 purplekairi1312
"""Make dc-player's graphics from your own Dreamcast BIOS.

The player looks like the Dreamcast's CD player because it uses the console's
own graphics. Those belong to Sega, so they are not in this repository: this
script makes them from a BIOS you dumped from your console. It runs the BIOS
in the Flycast emulator on a hidden screen, with a silent audio CD, and:

- saves the textures the BIOS loads (the disc label), using Flycast's
  texture dump;
- records the CD player screen and cuts the rest from it: the background
  without the disc, the lit buttons, the digits 0-9 and the colon, the rainbow
  side of the disc and its hub.

    python3 extract/extract.py --bios DIR --flycast PATH [--out assets]

DIR holds dc_boot.bin (and dc_flash.bin). PATH is a Flycast binary or
AppImage (tested with Flycast 2.7). Needs GNU/Linux with Xvfb, ffmpeg,
ImageMagick and xdotool (or the python-xlib module). It never makes a sound:
audio goes to a null device. Takes about three minutes.
"""
import argparse
import glob
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

W, H = 640, 480


# ---------------------------------------------------------------- images via ImageMagick

def magick():
    for name in ("magick", "convert"):
        p = shutil.which(name)
        if p:
            return p
    sys.exit("ImageMagick is needed (magick or convert)")


IM = None


def raw(path):
    return bytearray(subprocess.run([IM, path, "-alpha", "off", "rgb:-"], capture_output=True, check=True).stdout)


def save_rgb(buf, w, h, path):
    subprocess.run([IM, "-size", "%dx%d" % (w, h), "-depth", "8", "rgb:-", path], input=bytes(buf), check=True)


def save_rgba(rgb, alpha, w, h, path):
    out = bytearray()
    for i in range(w * h):
        out += rgb[3 * i:3 * i + 3] + bytes([alpha[i]])
    subprocess.run([IM, "-size", "%dx%d" % (w, h), "-depth", "8", "rgba:-", path], input=bytes(out), check=True)


def px(b, x, y):
    i = 3 * (y * W + x)
    return b[i:i + 3]


def setpx(b, x, y, c):
    i = 3 * (y * W + x)
    b[i:i + 3] = bytes(max(0, min(255, int(round(v)))) for v in c)


def diff(a, b):
    return abs(a[0] - b[0]) + abs(a[1] - b[1]) + abs(a[2] - b[2])


def lerp(a, b, t):
    return [a[k] * (1 - t) + b[k] * t for k in range(3)]


# ---------------------------------------------------------------- the emulator

class Console:
    def __init__(self, work, bios, flycast):
        self.work = work
        self.home = os.path.join(work, "home")
        cfg = os.path.join(self.home, ".config", "flycast")
        data = os.path.join(self.home, ".local", "share", "flycast", "data")
        os.makedirs(cfg)
        os.makedirs(data)
        for f in ("dc_boot.bin", "dc_flash.bin"):   # Flycast looks in both places, depending on the build
            if os.path.exists(os.path.join(bios, f)):
                for d in (data, os.path.dirname(data), cfg, os.path.join(cfg, "data")):
                    os.makedirs(d, exist_ok=True)
                    shutil.copy(os.path.join(bios, f), d)
        if not os.path.exists(os.path.join(data, "dc_boot.bin")):
            sys.exit("no dc_boot.bin in " + bios)
        with open(os.path.join(cfg, "emu.cfg"), "w") as f:
            f.write("[config]\nUseReios = no\nDreamcast.Region = 1\nDreamcast.Language = 1\n"
                    "Dreamcast.Broadcast = 1\nDynarec.Enabled = yes\nrend.DumpTextures = yes\n"
                    "rend.Resolution = 480\n[audio]\nbackend = null\n")
        with open(os.path.join(self.home, ".asoundrc"), "w") as f:
            f.write("pcm.!default { type null }\nctl.!default { type hw card 0 }\n")
        self.cue = self.make_cd()
        self.display = self.free_display()
        self.xvfb = subprocess.Popen(["Xvfb", self.display, "-screen", "0", "%dx%dx24" % (W, H), "-nolisten", "tcp"],
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(1.5)
        env = dict(os.environ, HOME=self.home, XDG_CONFIG_HOME=os.path.join(self.home, ".config"),
                   XDG_DATA_HOME=os.path.join(self.home, ".local", "share"), DISPLAY=self.display,
                   SDL_AUDIODRIVER="dummy", PULSE_SERVER="none", PIPEWIRE_REMOTE="none",
                   JACK_NO_START_SERVER="1", APPIMAGE_EXTRACT_AND_RUN="1")
        self.log = open(os.path.join(work, "flycast.log"), "w")
        self.emu = subprocess.Popen(["nice", "-n", "19", flycast, self.cue], env=env, cwd=work,
                                    stdout=self.log, stderr=subprocess.STDOUT)

    def make_cd(self):
        """A silent two-track audio CD. Its first bytes read as a game ID, which
        Flycast needs before it saves dumped textures (the BIOS has none)."""
        cd = os.path.join(self.work, "cd")
        os.makedirs(cd)
        sector = 2352
        with open(os.path.join(cd, "music.bin"), "wb") as f:
            f.write(b"A" * sector * 32)                       # the ID; at this level it is silence
            f.write(bytes(sector * (75 * 140 - 32)))           # two tracks of 70 seconds
        with open(os.path.join(cd, "music.cue"), "w") as f:
            f.write('FILE "music.bin" BINARY\n  TRACK 01 AUDIO\n    INDEX 01 00:00:00\n'
                    '  TRACK 02 AUDIO\n    INDEX 01 01:10:00\n')
        return os.path.join(cd, "music.cue")

    @staticmethod
    def free_display():
        for n in range(77, 120):
            if not os.path.exists("/tmp/.X11-unix/X%d" % n) and not os.path.exists("/tmp/.X%d-lock" % n):
                return ":%d" % n
        sys.exit("no free X display")

    def press(self, *keys):
        """Keys on the hidden screen: arrows move, x is the A button."""
        for k in keys:
            if shutil.which("xdotool"):
                env = dict(os.environ, DISPLAY=self.display)
                subprocess.run(["xdotool", "keydown", k], env=env)
                time.sleep(0.12)
                subprocess.run(["xdotool", "keyup", k], env=env)
            else:
                from Xlib import X, XK, display
                from Xlib.ext import xtest
                d = display.Display(self.display)
                code = d.keysym_to_keycode(XK.string_to_keysym(k))
                xtest.fake_input(d, X.KeyPress, code)
                d.sync()
                time.sleep(0.12)
                xtest.fake_input(d, X.KeyRelease, code)
                d.sync()
                d.close()
            time.sleep(0.6)

    def shot(self, path):
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "x11grab", "-draw_mouse", "0",
                        "-video_size", "%dx%d" % (W, H), "-i", self.display, "-frames:v", "1", path], check=True)

    def record(self, folder, seconds, fps=30):
        os.makedirs(folder, exist_ok=True)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "x11grab", "-draw_mouse", "0",
                        "-video_size", "%dx%d" % (W, H), "-framerate", str(fps), "-i", self.display,
                        "-t", str(seconds), os.path.join(folder, "%04d.png")], check=True)
        return sorted(glob.glob(os.path.join(folder, "*.png")))

    def record_async(self, folder, seconds, fps=30):
        os.makedirs(folder, exist_ok=True)
        return subprocess.Popen(["ffmpeg", "-loglevel", "error", "-y", "-f", "x11grab", "-draw_mouse", "0",
                                 "-video_size", "%dx%d" % (W, H), "-framerate", str(fps), "-i", self.display,
                                 "-t", str(seconds), os.path.join(folder, "%04d.png")])

    def record_row(self, folder, seconds):
        """Only the button row (y 360-479), to keep the recording small."""
        os.makedirs(folder, exist_ok=True)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "x11grab", "-draw_mouse", "0",
                        "-video_size", "%dx120" % W, "-framerate", "30", "-i", self.display + "+0,360",
                        "-t", str(seconds), os.path.join(folder, "%04d.png")], check=True)

    def textures(self):
        return glob.glob(os.path.join(self.home, ".local", "share", "flycast", "texdump", "*", "*.png"))

    def close(self):
        for p in (self.emu, self.xvfb):
            p.terminate()
            try:
                p.wait(5)
            except subprocess.TimeoutExpired:
                p.kill()
        self.log.close()


# ---------------------------------------------------------------- cutting the pieces

PILLS = {"back": (60, 136), "prev": (138, 230), "stop": (230, 320), "play": (318, 410), "next": (408, 500), "repeat": (498, 592)}
ORDER = ["back", "prev", "stop", "play", "next", "repeat"]
PILL_CENTRE = {"back": (35.5, 35), "prev": (48, 39.5), "stop": (45.5, 28.5), "play": (48.5, 40.5), "next": (47.5, 40), "repeat": (45.5, 40.5)}
# where each lit button image goes: must match LAYOUT.buttons in dc-player.js
LIT_BOX = {"back": (58, 370, 71, 70), "prev": (136, 371, 96, 62), "stop": (228, 382, 94, 51),
           "play": (316, 370, 96, 62), "next": (406, 370, 96, 62), "repeat": (499, 370, 93, 63)}
CX, CY, R = 320, 240, 129         # the disc, where the BIOS draws it
NUM_Y0, NUM_Y1 = 124, 190         # the rows of the TRACK and TIME numbers


def edge_score(b):
    """How much of the disc shows: strong steps between pixels 12 apart, in the disc's box."""
    s = 0
    for y in range(CY - R + 10, CY + R - 10, 5):
        for x in range(CX - R + 12, CX + R - 12, 2):
            if diff(px(b, x, y), px(b, x - 12, y)) > 40:
                s += 1
    return s


def red_count(b):
    n = 0
    for y in range(CY - 90, CY + 90, 3):
        for x in range(CX - 90, CX + 90, 3):
            r, g, bl = px(b, x, y)
            if r > 150 and g < 90 and bl < 90:
                n += 1
    return n


def number_cells(base):
    def blended(x, y):
        return lerp(px(base, x, NUM_Y0), px(base, x, NUM_Y1), (y - NUM_Y0) / (NUM_Y1 - NUM_Y0))
    cells = []
    for xa, xb in ((90, 190), (420, 590)):
        ink = []
        for x in range(xa, xb):
            ink.append(sum(1 for y in range(NUM_Y0 + 1, NUM_Y1) if diff(px(base, x, y), blended(x, y)) > 30))
        x = 0
        while x < len(ink):
            if ink[x]:
                a = x
                while x < len(ink) and ink[x]:
                    x += 1
                cells.append([xa + a, xa + x - 1])
            else:
                x += 1
    return cells


def coons(bg, base, x0, y0, x1, y1):
    """Fill a box from its four edges, so no seam shows."""
    T = {x: px(base, x, y0) for x in range(x0, x1 + 1)}
    B = {x: px(base, x, y1) for x in range(x0, x1 + 1)}
    L = {y: px(base, x0, y) for y in range(y0, y1 + 1)}
    Rr = {y: px(base, x1, y) for y in range(y0, y1 + 1)}
    c00, c10, c01, c11 = T[x0], T[x1], B[x0], B[x1]
    for y in range(y0 + 1, y1):
        v = (y - y0) / (y1 - y0)
        for x in range(x0 + 1, x1):
            u = (x - x0) / (x1 - x0)
            setpx(bg, x, y, [(1 - v) * T[x][k] + v * B[x][k] + (1 - u) * L[y][k] + u * Rr[y][k]
                             - ((1 - u) * (1 - v) * c00[k] + u * (1 - v) * c10[k] + (1 - u) * v * c01[k] + u * v * c11[k])
                             for k in range(3)])


def rom_font(bios, out):
    """The BIOS's ROM font: 12x24, 1 bit a pixel at 0x100020 (as KallistiOS' bfont reads it).
    Saved white on clear, 16 to a row: ASCII 32-127, then ISO-8859-1 160-255."""
    d = open(os.path.join(bios, "dc_boot.bin"), "rb").read()
    base, gw, gh = 0x100020, 12, 24
    codes = list(range(32, 128)) + list(range(160, 256))
    w, h = 16 * gw, len(codes) // 16 * gh
    rgb, al = bytearray(b"\xff" * (w * h * 3)), bytearray(w * h)
    for n, c in enumerate(codes):
        if c in (32, 127, 160):
            continue
        i = c - 32 if c < 128 else c - 64
        bits = d[base + i * 36: base + (i + 1) * 36]
        ox, oy = (n % 16) * gw, (n // 16) * gh
        for y in range(gh):
            for x in range(gw):
                k = y * gw + x
                if bits[k // 8] & (0x80 >> (k % 8)):
                    al[(oy + y) * w + ox + x] = 255
    save_rgba(rgb, al, w, h, os.path.join(out, "font.png"))


def cut_extras(states, out):
    """The pieces of the extras: the Settings screen's fields (lit and normal),
    and the sky with the TRACK and TIME pills taken out, for the track list."""
    print("  the extras")
    shot = states.get("settings")
    if not shot or not os.path.exists(shot):
        print("  (no Settings screen: skipping the extras' fields)")
    else:
        for name, y in (("field-lit", 56), ("field", 214)):    # Language row (cursor on it), Sound row
            # its real ends, and a text-free strip from its right end stretched between them
            tmp = [os.path.join(out, "_%s%d.png" % (name, k)) for k in range(3)]
            subprocess.run([IM, shot, "-crop", "10x45+256+%d" % y, "+repage", tmp[0]], check=True)
            subprocess.run([IM, shot, "-crop", "4x45+586+%d" % y, "+repage", "-scale", "340x45!", tmp[1]], check=True)
            subprocess.run([IM, shot, "-crop", "10x45+606+%d" % y, "+repage", tmp[2]], check=True)
            subprocess.run([IM] + tmp + ["+append", "+repage", "PNG32:" + os.path.join(out, name + ".png")], check=True)
            for t in tmp:
                os.remove(t)
    bg = raw(os.path.join(out, "bg.png"))
    base = bytes(bg)
    coons(bg, base, 52, 82, 226, 126)     # the TRACK pill
    coons(bg, base, 414, 82, 590, 126)    # the TIME pill
    subprocess.run([IM, "-size", "%dx%d" % (W, H), "-depth", "8", "rgb:-", "-crop", "640x370+0+0", "+repage",
                    os.path.join(out, "bg-list.png")], input=bytes(bg), check=True)


def cut_repeat(work, out):
    """The repeat indicators the BIOS shows beside the track number: a frame where the
    disc is clear of them, minus the background."""
    bg = raw(os.path.join(out, "bg.png"))
    x0, y0, w, h = 195, 147, 50, 27
    for name in ("repeat-one", "repeat-all"):
        frames = sorted(glob.glob(os.path.join(work, name, "*.png")))
        if not frames:
            print("  (no %s recording: skipping it)" % name)
            continue
        best = None
        for f in frames:
            b = raw(f)
            sc = sum(diff(px(b, x, y), px(bg, x, y)) for y in range(y0 - 10, y0 + h + 10) for x in range(x0 - 8, x0 + w + 18, 2))
            if best is None or sc < best[0]:
                best = (sc, b)
        b = best[1]
        rgb, al = bytearray(), bytearray()
        for y in range(y0, y0 + h):
            for x in range(x0, x0 + w):
                rgb += px(b, x, y)
                r = ((x - x0 - w / 2 + 0.5) / (w / 2)) ** 2 + ((y - y0 - h / 2 + 0.5) / (h / 2)) ** 2
                a = max(0, min(255, (diff(px(b, x, y), px(bg, x, y)) - 30) * 6))
                al.append(0 if r > 1.02 else a)          # the pill's oval only
        save_rgba(rgb, al, w, h, os.path.join(out, name + ".png"))


LOOP = 315          # the pills' animation repeats every 315 frames at 30 fps (10.5 s), measured


def cut_pill_loops(work, out):
    """Each pill as the console animates it, as looping animated WebP: unlit (glassy, the sky
    drifting through it) and lit (breathing and shimmering). Cut inside each pill's oval."""
    print("  the animated pills")
    for name in ORDER:
        bx, by, bw, bh = LIT_BOX[name]
        cx, cy = PILL_CENTRE[name]
        mask = os.path.join(work, "mask-%s.png" % name)
        if name == "back":
            subprocess.run([IM, "-size", "%dx%d" % (bw, bh), "xc:white", mask], check=True)
        else:
            subprocess.run([IM, "-size", "%dx%d" % (bw, bh), "xc:black", "-fill", "white", "-draw",
                            "ellipse %.1f,%.1f 47,22 0,360" % (cx, cy), "-blur", "0x0.6", mask], check=True)
        other = "play" if name != "play" else "next"            # a recording where this one is not lit
        for kind, folder in (("lit", "row-" + name), ("pill", "row-" + other)):
            frames = sorted(glob.glob(os.path.join(work, folder, "*.png")))
            if len(frames) < LOOP:
                print("  (too few frames for %s-%s)" % (kind, name))
                continue
            if kind == "pill" and name == "back":
                continue                                           # BACK unlit is still: the background has it
            subprocess.run(["nice", "-n", "19", "ffmpeg", "-loglevel", "error", "-y", "-framerate", "30",
                            "-start_number", "1", "-i", os.path.join(work, folder, "%04d.png"), "-i", mask,
                            "-frames:v", str(LOOP), "-filter_complex",
                            "[0]crop=%d:%d:%d:%d,format=rgba[c];[1]format=gray[m];[c][m]alphamerge" % (bw, bh, bx, by - 360),
                            "-c:v", "libwebp_anim", "-lossless", "0", "-q:v", "75", "-loop", "0",
                            os.path.join(out, "%s-%s.webp" % (kind, name))], check=True)


def cut(states, stopped, playing, textures, out):
    os.makedirs(out, exist_ok=True)
    print("  the background")
    frames = [(f, raw(f)) for f in stopped[::2]]
    scores = [(edge_score(b), f, b) for f, b in frames]
    _, edge_file, base = min(scores, key=lambda t: t[0])
    lit_at = {name: raw(states[name]) for name in ORDER}
    normal = raw(states["back"])     # cursor on BACK: the five pills are normal
    bg = bytearray(base)
    for y in range(CY - R - 6, CY + R + 6):            # the edge-on disc: a thin line
        a, b = px(bg, CX - 8, y), px(bg, CX + 8, y)
        for x in range(CX - 7, CX + 8):
            setpx(bg, x, y, lerp(a, b, (x - CX + 8) / 16))
    # where the BIOS draws its six digits and the colon (always the same places)
    gw = 35
    digits = [[x, x + gw - 1] for x in (99, 140, 430, 464, 507, 541)]
    colon = [[499, 507]]
    coons(bg, base, digits[0][0] - 4, NUM_Y0, digits[1][1] + 4, NUM_Y1)
    coons(bg, base, digits[2][0] - 4, NUM_Y0, digits[-1][1] + 4, NUM_Y1)
    # the cursor sat on the prev pill in that frame: swap in the normal pill where they differ
    pcx, pcy = (PILLS["prev"][0] + PILLS["prev"][1]) / 2, 408
    for y in range(368, 448):
        for x in range(PILLS["prev"][0] - 4, PILLS["prev"][1] + 4):
            r = ((x - pcx) / 50) ** 2 + ((y - pcy) / 30) ** 2      # inside the pill's oval only
            if r > 1:
                continue
            c, e = px(base, x, y), px(normal, x, y)
            t = max(0.0, min(1.0, (diff(c, e) - 40) / 40)) * min(1.0, (1 - r) * 4)
            setpx(bg, x, y, lerp(c, e, t))
    save_rgb(bg, W, H, os.path.join(out, "bg.png"))

    print("  the digits")
    lc = digits[-1]
    hgt = NUM_Y1 - NUM_Y0 - 1

    def glyph(b, x0, w):
        a = bytearray(w * hgt)
        for y in range(NUM_Y0 + 1, NUM_Y1):
            for x in range(x0, x0 + w):
                d = diff(px(b, x, y), px(bg, x, y))
                a[(y - NUM_Y0 - 1) * w + x - x0] = max(0, min(255, (d - 45) * 5))
        return a
    seen, order, ink = {}, [], []
    first = None
    for f in playing[::15]:
        b = raw(f)
        a = glyph(b, lc[0], gw)
        key = bytes(1 if v > 128 else 0 for v in a)
        if first is None:
            first = key          # the clock before play starts: whatever the BIOS last showed
        if key == first and not order:
            continue             # play starts at 00:00, so the digits come 0, 1, 2... after this
        if key not in seen:
            seen[key] = a
            order.append(key)
        for y in range(NUM_Y0 + 1, NUM_Y1):
            for x in range(lc[0], lc[0] + gw):
                if diff(px(b, x, y), px(bg, x, y)) > 60:
                    ink.append(px(b, x, y))
    if len(order) < 10:
        sys.exit("saw only %d different digits; record longer" % len(order))
    colour = bytes(sorted(c[k] for c in ink)[len(ink) // 2] for k in range(3))
    for n, key in enumerate(order[:10]):
        save_rgba(colour * (gw * hgt), seen[key], gw, hgt, os.path.join(out, "digit-%d.png" % n))
    cw = colon[0][1] - colon[0][0] + 5
    save_rgba(colour * (cw * hgt), glyph(base, colon[0][0] - 2, cw), cw, hgt, os.path.join(out, "digit-colon.png"))

    print("  the lit buttons")
    for name in ORDER:
        b = lit_at[name]
        ref = raw(states["play"]) if name == "back" else normal
        x0, y0, w, h = LIT_BOX[name]          # the same boxes dc-player.js places them in
        x1, y1 = x0 + w - 1, y0 + h - 1
        # the whole lit pill, icon included, so it can breathe and pop like on the console:
        # solid inside the oval of its green, and where it differs from the unlit pill
        green = [(x, y) for y in range(y0, y1 + 1) for x in range(x0, x1 + 1)
                 if name != "back" and px(b, x, y)[1] > 170 and px(b, x, y)[0] < 170 and px(b, x, y)[1] - px(b, x, y)[2] > 15]
        if green:
            gx0, gx1 = min(p[0] for p in green), max(p[0] for p in green)
            gy0, gy1 = min(p[1] for p in green), max(p[1] for p in green)
            ecx, ecy, erx, ery = (gx0 + gx1) / 2, (gy0 + gy1) / 2, (gx1 - gx0) / 2 + 1, (gy1 - gy0) / 2 + 1
        rgb, al = bytearray(), bytearray()
        for y in range(y0, y1 + 1):
            for x in range(x0, x1 + 1):
                rgb += px(b, x, y)
                a = max(0, min(255, (diff(px(b, x, y), px(ref, x, y)) - 50) * 5))
                if green:
                    r = ((x - ecx) / erx) ** 2 + ((y - ecy) / ery) ** 2
                    a = 255 if r <= 1 else (a if r <= 1.12 else 0)   # nothing of the sky around it
                al.append(a)
        if green:
            print("  %s: pill centre %.1f,%.1f in its box" % (name, ecx - x0, ecy - y0))
        if max(al) == 0:
            sys.exit("the %s button did not light up" % name)
        save_rgba(rgb, al, w, h, os.path.join(out, "lit-%s.png" % name))

    print("  the disc")
    reds = [(red_count(b), sc, f) for sc, f, b in scores]
    label = max(reds)[2]                                     # the label side, most face-on
    rainbow = max((sc, f) for r, sc, f in reds if r < 5)[1]  # the rainbow side, most face-on
    d = 2 * R + 4
    subprocess.run([IM, rainbow, "-crop", "%dx%d+%d+%d" % (d, d, CX - R - 2, CY - R - 2), "+repage",
                    "(", "-size", "%dx%d" % (d, d), "xc:black", "-fill", "white", "-draw",
                    "circle %d,%d %d,%d" % (d // 2, d // 2, d // 2, 2), ")",
                    "-alpha", "off", "-compose", "CopyOpacity", "-composite", os.path.join(out, "rainbow.png")], check=True)
    subprocess.run([IM, label, "-crop", "72x72+%d+%d" % (CX - 35, CY - 36), "+repage",
                    "(", "-size", "72x72", "xc:black", "-fill", "white", "-draw", "circle 36,36 36,2", ")",
                    "-alpha", "off", "-compose", "CopyOpacity", "-composite", os.path.join(out, "hub.png")], check=True)
    # the label texture: the 256x256 one with the most red, saved upside down by the dump
    best, most = None, -1
    for t in textures:
        info = subprocess.run([IM, "identify", "-format", "%w %h", t] if os.path.basename(IM) == "magick"
                              else ["identify", "-format", "%w %h", t], capture_output=True, text=True).stdout.split()
        if info != ["256", "256"]:
            continue
        b = bytearray(subprocess.run([IM, t, "-alpha", "off", "rgb:-"], capture_output=True).stdout)
        red = sum(1 for i in range(0, len(b), 3 * 7) if b[i] > 150 and b[i + 1] < 90 and b[i + 2] < 90)
        grey = sum(1 for i in range(0, len(b), 3 * 7) if 170 < b[i] < 230 and abs(b[i] - b[i + 1]) < 12 and abs(b[i] - b[i + 2]) < 12)
        n = min(red, grey)       # the label is half red, half light grey (the swirl logo has no grey)
        if n > most:
            best, most = t, n
    if not best:
        sys.exit("the disc label texture was not dumped")
    subprocess.run([IM, best, "-flip", os.path.join(out, "label.png")], check=True)
    # the cloud texture the BIOS maps onto its glassy pills: the 64x64 one that is mostly blue
    cloud, most = None, -1
    for t in textures:
        b = bytearray(subprocess.run([IM, t, "-alpha", "off", "-resize", "64x64!", "rgb:-"], capture_output=True).stdout)
        if len(b) != 64 * 64 * 3:
            continue
        info = subprocess.run([IM, "identify", "-format", "%w %h", t] if os.path.basename(IM) == "magick"
                              else ["identify", "-format", "%w %h", t], capture_output=True, text=True).stdout.split()
        if info != ["64", "64"]:
            continue
        blue = sum(1 for i in range(0, len(b), 3) if b[i + 2] > 150 and b[i + 2] > b[i] + 30)
        if blue > most:
            cloud, most = t, blue
    if cloud:
        subprocess.run([IM, cloud, "-flip", "PNG32:" + os.path.join(out, "cloud.png")], check=True)
    print("  from frames:", os.path.basename(edge_file), os.path.basename(rainbow), os.path.basename(label))


def main():
    global IM
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--bios", help="folder with dc_boot.bin (and dc_flash.bin)")
    ap.add_argument("--flycast", help="the Flycast binary or AppImage")
    ap.add_argument("--out", default=os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "assets"))
    ap.add_argument("--keep", action="store_true", help="keep the work folder (recordings, logs)")
    ap.add_argument("--from", dest="again", help="cut again from a work folder kept with --keep, without recording")
    a = ap.parse_args()
    IM = magick()
    if a.again:
        w = a.again
        states = {n: os.path.join(w, "lit-%s.png" % n) for n in ORDER}
        states["settings"] = os.path.join(w, "settings.png")
        stopped = sorted(glob.glob(os.path.join(w, "stopped", "*.png")))
        playing = sorted(glob.glob(os.path.join(w, "playing", "*.png")))
        textures = glob.glob(os.path.join(w, "home", ".local", "share", "flycast", "texdump", "*", "*.png"))
        cut(states, stopped, playing, textures, a.out)
        cut_extras(states, a.out)
        cut_repeat(w, a.out)
        cut_pill_loops(w, a.out)
        if a.bios:
            rom_font(os.path.abspath(a.bios), a.out)
        print("done: the graphics are in", a.out)
        return
    if not (a.bios and a.flycast):
        ap.error("--bios and --flycast are needed")
    for tool in ("Xvfb", "ffmpeg"):
        if not shutil.which(tool):
            sys.exit(tool + " is needed")
    work = tempfile.mkdtemp(prefix="dc-player-")
    print("working in", work)
    con = Console(work, os.path.abspath(a.bios), os.path.abspath(a.flycast))
    try:
        print("booting the BIOS with a silent CD...")
        time.sleep(30)
        if "Did not load BIOS" in open(os.path.join(work, "flycast.log")).read():
            sys.exit("Flycast did not take the BIOS; check dc_boot.bin")
        print("the lit buttons...")
        states = {}
        con.shot(os.path.join(work, "lit-play.png")); states["play"] = os.path.join(work, "lit-play.png")
        for name in ("stop", "prev", "back"):
            con.press("Left")
            if name == "stop":
                con.press("x")      # stop resets the clock to 00:00 (it boots showing the last position)
            states[name] = os.path.join(work, "lit-%s.png" % name)
            con.shot(states[name])
        con.press("Right", "Right", "Right", "Right")        # prev, stop, play, next
        states["next"] = os.path.join(work, "lit-next.png"); con.shot(states["next"])
        con.press("Right")
        states["repeat"] = os.path.join(work, "lit-repeat.png"); con.shot(states["repeat"])
        con.press("Left", "Left", "Left", "Left")             # back to prev
        print("recording the stopped disc...")
        stopped = con.record(os.path.join(work, "stopped"), 12)
        print("recording the playing disc...")
        rec = con.record_async(os.path.join(work, "playing"), 18)  # from 00:00, so the digits come in order
        time.sleep(0.5)
        con.press("Right", "Right", "x")                     # stop, play, press it
        rec.wait()
        playing = sorted(glob.glob(os.path.join(work, "playing", "*.png")))
        print("the repeat modes...")
        con.press("Right", "Right", "x")                     # repeat: this track
        con.record(os.path.join(work, "repeat-one"), 6, fps=10)
        con.press("x")                                       # repeat: all
        con.record(os.path.join(work, "repeat-all"), 6, fps=10)
        con.press("x")                                       # repeat: off again
        print("the buttons, lit one at a time (11 s each)...")
        for name in ("repeat", "next", "play", "stop", "prev", "back"):
            con.record_row(os.path.join(work, "row-" + name), 11)
            if name != "back":
                con.press("Left")
        con.press("Right", "Right", "Right", "Right", "Right")   # back to repeat, as before
        print("the Settings screen (for the extras' rows)...")
        con.press("Left", "Left", "Left", "Left", "Left", "x")   # BACK: to the main menu
        time.sleep(3)
        con.press("Down", "Right", "x")                      # Settings
        time.sleep(3)
        states["settings"] = os.path.join(work, "settings.png")
        con.shot(states["settings"])
        textures = con.textures()
    finally:
        con.close()
    print("cutting the pieces...")
    cut(states, stopped, playing, textures, a.out)
    cut_extras(states, a.out)
    cut_repeat(work, a.out)
    cut_pill_loops(work, a.out)
    rom_font(os.path.abspath(a.bios), a.out)
    if not a.keep:
        shutil.rmtree(work, ignore_errors=True)
    print("done: the graphics are in", a.out)


if __name__ == "__main__":
    main()
