#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 purplekairi1312
"""Make dc-player's scene from your own Dreamcast BIOS.

The player draws the console's own CD player: its 3D models, textures and
motion. Those belong to Sega, so they are not in this repository: this script
reads them from a BIOS you dumped from your console. It runs the BIOS in a
patched Flycast on a hidden screen, with a silent audio CD, and presses the
buttons by script. The patch records what the BIOS draws each frame and the
3D transforms it does; scene/ turns that into assets/scene.json and
assets/tex/.

    python3 extract/extract.py --bios DIR --flycast PATH [--out assets]

DIR holds dc_boot.bin (and dc_flash.bin). PATH is Flycast 2.7 with
flycast-dc-player.patch (build-flycast.sh makes one). Needs GNU/Linux with
Xvfb, ffmpeg and ImageMagick, and Python with numpy and scipy. It never makes
a sound: audio goes to a null device. It takes about 20 minutes and needs
about 1 GB of space while it works.
"""
import argparse
import glob
import os
import shutil
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
SCENE = os.path.join(HERE, "scene")
W, H = 640, 480
# the transforms the scene needs: the standing disc and the swing to playing, one lit
# button through its 30-frame rocking, and the two repeat lights
FTRV_FRAMES = "900-1340,1985-2062,5598-5601,5948-5951"
SETTINGS_FRAME = 7700          # the Settings screen is up by then (see session.txt)


def magick():
    for name in ("magick", "convert"):
        p = shutil.which(name)
        if p:
            return p
    sys.exit("ImageMagick is needed (magick or convert)")


def run_console(work, bios, flycast):
    """Boot the BIOS with a silent CD, play session.txt, and keep every frame's scene."""
    home = os.path.join(work, "home")
    cfg = os.path.join(home, ".config", "flycast")
    data = os.path.join(home, ".local", "share", "flycast", "data")
    os.makedirs(cfg)
    os.makedirs(data)
    for f in ("dc_boot.bin", "dc_flash.bin"):      # Flycast looks in both places, depending on the build
        if os.path.exists(os.path.join(bios, f)):
            for d in (data, os.path.dirname(data), cfg, os.path.join(cfg, "data")):
                os.makedirs(d, exist_ok=True)
                shutil.copy(os.path.join(bios, f), d)
    if not os.path.exists(os.path.join(data, "dc_boot.bin")):
        sys.exit("no dc_boot.bin in " + bios)
    with open(os.path.join(cfg, "emu.cfg"), "w") as f:
        # the interpreter, not the dynarec: only it logs the transforms
        f.write("[config]\nUseReios = no\nDreamcast.Region = 1\nDreamcast.Language = 1\n"
                "Dreamcast.Broadcast = 1\nDynarec.Enabled = no\nrend.DumpTextures = yes\n"
                "rend.Resolution = 480\n[audio]\nbackend = null\n")
    with open(os.path.join(home, ".asoundrc"), "w") as f:
        f.write("pcm.!default { type null }\nctl.!default { type hw card 0 }\n")

    # a silent two-track audio CD; its first bytes read as a game ID, which Flycast
    # needs before it saves dumped textures (the BIOS has none)
    cd = os.path.join(work, "cd")
    os.makedirs(cd)
    sector = 2352
    with open(os.path.join(cd, "music.bin"), "wb") as f:
        f.write(b"A" * sector * 32)
        f.write(bytes(sector * (75 * 140 - 32)))
    with open(os.path.join(cd, "music.cue"), "w") as f:
        f.write('FILE "music.bin" BINARY\n  TRACK 01 AUDIO\n    INDEX 01 00:00:00\n'
                '  TRACK 02 AUDIO\n    INDEX 01 01:10:00\n')

    display = next((":%d" % n for n in range(77, 120)
                    if not os.path.exists("/tmp/.X11-unix/X%d" % n) and not os.path.exists("/tmp/.X%d-lock" % n)), None)
    if not display:
        sys.exit("no free X display")
    xvfb = subprocess.Popen(["Xvfb", display, "-screen", "0", "%dx%dx24" % (W, H), "-nolisten", "tcp"],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1.5)
    dump = os.path.join(work, "frames")
    os.makedirs(dump)
    env = dict(os.environ, HOME=home, XDG_CONFIG_HOME=os.path.join(home, ".config"),
               XDG_DATA_HOME=os.path.join(home, ".local", "share"), DISPLAY=display,
               SDL_AUDIODRIVER="dummy", PULSE_SERVER="none", PIPEWIRE_REMOTE="none",
               JACK_NO_START_SERVER="1", APPIMAGE_EXTRACT_AND_RUN="1",
               FLYCAST_SCENE_DUMP=dump, FLYCAST_INPUT_SCRIPT=os.path.join(HERE, "session.txt"),
               FLYCAST_FTRV_LOG=os.path.join(work, "ftrv.bin"), FLYCAST_FTRV_FRAMES=FTRV_FRAMES)
    log = open(os.path.join(work, "flycast.log"), "w")
    emu = subprocess.Popen(["nice", "-n", "19", flycast, os.path.join(cd, "music.cue")], env=env, cwd=work,
                           stdout=log, stderr=subprocess.STDOUT)
    settings = os.path.join(work, "settings.png")
    try:
        last = -1
        while emu.poll() is None:
            time.sleep(5)
            n = len(os.listdir(dump))
            if n // 500 != last // 500:
                print("  frame %d of 7800" % n, flush=True)
            last = n
            if n > SETTINGS_FRAME and not os.path.exists(settings):
                subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "x11grab", "-draw_mouse", "0",
                                "-video_size", "%dx%d" % (W, H), "-i", display, "-frames:v", "1", settings])
    finally:
        if emu.poll() is None:
            emu.terminate()
        xvfb.terminate()
        log.close()
    if "Did not load BIOS" in open(os.path.join(work, "flycast.log")).read():
        sys.exit("Flycast did not take the BIOS; check dc_boot.bin")
    if "input script" not in open(os.path.join(work, "flycast.log")).read():
        sys.exit("this Flycast has no dc-player patch (see build-flycast.sh)")
    tex = glob.glob(os.path.join(home, ".local", "share", "flycast", "texdump", "*"))
    return dump, os.path.join(work, "ftrv.bin"), (tex[0] if tex else None), settings


