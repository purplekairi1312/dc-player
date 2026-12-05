// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 purplekairi1312
// dc-player: the Dreamcast BIOS CD player, rebuilt from the console's own
// graphics, for playing your own audio on a web page.
//
//   const player = DCPlayer.mount(element, {
//     tracks: [{ title: "night lamp", src: "night lamp.mp3", cover: "cover.jpg" }],
//     assets: "dc-player/assets/",   // where the pieces are
//     disc: "label",                  // "label": the original Dreamcast label (as on the console)
//                                     // "cover": the track's cover when it has one
//     showTitle: true,                // the track name under the screen
//     version: "",                    // added to the graphics' addresses, so a new set loads fresh
//
//   Extras, off by default (the console has neither):
//     seek: true,                     // a time bar under the screen: see and change the position
//     trackList: true,                // BACK opens a list of the tracks over the screen
//     repeatLit: true,                // the repeat button stays lit while repeat is on
//     onBack: function () {}          // or: your own thing for BACK to do
//   });
//   player.load(2); player.play(); player.pause(); player.stop();
//   player.setTracks([...]);           // when the list changes
//   player.setOptions({ disc: "label", showTitle: false });
//
// Keyboard (when the player has focus): left/right moves the cursor like on the
// console, Enter or Space presses the button, as does a click. With trackList on,
// BACK (or Escape) opens the list; up/down and Enter pick a track.
(function () {
  "use strict";

  // Where the BIOS draws each piece on its 640x480 screen (measured from the console).
  const LAYOUT = {
    digits: { track: [[99, 125], [140, 125]], time: [[430, 125], [464, 125], [507, 125], [541, 125]], colon: [497, 125] },
    buttons: {
      back:   [58, 370, 71, 70],
      prev:   [136, 371, 96, 62],
      stop:   [228, 382, 94, 51],
      play:   [316, 370, 96, 62],
      next:   [406, 370, 96, 62],
      repeat: [499, 370, 93, 63]
    },
    order: ["back", "prev", "stop", "play", "next", "repeat"]
  };
  // The centre of each lit pill in its box: it breathes and pops from there (measured on the console).
  const PILL_CENTRE = { back: [35.5, 35], prev: [48, 39.5], stop: [45.5, 28.5], play: [48.5, 40.5], next: [47.5, 40], repeat: [45.5, 40.5] };
  const LABELS = { back: "back", prev: "previous track", stop: "stop", play: "play / pause", next: "next track", repeat: "repeat" };

  function el(tag, cls, parent) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (parent) parent.appendChild(e);
    return e;
  }
  function img(src, cls, parent, x, y) {
    const i = el("img", cls, parent);
    i.src = src; i.alt = "";
    if (x !== undefined) { i.style.left = x + "px"; i.style.top = y + "px"; }
    return i;
  }

  function mount(root, opts) {
    opts = Object.assign({ tracks: [], assets: "dc-player/assets/", disc: "label", showTitle: true, seek: false, trackList: false, repeatLit: false, onBack: null, onChange: null }, opts || {});
    const A = opts.assets.replace(/\/?$/, "/");
    const V = opts.version ? "?v=" + encodeURIComponent(opts.version) : "";  // bump it when the graphics change
    root.classList.add("dcp", "stopped");
    root.tabIndex = 0;
    root.setAttribute("role", "group");
    root.setAttribute("aria-label", "CD player");

    const stage = el("div", "dcp-stage", root);
    img(A + "bg.png" + V, "dcp-bg", stage);

    // the disc
    const scene = el("div", "dcp-scene", stage);
    const spin = el("div", "dcp-spin", el("div", "dcp-turn", el("div", "dcp-tilt", scene)));
    const front = el("div", "dcp-face dcp-front", spin);
    const back = el("div", "dcp-face dcp-back", spin);
    img(A + "rainbow.png" + V, "", back);
    const label = img(A + "label.png" + V, "", front);
    const cover = img("", "dcp-cover", front); cover.hidden = true;
    const ring = el("div", "dcp-ring", front); ring.hidden = true;
    const hub = img(A + "hub.png" + V, "dcp-hub", front);
    hub.style.position = "absolute";

    // the numbers
    const digitImg = (x, y) => img(A + "digit-0.png" + V, "dcp-digit", stage, x, y);
    const trackD = LAYOUT.digits.track.map(p => digitImg(p[0], p[1]));
    const timeD = LAYOUT.digits.time.map(p => digitImg(p[0], p[1]));
    img(A + "digit-colon.png" + V, "", stage, LAYOUT.digits.colon[0], LAYOUT.digits.colon[1]);

    // the buttons
    const lit = {}, btn = {};
    for (const name of LAYOUT.order) {
      const [x, y, w, h] = LAYOUT.buttons[name];
      const [cx, cy] = PILL_CENTRE[name];
      // The pills as the console animates them: recorded loops (pill-*.webp unlit, lit-*.webp lit),
      // 10.5 s each. Without them (an older set) the still lit pictures breathe instead.
      if (name !== "back") {
        const u = img(A + "pill-" + name + ".webp" + V, "dcp-pill", stage, x, y);
        u.addEventListener("error", () => u.remove());
      }
      lit[name] = el("div", "dcp-lit dcp-lit-" + name, stage);
      Object.assign(lit[name].style, { left: x + "px", top: y + "px", width: w + "px", height: h + "px", transformOrigin: cx + "px " + cy + "px" });
      const li = img("", "", lit[name], 0, 0);
      li.dataset.anim = A + "lit-" + name + ".webp" + V;
      li.dataset.still = A + "lit-" + name + ".png" + V;
      li.addEventListener("error", () => {      // no loop in this set: the still picture, breathing
        if (li.src.indexOf(".webp") < 0) return;
        li.dataset.noLoop = "1"; li.src = li.dataset.still; lit[name].classList.add("breathe");
      });
      lit[name].addEventListener("animationend", (e) => { if (e.animationName === "dcp-pop") lit[name].classList.remove("pop"); });
      const b = el("button", "dcp-btn", stage);
      b.type = "button"; b.tabIndex = -1;
      b.setAttribute("aria-label", LABELS[name]);
      Object.assign(b.style, { left: x + "px", top: y + "px", width: w + "px", height: h + "px" });
      b.addEventListener("mouseenter", () => setCursor(name));
      b.addEventListener("click", () => { setCursor(name); press(name); root.focus({ preventScroll: true }); });
      btn[name] = b;
    }
    // the repeat mode, shown as on the console: a small pill beside the track number
    // ("1" and arrows: this track again; arrows alone: the whole list again)
    const repeatIcon = img("", "dcp-repeat", stage, 195, 147);
    repeatIcon.hidden = true;
    btn.repeat.setAttribute("aria-label", "repeat: off");

    const spacer = el("div", "", root);

    // ---- the extras, drawn on the console's screen with its own parts ----
    // Text in the BIOS's ROM font (12x24, read from dc_boot.bin by the extractor),
    // light grey with a dark shadow, as the Settings screen writes it.
    const font = new Image();
    font.src = A + "font.png" + V;
    const pending = [];
    font.addEventListener("load", () => pending.splice(0).forEach(f => f()));
    function text(canvas, str, maxChars) {
      str = String(str || "");
      if (maxChars && str.length > maxChars) str = str.slice(0, maxChars - 3) + "...";
      const draw = () => {
        canvas.width = str.length * 12 + 1; canvas.height = 25;
        const g = canvas.getContext("2d");
        g.clearRect(0, 0, canvas.width, canvas.height);
        const tint = (col, dx, dy) => {
          const t = document.createElement("canvas"); t.width = canvas.width; t.height = canvas.height;
          const h = t.getContext("2d");
          [...str].forEach((ch, k) => {
            let c = ch.charCodeAt(0), n = c >= 32 && c < 128 ? c - 32 : c >= 160 && c < 256 ? 96 + c - 160 : 31;
            h.drawImage(font, (n % 16) * 12, Math.floor(n / 16) * 24, 12, 24, k * 12, 0, 12, 24);
          });
          h.globalCompositeOperation = "source-in"; h.fillStyle = col; h.fillRect(0, 0, t.width, t.height);
          g.drawImage(t, dx, dy);
        };
        tint("#333333", 1, 1);
        tint("#cccccc", 0, 0);
      };
      if (font.complete && font.naturalWidth) draw(); else pending.push(draw);
      return canvas;
    }

    // the track list (trackList: true): Settings-screen rows over the sky, opened by BACK
    const list = el("div", "dcp-list", stage);
    list.hidden = true;
    img(A + "bg-list.png" + V, "dcp-list-bg", list, 0, 0);
    const listBox = el("div", "dcp-list-rows", list);
    let listTop = 0;
    const ROW0 = 40, PITCH = 78, SHOWN = 4;

    // the time bar (seek: true): a slim Settings row under the buttons; the lit field fills as it plays
    const seek = el("div", "dcp-seek", stage);
    const seekNow = text(el("canvas", "dcp-text dcp-seek-now", seek), "0:00");
    const seekBar = el("div", "dcp-seek-field", seek);
    seekBar.tabIndex = 0;
    seekBar.setAttribute("role", "slider");
    seekBar.setAttribute("aria-label", "position in the track");
    img(A + "field.png" + V, "dcp-field", seekBar, 0, 0);
    const seekFill = el("div", "dcp-seek-fill", seekBar);
    img(A + "field-lit.png" + V, "dcp-field", seekFill, 0, 0);
    const seekEnd = text(el("canvas", "dcp-text dcp-seek-end", seekBar), "--:--");
    seek.hidden = !opts.seek;

    const title = el("div", "dcp-title", root);
    title.hidden = !opts.showTitle;
    const audio = new Audio();
    audio.preload = "none";

    let tracks = [], index = 0, repeat = 0, cursor = "play";   // repeat: 0 off, 1 this track, 2 all

    function setDigits(list, text) {
      for (let k = 0; k < list.length; k++) list[k].src = A + "digit-" + text[k] + ".png" + V;
    }
    function two(n) { n = Math.max(0, Math.floor(n)); return (n < 10 ? "0" : "") + (n % 100); }
    function showTime() {
      const t = audio.currentTime || 0;
      setDigits(timeD, two(t / 60) + two(t % 60));
    }
    function setCursor(name) {
      cursor = name;
      // with repeatLit on, the repeat button also stays lit while a repeat mode is on
      for (const n in lit) {
        const on = n === name || (n === "repeat" && opts.repeatLit && repeat > 0);
        const li = lit[n].firstChild;
        const still = root.classList.contains("still") || matchMedia("(prefers-reduced-motion: reduce)").matches;
        const want = still ? li.dataset.still : li.dataset.anim;       // a lit loop loads the first time it lights up
        if (on && !li.dataset.noLoop && li.getAttribute("src") !== want) li.src = want;
        lit[n].classList.toggle("on", on);
      }
    }
    function state(s) {
      root.classList.remove("stopped", "playing", "paused");
      root.classList.add(s);
    }
    function clock(t) {
      if (!isFinite(t) || t < 0) t = 0;
      t = Math.floor(t);
      const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, sec = t % 60;
      return (h ? h + ":" + (m < 10 ? "0" : "") : "") + m + ":" + (sec < 10 ? "0" : "") + sec;
    }
    let dragging = false, dragTo = 0;
    function showSeek() {
      const d = audio.duration, t = dragging ? dragTo * (d || 0) : audio.currentTime;
      text(seekNow, clock(t));
      text(seekEnd, isFinite(d) ? clock(d) : "--:--");
      const f = isFinite(d) && d > 0 ? Math.min(1, t / d) : 0;
      seekFill.style.width = (f * 100) + "%";
      seekBar.setAttribute("aria-valuetext", clock(t) + (isFinite(d) ? " of " + clock(d) : ""));
    }
    function seekTo(f) {
      f = Math.max(0, Math.min(1, f));
      if (!audio.src) load(index);
      const go = () => { audio.currentTime = f * audio.duration; showTime(); showSeek(); };
      if (isFinite(audio.duration)) go(); else { audio.preload = "metadata"; audio.addEventListener("loadedmetadata", go, { once: true }); audio.load(); }
    }
    function fraction(e) { const r = seekBar.getBoundingClientRect(); return (e.clientX - r.left) / r.width; }
    seekBar.addEventListener("pointerdown", (e) => {
      dragging = true; dragTo = fraction(e); seekBar.setPointerCapture(e.pointerId); showSeek(); e.preventDefault();
    });
    seekBar.addEventListener("pointermove", (e) => { if (dragging) { dragTo = Math.max(0, Math.min(1, fraction(e))); showSeek(); } });
    seekBar.addEventListener("pointerup", () => { if (dragging) { dragging = false; seekTo(dragTo); } });
    seekBar.addEventListener("keydown", (e) => {
      const d = audio.duration;
      if (!isFinite(d)) return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        seekTo((audio.currentTime + (e.key === "ArrowRight" ? 5 : -5)) / d); e.preventDefault();
      }
    });

    function placeRows() {
      [...listBox.children].forEach((row, k) => { row.style.top = (ROW0 + (k - listTop) * PITCH) + "px"; row.hidden = k < listTop || k >= listTop + SHOWN; });
    }
    function litRow(k) {
      [...listBox.children].forEach((row, j) => row.classList.toggle("on", j === k));
      if (k < listTop) listTop = k; else if (k >= listTop + SHOWN) listTop = k - SHOWN + 1;
      placeRows();
    }
    function openList(open) {
      list.hidden = !open;
      root.classList.toggle("listing", open);
      if (!open) return;
      listBox.textContent = "";
      tracks.forEach((t, k) => {
        const row = el("button", "dcp-row", listBox);
        row.type = "button";
        row.setAttribute("aria-label", (k + 1) + ". " + (t.title || "track " + (k + 1)));
        el("span", "dcp-row-bar", row);
        text(el("canvas", "dcp-text dcp-row-num", row), (k < 9 ? "0" : "") + (k + 1));
        const f = el("span", "dcp-row-field", row);
        img(A + "field.png" + V, "dcp-field", f, 0, 0);
        img(A + "field-lit.png" + V, "dcp-field dcp-field-lit", f, 0, 0);
        text(el("canvas", "dcp-text dcp-row-title", f), t.title || "track " + (k + 1), 28);
        row.addEventListener("mouseenter", () => litRow(k));
        row.addEventListener("focus", () => litRow(k));
        row.addEventListener("click", () => { load(k); play(); openList(false); root.focus({ preventScroll: true }); });
      });
      listTop = Math.max(0, Math.min(index, tracks.length - SHOWN));
      litRow(index);
      const on = listBox.children[index];
      if (on) on.focus({ preventScroll: true });
    }
    list.addEventListener("wheel", (e) => {
      if (tracks.length <= SHOWN) return;
      listTop = Math.max(0, Math.min(tracks.length - SHOWN, listTop + (e.deltaY > 0 ? 1 : -1)));
      placeRows(); e.preventDefault();
    }, { passive: false });

    function fit() {
      const s = root.clientWidth / 640;
      stage.style.transform = "scale(" + s + ")";
      spacer.style.height = (480 * s) + "px";
    }

    function showDisc(t) {
      const useCover = opts.disc === "cover" && t.cover;
      cover.hidden = ring.hidden = !useCover;
      label.hidden = !!useCover;
      if (useCover) cover.src = t.cover;
    }
    function load(i) {
      if (!tracks.length) return;
      index = (i + tracks.length) % tracks.length;
      const t = tracks[index];
      audio.src = t.src;
      setDigits(trackD, two(index + 1));
      showDisc(t);
      title.textContent = t.title || "";
      showTime();
      showSeek();
      if (opts.onChange) opts.onChange(index, t);
    }
    function play() { if (!tracks.length) return; if (!audio.src) load(index); audio.play().catch(() => {}); }
    function pause() { audio.pause(); }
    function stop() { audio.pause(); try { audio.currentTime = 0; } catch (e) {} state("stopped"); showTime(); }
    function pop(name) {      // the console pops a button when pressed
      const l = lit[name];
      l.classList.remove("pop"); void l.offsetWidth; l.classList.add("pop");
    }
    function press(name) {
      pop(name);
      if (name === "play") { audio.paused ? play() : pause(); }
      else if (name === "stop") stop();
      else if (name === "prev") { const was = !audio.paused; if (audio.currentTime > 3) audio.currentTime = 0; else load(index - 1); if (was) play(); }
      else if (name === "next") { const was = !audio.paused; load(index + 1); if (was) play(); }
      else if (name === "repeat") {
        // off -> this track -> all -> off, as on the console
        repeat = (repeat + 1) % 3;
        repeatIcon.hidden = !repeat;
        if (repeat) repeatIcon.src = A + (repeat === 1 ? "repeat-one.png" : "repeat-all.png") + V;
        btn.repeat.setAttribute("aria-label", "repeat: " + ["off", "this track", "all"][repeat]);
        setCursor(cursor);
      }
      else if (name === "back") { if (opts.onBack) opts.onBack(); else if (opts.trackList) openList(list.hidden); }
    }

    audio.addEventListener("play", () => state("playing"));
    audio.addEventListener("pause", () => { if (audio.currentTime > 0 && !audio.ended) state("paused"); });
    audio.addEventListener("timeupdate", showTime);
    audio.addEventListener("timeupdate", showSeek);
    audio.addEventListener("loadedmetadata", showSeek);
    audio.addEventListener("emptied", showSeek);
    audio.addEventListener("ended", () => {
      if (repeat === 1) { audio.currentTime = 0; play(); }
      else if (index < tracks.length - 1 || repeat === 2) { load(index + 1); play(); }
      else { state("stopped"); load(0); }
    });

    root.addEventListener("keydown", (e) => {
      if (e.target === seekBar) return;      // the arrows move the time bar there
      if (!list.hidden) {
        if (e.key === "Escape" || e.key === "Backspace") { openList(false); root.focus({ preventScroll: true }); e.preventDefault(); }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          const items = [...listBox.children];
          const k = items.indexOf(document.activeElement);
          const n = Math.max(0, Math.min(items.length - 1, k + (e.key === "ArrowDown" ? 1 : -1)));
          if (items[n]) items[n].focus();
          e.preventDefault();
        }
        return;
      }
      if (e.key === "Escape" || e.key === "Backspace") { press("back"); e.preventDefault(); return; }
      const k = LAYOUT.order.indexOf(cursor);
      if (e.key === "ArrowLeft") { setCursor(LAYOUT.order[Math.max(0, k - 1)]); e.preventDefault(); }
      else if (e.key === "ArrowRight") { setCursor(LAYOUT.order[Math.min(LAYOUT.order.length - 1, k + 1)]); e.preventDefault(); }
      else if (e.key === "Enter" || e.key === " ") { press(cursor); e.preventDefault(); }
    });

    // change settings while it runs: setOptions({ disc: "label", showTitle: false })
    function setOptions(o) {
      Object.assign(opts, o || {});
      title.hidden = !opts.showTitle;
      seek.hidden = !opts.seek;
      if (!opts.trackList) openList(false);
      setCursor(cursor);
      if (tracks.length) showDisc(tracks[index]);
      fit();
    }

    function setTracks(list) {
      tracks = (list || []).filter(t => t && t.src);
      if (index >= tracks.length) index = 0;
      if (tracks.length) load(index);
    }

    new ResizeObserver(fit).observe(root);
    setCursor("play");
    setTracks(opts.tracks);
    fit();

    return { load, play, pause, stop, setTracks, setOptions, audio, get index() { return index; }, get tracks() { return tracks; }, root };
  }

  window.DCPlayer = { mount };
})();
