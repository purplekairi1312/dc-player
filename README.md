# dc-player

![The real Dreamcast CD player, recorded from its BIOS: the disc turns while stopped, then lies down and spins when play is pressed](docs/dreamcast.gif)

*The real console's CD player, recorded from its BIOS.*

The Dreamcast's CD player as a web page player. It draws the console's own 3D
scene, read from the BIOS: its models, textures and motion. It's for
preservation: to keep the player as it was, usable outside the console. You
can also use it to play your own music on your site.

**[Live demo](https://purplekairi1312.github.io/dc-player/)**

| dc-player, as on the console | dc-player, with every extra on |
| --- | --- |
| ![dc-player as on the console, playing](docs/preview.png) | ![dc-player with the time bar, repeat and the track name](docs/preview-extras.png) |

## Features

- The BIOS's own scene in WebGL: the sky, the rippling water, the disc, the buttons and the digits, with the console's textures and vertex colours
- The motion as the BIOS does it, worked out from its 3D transforms: the turning disc, its swing down when play is pressed and back up on stop, the lit button's rocking, a pressed button's pop, BACK's blinking frame
- Prev, stop, play/pause, next and repeat (off, one track, all), with the console's repeat lights
- Arrow keys and Enter work like the controller's d-pad and A button
- One JavaScript file and one CSS file, no dependencies or build step

### Extras

Off by default:

- Your cover art on the disc instead of the Dreamcast label (`disc: "cover"`)
- A time bar under the buttons (`seek: true`)
- A track list, opened with BACK (`trackList: true`)
- The repeat button staying lit while repeat is on (`repeatLit: true`)
- The picture on a TV of the Dreamcast's time and region, with the cable most people used there (`crt`):
  - `"ntsc"`: Sony KV-27S42 (US, 1999-2001), composite: a curved Trinitron with an aperture grille and its two damper wires, and a 2-line comb filter, so colour edges get hanging dots
  - `"ntsc-j"`: Sony KV-21SP1 (Japan, 1998), composite: a Trinitron with the 9300 K + 27 MPCD white of Japanese TVs, decoded with a notch filter, so dots crawl
  - `"pal"`: Philips 28PT5105 (Europe, 1999), RGB SCART: a Black Line S slot mask, no composite artefacts, and 50 Hz like a PAL Dreamcast
  - Values from the models' documents and the broadcast standards are used as they are; where no document gives one (mask pitch, beam width, glow), it's an estimate, marked so in the code

The time bar and track list use the Settings screen's rows. Their text and the track name are in the BIOS's own font.

## Install

1. Copy `dc-player.js` and `dc-player.css` into your site.
2. Make the scene into `assets/` (see [The scene](#the-scene)).

Or use **Download (zip)** on the [demo page](https://purplekairi1312.github.io/dc-player/). It has
both files, the extractor, and an example page with the settings you picked there.

## Usage

```html
<link rel="stylesheet" href="dc-player/dc-player.css">

<div id="player" style="max-width: 640px"></div>

<script src="dc-player/dc-player.js"></script>
<script>
  const player = DCPlayer.mount(document.getElementById("player"), {
    assets: "dc-player/assets/",
    tracks: [
      { title: "first track", src: "music/first.mp3", cover: "music/first.jpg" },
      { title: "second track", src: "music/second.mp3" }
    ]
  });
</script>
```

The player fills the width of its element and keeps the console's 4:3 screen.
`cover` only shows on the disc with `disc: "cover"`.

### Options

| Option | Default | What it does |
| --- | --- | --- |
| `tracks` | `[]` | The tracks: `{ title, src, cover }`; `cover` is optional |
| `assets` | `"dc-player/assets/"` | Where the scene is |
| `disc` | `"label"` | `"cover"` shows the track's cover on the disc when it has one |
| `showTitle` | `true` | The track name under the screen |
| `seek` | `false` | the time bar |
| `trackList` | `false` | BACK opens the track list |
| `repeatLit` | `false` | the repeat button stays lit while repeat is on |
| `crt` | `""` | The picture on a TV of the time: `"ntsc"` (Sony KV-27S42), `"ntsc-j"` (Sony KV-21SP1) or `"pal"` (Philips 28PT5105) |
| `onBack` | `null` | Something else for BACK to do (on the console it goes back to the main menu) |
| `onChange` | `null` | Called with `(index, track)` when the track changes |
| `version` | `""` | Added to the scene's addresses, so a new one loads fresh |

### API

| Call | What it does |
| --- | --- |
| `player.load(n)` | Load track `n` (from 0) |
| `player.play()`, `player.pause()`, `player.stop()` | As the buttons |
| `player.setTracks([...])` | Change the list; the numbers follow |
| `player.setOptions({...})` | Change options while it runs |
| `player.audio` | The plain audio element, for anything else |
| `player.index`, `player.tracks` | The current track and the list |

Add the class `still` to `player.root` to stop the motion.

### Keyboard

Click the player first.

| Key | What it does |
| --- | --- |
| Left, Right | Move the cursor between the buttons |
| Enter, Space | Press the button under the cursor |
| Escape | BACK (opens or closes the track list) |
| Up, Down | Move through the track list |
| Left, Right on the time bar | Back or forward 5 seconds |

## The scene

It's © SEGA, so it isn't in this repository. Make it from a BIOS dumped from
your own Dreamcast:

    sh extract/build-flycast.sh
    python3 extract/extract.py --bios ~/bios --flycast flycast-dc-player/build/flycast

`build-flycast.sh` builds the [Flycast](https://github.com/flyinghead/flycast)
emulator (2.7) with a small patch, `extract/flycast-dc-player.patch`:

- it saves what the BIOS draws each frame
- it logs the 3D transforms the BIOS does
- it presses the controller's buttons from a script (`extract/session.txt`)

`extract.py` runs the BIOS on a hidden screen with a silent audio CD and goes
through the CD player's states. Then the scripts in `extract/scene/` work out
the scene from that recording: every object's points and how it moves, the
digits, the buttons lit and unlit. They write it to `assets/scene.json` and
`assets/tex/`. It also reads the ROM font and the Settings screen's fields for
the extras. It takes about 20 minutes and never makes a sound.

Needs GNU/Linux with Xvfb, ffmpeg, ImageMagick, and Python 3 with numpy and
scipy.

## Browser support

Current Firefox, Chrome, Safari, and browsers based on them. It needs WebGL 2.

## License and Sega

- Code: GPL-3.0-or-later, © 2026 purplekairi1312. See `LICENSE`. `extract/flycast-dc-player.patch` changes Flycast, so it's under Flycast's licence, GPL-2.0.
- The console's scene, textures and startup sound: © SEGA. They are not in this repository and not covered by its licence. The extractor makes them from a BIOS dumped from your own console; this project doesn't help get a BIOS any other way. The pictures in `docs/` and the demo page (the `gh-pages` branch) show them.
- The music on the demo page: dolphin sanctuary by purplekairi1312, all rights reserved. [Buy it on Bandcamp](https://passedrecordings.bandcamp.com/track/dolphin-sanctuary).

dc-player is a fan preservation project, not affiliated with or endorsed by SEGA. It wouldn't exist without the people at SEGA who made the Dreamcast and its CD player. SEGA and Dreamcast are trademarks of SEGA Corporation.