def build_scene(work, dump, log, texdir, out):
    """From the recording to scene.json: the steps in scene/, in order."""
    py = [sys.executable]
    model = os.path.join(work, "scene.json")
    steps = [
        ("the objects and how they move", ["model.py", "--until", "1299", log, dump, model, "1000", "1045"]),
        ("the cloud plane's ripple", ["ripple.py", "--until", "1299", log, model, "1000"]),
        ("the transforms per frame", ["states.py", log, os.path.join(work, "states.jsonl")]),
        ("the swing to playing", ["playing.py", os.path.join(work, "states.jsonl"), "1300", model]),
        ("the digits", ["digits.py", dump, "1318", "6400", model]),
        ("the buttons", ["pillrec.py", log, dump, "-4.02", "-11.95", "2030", model]),
        ("the repeat lights", ["overlay.py", log, dump, "5600", "-8.594", "-6.641", "repeatOne", model]),
        ("", ["overlay.py", log, dump, "5950", "-8.594", "-6.641", "repeatAll", model]),
        ("the rainbow side's lighting", ["facelight.py", dump, "1000", "1299", model]),
        ("writing the scene", ["export.py", model, texdir, out]),
    ]
    for what, args in steps:
        if what:
            print("  " + what, flush=True)
        r = subprocess.run(py + [os.path.join(SCENE, args[0])] + args[1:], cwd=work, capture_output=True, text=True)
        if r.returncode:
            sys.exit("%s failed:\n%s" % (args[0], r.stderr or r.stdout))


