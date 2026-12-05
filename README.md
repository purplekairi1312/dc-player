# dc-player

![The real Dreamcast CD player, recorded from its BIOS: the disc turns while stopped, then lies down and spins when play is pressed](docs/dreamcast.gif)

*The real console's CD player, recorded from its BIOS.*

The Dreamcast's CD player as a web page player, made from the console's own
graphics. It's for preservation: to keep the player as it was, usable outside
the console. You can also use it to play your own music on your site.

**[Live demo](https://purplekairi1312.github.io/dc-player/)**

| dc-player, as on the console | dc-player, with every extra on |
| --- | --- |
| ![dc-player as on the console, playing](docs/preview.png) | ![dc-player with the time bar, repeat and the track name](docs/preview-extras.png) |

## Features

- Graphics cut from the Dreamcast BIOS: background, buttons, digits, disc label, hub
- The disc moves as on the console: it stands and turns when stopped, and lies flat and spins while playing (speeds measured on the console)
- The buttons too: their glassy shimmer and the lit one's breathing are loops recorded from the console, and a pressed button pops as it does there
- Prev, stop, play/pause, next and repeat (off, one track, all), with the console's repeat indicator
- Arrow keys and Enter work like the controller's d-pad and A button
- One JavaScript file and one CSS file, no dependencies or build step

### Extras

Off by default, since the console doesn't have them:

- Your cover art on the disc instead of the Dreamcast label (`disc: "cover"`)
- A time bar under the buttons (`seek: true`)
- A track list, opened with BACK (`trackList: true`)
- The repeat button staying lit while repeat is on (`repeatLit: true`)

The time bar and track list use the Settings screen's rows and the BIOS's own font.

## Install

1. Copy `dc-player.js` and `dc-player.css` into your site.
2. Make the graphics into `assets/` (see [The graphics](#the-graphics)).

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
| `assets` | `"dc-player/assets/"` | Where the graphics are |
| `disc` | `"label"` | Extra: `"cover"` shows the track's cover on the disc when it has one |
| `showTitle` | `true` | The track name under the screen |
| `seek` | `false` | Extra: the time bar |
| `trackList` | `false` | Extra: BACK opens the track list |
| `repeatLit` | `false` | Extra: the repeat button stays lit while repeat is on |
| `onBack` | `null` | Something else for BACK to do (on the console it goes back to the main menu) |
| `onChange` | `null` | Called with `(index, track)` when the track changes |
| `version` | `""` | Added to the graphics' addresses, so a new set loads fresh |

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

## The graphics

They are © SEGA, so they are not in this repository. Make them from a BIOS
dumped from your own Dreamcast:

    python3 extract/extract.py --bios ~/bios --flycast ~/Applications/flycast.AppImage

It runs the BIOS in the [Flycast](https://github.com/flyinghead/flycast)
emulator on a hidden screen with a silent audio CD. It saves the textures the
BIOS loads, records the CD player and Settings screens, cuts the pieces from
them into `assets/`, and reads the ROM font from the BIOS. It takes a few
minutes and never makes a sound.

Needs GNU/Linux with Xvfb, ffmpeg, ImageMagick, Python 3, and xdotool (or the
python-xlib module). Tested with Flycast 2.7.

## Browser support

Current Firefox, Chrome, Safari, and browsers based on them. It uses CSS 3D
transforms, canvas and the audio element.

## License and Sega

- Code: GPL-3.0-or-later, © 2026 purplekairi1312. See `LICENSE`.
- The console's graphics and startup sound: © SEGA. They are not in this repository and not covered by its licence. The extractor makes them from a BIOS dumped from your own console; this project doesn't help get a BIOS any other way. The pictures in `docs/` and the demo page (the `gh-pages` branch) show them.
- The music on the demo page: dolphin sanctuary by purplekairi1312, all rights reserved. [Buy it on Bandcamp](https://passedrecordings.bandcamp.com/track/dolphin-sanctuary).

dc-player is a fan preservation project, not affiliated with or endorsed by SEGA. It wouldn't exist without the people at SEGA who made the Dreamcast and its CD player. SEGA and Dreamcast are trademarks of SEGA Corporation.