def rom_font(bios, out):
    """The BIOS's ROM font, for the extras' text: 12x24, 1 bit a pixel at 0x100020
    (as KallistiOS' bfont reads it). White on clear, 16 to a row: ASCII 32-127, then
    ISO-8859-1 160-255."""
    d = open(os.path.join(bios, "dc_boot.bin"), "rb").read()
    base, gw, gh = 0x100020, 12, 24
    codes = list(range(32, 128)) + list(range(160, 256))
    w, h = 16 * gw, len(codes) // 16 * gh
    rgba = bytearray(w * h * 4)
    for k in range(w * h):
        rgba[k * 4:k * 4 + 3] = b"\xff\xff\xff"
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
                    rgba[((oy + y) * w + ox + x) * 4 + 3] = 255
    subprocess.run([magick(), "-size", "%dx%d" % (w, h), "-depth", "8", "rgba:-", "PNG32:" + os.path.join(out, "font.png")],
                   input=bytes(rgba), check=True)


def fields(shot, out):
    """The extras' fields, from the Settings screen: the Language row (the cursor's, lit)
    and the Sound row. Their real ends, and a text-free strip stretched between them."""
    if not os.path.exists(shot):
        print("  (no Settings screen: the time bar and list will have no fields)")
        return
    im = magick()
    for name, y in (("field-lit", 56), ("field", 214)):
        tmp = [os.path.join(out, "_%s%d.png" % (name, k)) for k in range(3)]
        subprocess.run([im, shot, "-crop", "10x45+256+%d" % y, "+repage", tmp[0]], check=True)
        subprocess.run([im, shot, "-crop", "4x45+586+%d" % y, "+repage", "-scale", "340x45!", tmp[1]], check=True)
        subprocess.run([im, shot, "-crop", "10x45+606+%d" % y, "+repage", tmp[2]], check=True)
        subprocess.run([im] + tmp + ["+append", "+repage", "PNG32:" + os.path.join(out, name + ".png")], check=True)
        for t in tmp:
            os.remove(t)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--bios", required=True, help="folder with dc_boot.bin (and dc_flash.bin)")
    ap.add_argument("--flycast", help="Flycast 2.7 with flycast-dc-player.patch")
    ap.add_argument("--out", default=os.path.join(os.path.dirname(HERE), "assets"))
    ap.add_argument("--keep", action="store_true", help="keep the work folder (the recording)")
    ap.add_argument("--from", dest="again", help="make the scene again from a work folder kept with --keep")
    a = ap.parse_args()
    bios = os.path.abspath(a.bios)
    os.makedirs(a.out, exist_ok=True)
    try:
        import numpy, scipy  # noqa: F401
    except ImportError:
        sys.exit("numpy and scipy are needed (pip install numpy scipy)")
    if a.again:
        work = os.path.abspath(a.again)
        dump, log = os.path.join(work, "frames"), os.path.join(work, "ftrv.bin")
        tex = glob.glob(os.path.join(work, "home", ".local", "share", "flycast", "texdump", "*"))
        texdir, settings = tex[0] if tex else None, os.path.join(work, "settings.png")
    else:
        if not a.flycast:
            ap.error("--flycast is needed")
        for tool in ("Xvfb", "ffmpeg"):
            if not shutil.which(tool):
                sys.exit(tool + " is needed")
        work = tempfile.mkdtemp(prefix="dc-player-")
        print("working in", work)
        print("recording the BIOS's CD player (about 8 minutes)...", flush=True)
        dump, log, texdir, settings = run_console(work, bios, os.path.abspath(a.flycast))
    if not texdir:
        sys.exit("Flycast saved no textures; check that it is 2.7 with the patch")
    print("making the scene...", flush=True)
    build_scene(work, dump, log, texdir, os.path.abspath(a.out))
    print("the extras' parts...", flush=True)
    rom_font(bios, a.out)
    fields(settings, a.out)
    if not a.keep and not a.again:
        shutil.rmtree(work, ignore_errors=True)
    print("done: the scene is in", a.out)


if __name__ == "__main__":
    main()
