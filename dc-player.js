// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 purplekairi1312
// dc-player: the Dreamcast BIOS CD player for web pages. It draws the console's own
// 3D scene (its models, textures and motion, read from the BIOS) with WebGL, and
// plays your own audio.
//
//   const player = DCPlayer.mount(element, {
//     tracks: [{ title: "night lamp", src: "night lamp.mp3", cover: "cover.jpg" }],
//     assets: "dc-player/assets/",   // where the scene and its textures are
//     disc: "label",                  // "label": the Dreamcast label
//                                     // "cover": the track's cover when it has one
//     showTitle: true,                // the track name under the screen
//     version: "",                    // added to the assets' addresses, so a new set loads fresh
//
//   Extras, off by default:
//     seek: true,                     // a time bar under the screen: see and change the position
//     trackList: true,                // BACK opens a list of the tracks over the screen
//     repeatLit: true,                // the repeat button stays lit while repeat is on
//     crt: "ntsc",                    // CRT filter: "ntsc", "ntsc-j" or "pal"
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

  // ======================================================================
  // The scene: the BIOS's CD player screen, drawn the way the Dreamcast's
  // PowerVR chip draws it. Data (assets/scene.json) comes from the console:
  // every object's points, its matrix and its motion rule, every polygon with
  // its colours, texture and settings. Angles are in the BIOS's own unit,
  // 65536 to a turn, and everything moves per frame at 60 frames a second.
  // ======================================================================
  const UNIT = Math.PI * 2 / 65536;
  const ORDER = ["back", "prev", "stop", "play", "next", "repeat"];

  const VS = `#version 300 es
in vec3 pos; in vec4 base; in vec4 offs; in vec2 uv;
uniform float halfW;                         // half the picture's width in BIOS pixels: 320, or more in widescreen
out vec4 vbase; out vec4 voffs; out vec2 vuv;
flat out vec4 fbase; flat out vec4 foffs;     // flat shading: the triangle's last vertex
void main() {
  float w = 1.0 / pos.z;                       // pos.z holds 1/w, as on the PowerVR
  vec2 ndc = vec2((pos.x - 320.0) / halfW, 1.0 - pos.y / 240.0);
  vbase = base; voffs = offs; vuv = uv; fbase = base; foffs = offs;
  float d = log2(1.0 + max(100000.0 * pos.z, -0.999999)) / 34.0;   // nearer wins (GEQUAL)
  gl_Position = vec4(ndc * w, d * w, w);
}`;
  const FS = `#version 300 es
precision highp float;
in vec4 vbase; in vec4 voffs; in vec2 vuv;
flat in vec4 fbase; flat in vec4 foffs;
uniform sampler2D tex; uniform int textured, shad, useAlpha, ignoreTexA, offset, alphaTest, flatShade;
out vec4 o;
void main() {
  vec4 color = flatShade == 1 ? fbase : vbase, off = flatShade == 1 ? foffs : voffs;
  if (useAlpha == 0) color.a = 1.0;
  if (textured == 1) {
    vec4 t = texture(tex, vuv);
    if (ignoreTexA == 1) t.a = 1.0;
    if (shad == 0) color = t;                                   // the PowerVR's four ways to mix
    else if (shad == 1) { color.rgb *= t.rgb; color.a = t.a; }  // texture and vertex colour
    else if (shad == 2) color.rgb = mix(color.rgb, t.rgb, t.a);
    else color *= t;
    if (offset == 1) color.rgb += off.rgb;
  }
  if (alphaTest == 1) { if (color.a <= 0.0) discard; color.a = 1.0; }
  o = color;
}`;

  const mul = (A, B) => A.map(r => [0, 1, 2].map(j => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
  const transpose = A => [0, 1, 2].map(i => [0, 1, 2].map(j => A[j][i]));
  const rotY = a => [[Math.cos(a), 0, Math.sin(a)], [0, 1, 0], [-Math.sin(a), 0, Math.cos(a)]];
  const rotX = a => [[1, 0, 0], [0, Math.cos(a), -Math.sin(a)], [0, Math.sin(a), Math.cos(a)]];
  const rotZ = a => [[Math.cos(a), -Math.sin(a), 0], [Math.sin(a), Math.cos(a), 0], [0, 0, 1]];
  function axisAngle(ax, a) {
    const [x, y, z] = ax, c = Math.cos(a), s = Math.sin(a), t = 1 - c;
    return [[t * x * x + c, t * x * y - s * z, t * x * z + s * y],
            [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
            [t * x * z - s * y, t * y * z + s * x, t * z * z + c]];
  }
  const discMatrix = d => mul(mul(rotY(d.turn * UNIT), rotX(d.tilt * UNIT)), rotZ(d.spin * UNIT));
  // the console's stop: the disc stands up again in 8 steps (the BIOS moves it twice a frame)
  const STOP_STEPS = [[0, -768, -1492]].concat(Array(7).fill([0, -1536, -936]), [[-140, -768, 32]]);

  function createScene(canvas, S, texUrl) {
    const gl = canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: false });   // blending reads the screen's alpha, as on the PowerVR
    if (!gl) return null;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog); gl.useProgram(prog);
    const vao = gl.createVertexArray();
    const U = {};
    for (const n of ["textured", "shad", "useAlpha", "ignoreTexA", "offset", "alphaTest", "flatShade", "halfW"]) U[n] = gl.getUniformLocation(prog, n);
    let SW = 640;   // the picture's width in BIOS pixels: 640, wider for widescreen fullscreen
    const SRC = [gl.ZERO, gl.ONE, gl.DST_COLOR, gl.ONE_MINUS_DST_COLOR, gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.DST_ALPHA, gl.ONE_MINUS_DST_ALPHA];
    const DST = [gl.ZERO, gl.ONE, gl.SRC_COLOR, gl.ONE_MINUS_SRC_COLOR, gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.DST_ALPHA, gl.ONE_MINUS_DST_ALPHA];

    // ---- textures, as the polygon's settings say (clamp, mirror, filter)
    const texCache = {};
    let loading = 0;
    let ids = 0;
    function texture(hash, tsp, art) {     // art: a canvas to use instead of the BIOS's texture
      const id = art ? (art.dcpId || (art.dcpId = "art" + (++ids))) : hash;
      const key = id + ":" + tsp.clampu + tsp.clampv + tsp.flipu + tsp.flipv + tsp.filter;
      if (texCache[key]) return texCache[key];
      const t = gl.createTexture(); texCache[key] = t;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
      const wrap = (c, f) => c ? gl.CLAMP_TO_EDGE : (f ? gl.MIRRORED_REPEAT : gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap(tsp.clampu, tsp.flipu));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap(tsp.clampv, tsp.flipv));
      const filt = tsp.filter ? gl.LINEAR : gl.NEAREST;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filt); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filt);
      const upload = im => {
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);          // the textures are stored upside down
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im);
      };
      if (art) { upload(art); return t; }
      const im = new Image();
      im.onload = () => { upload(im); loading--; };
      im.onerror = () => { loading--; };
      loading++; im.src = texUrl(hash);
      return t;
    }
    let swap = {};          // texture hash -> canvas (the cover on the disc)
    function setPoly(p, list) {
      const t = p.tsp, textured = p.pcw.texture && p.tex;
      gl.uniform1i(U.textured, textured ? 1 : 0);
      gl.uniform1i(U.shad, t.shad); gl.uniform1i(U.useAlpha, t.usealpha); gl.uniform1i(U.ignoreTexA, t.ignoretexa);
      gl.uniform1i(U.offset, p.pcw.offset); gl.uniform1i(U.alphaTest, list === "pt" ? 1 : 0);
      gl.uniform1i(U.flatShade, p.pcw.gouraud === 0 ? 1 : 0);
      if (textured) gl.bindTexture(gl.TEXTURE_2D, texture(p.tex, t, swap[p.tex]));
      if (list === "op") gl.disable(gl.BLEND);
      else { gl.enable(gl.BLEND); gl.blendFunc(SRC[t.src], DST[t.dst]); }
    }
    const B = {};
    function attr(name, data, size, type, norm) {
      if (!B[name]) B[name] = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, B[name]); gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      const l = gl.getAttribLocation(prog, name); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, size, type, norm, 0, 0);
    }

    // ---- the scene's vertices: each linked to an object's point, or fixed on the screen
    const D = S.digits, BT = S.buttons;
    const isButtonObj = o => {
      const T = o.matrix.slice(0, 3).map(r => r[3]);
      return Math.abs(T[1] - 14.84) < 0.05 && T[2] > 349 && T[2] < 353 && T[0] > -15;
    };
    const T3 = o => o.matrix.slice(0, 3).map(r => r[3]);
    const isDiscObj = o => !!(o.rule && !o.rule.varies && o.rule.camRate === -280);
    const isHudObj = o => { const T = T3(o); return T[1] < 0 && T[2] < 346; };
    const isDigitTri = (p, vs) => {
      if (p.tex) return false;
      const xs = vs.map(v => v.s[0]), ys = vs.map(v => v.s[1]);
      if (Math.min(...ys) < D.rows[0] - 4 || Math.max(...ys) > D.rows[1] + 4) return false;
      if (Math.max(...xs) - Math.min(...xs) > 45) return false;
      const cx = (xs[0] + xs[1] + xs[2]) / 3;
      return Object.values(D.cells).some(([a, b]) => cx >= a && cx < b);
    };
    const verts = [], TRI = [], backSpiral = [], backFrame = [];
    S.polys.forEach((p, pi) => {
      const base = verts.length;
      p.v.forEach(v => verts.push(v));
      p.tris.forEach(([a, b, c]) => {
        if (isDigitTri(p, [p.v[a], p.v[b], p.v[c]])) return;                               // drawn live
        if ([a, b, c].some(j => p.v[j].o && isButtonObj(S.objects[p.v[j].o]))) return;   // drawn live
        // the parts the track list covers: the disc and the TRACK and TIME pills (the sky stays)
        const hud = [a, b, c].some(j => { const o = p.v[j].o && S.objects[p.v[j].o]; return o && (isDiscObj(o) || isHudObj(o)); });
        const fl = S.faceLight && !p.pcw.gouraud && S.faceLight[p.tex] && S.faceLight[p.tex][String(p.v[c].c[3])];
        TRI.push({ poly: pi, a: base + a, b: base + b, c: base + c, hud, light: fl || null });
      });
      // BACK's highlight: the spiral (invisible until lit) and the square frame (blinks yellow)
      if (!p.tex && p.list === "tr" && p.v.every(v => v.s[0] > 60 && v.s[0] < 135 && v.s[1] > 375 && v.s[1] < 445)) {
        const c = p.v[0].c.join();
        const to = c === "0,0,0,0" ? backSpiral : c === "51,51,51,192" ? backFrame : null;
        if (to) p.v.forEach((v, j) => to.push(base + j));
      }
    });
    const NV = verts.length;
    const POS = new Float32Array(NV * 3), COL = new Uint8Array(NV * 4), SPC = new Uint8Array(NV * 4), UV = new Float32Array(NV * 2);
    const LINK = verts.map(v => v.o ? [v.o, v.i] : null), ENV = verts.map(v => v.env || 0);
    verts.forEach((v, i) => { POS.set(v.s, i * 3); COL.set(v.c, i * 4); SPC.set(v.f, i * 4); UV.set(v.uv, i * 2); });
    for (const key in S.objects) {
      const o = S.objects[key];
      o.R = o.matrix.slice(0, 3).map(r => r.slice(0, 3)); o.T = o.matrix.slice(0, 3).map(r => r[3]);
      if (o.rule && o.rule.ripple) o.base = o.points.map(p => p.slice());
      o.orig = o.points.map(p => p.slice()); if (o.base) o.base0 = o.base.map(p => p.slice());
      // the background: the water (the ripple plane) and the sky (turning slowly); not the disc, which turns with the camera
      o.big = !!(o.rule && !o.rule.varies && o.rule.camRate === 0 && o.points.length > 100);
    }
    function setWidth(w) {   // widescreen: a wider camera, and the background grown to fill it
      SW = Math.max(640, Math.round(w));
      const extra = SW / 640 - 1;
      for (const key in S.objects) {
        const o = S.objects[key]; if (!o.big) continue;
        const g = 1 + extra * (o.rule.ripple ? 2.4 : 1.3);   // the water is the narrower one: it grows more
        o.points = o.orig.map(([x, y, z]) => [x * g, y * g, z]);
        if (o.base0) o.base = o.base0.map(([x, y, z]) => [x * g, y * g, z]);
      }
    }
    for (const p of S.polys) if (p.pcw.texture && p.tex) texture(p.tex, p.tsp);
    for (const rec of BT.lit.concat([BT.unlit])) for (const t of rec.tris) if (t.pcw.texture && t.tex) texture(t.tex, t.tsp);
    for (const k in BT.icons) texture(BT.icons[k].tex, BT.icons[k].tsp);
    for (const k in S.overlays || {}) for (const t of S.overlays[k]) if (t.pcw.texture && t.tex) texture(t.tex, t.tsp);

    // ---- the disc: its angles, R = RotY(turn) . RotX(tilt) . RotZ(spin)
    const P = S.playing, TR = P.transition;
    const DISC = { turn: 0, tilt: 0, spin: 0, mode: "stopped", step: 0, from: null };
    const parts = Object.values(S.objects).filter(o => o.rule && !o.rule.varies && o.rule.camRate === -280);
    const ref = parts.find(o => o.t0 === 0) || parts[0];
    {
      const R = ref.R;
      DISC.turn = Math.atan2(R[0][2], R[2][2]) / UNIT; DISC.tilt = -Math.asin(R[1][2]) / UNIT; DISC.spin = Math.atan2(R[1][0], R[1][1]) / UNIT;
      const b = { turn: DISC.turn, tilt: DISC.tilt, spin: DISC.spin };
      for (const o of parts) {
        o.disc = true;
        o.discInv = transpose(discMatrix({ turn: b.turn - 280 * o.t0, tilt: b.tilt, spin: b.spin + 1000 * o.t0 }));
      }
    }
    function stepDisc() {
      const d = DISC;
      if (d.mode === "stopped") { d.turn -= 280; d.spin += 1000; d.tilt = 0; }
      else if (d.mode === "starting") {
        const i = ++d.step;
        d.turn = d.from.turn + TR.turnFraction[i] * d.from.dTurn; d.tilt = TR.tiltFraction[i] * P.tilt; d.spin += TR.spinSteps[i - 1];
        if (i >= TR.frames) { d.mode = "playing"; d.step = 0; }
      } else if (d.mode === "stopping") {
        const s = STOP_STEPS[d.step++];
        d.turn += s[0]; d.tilt += s[1]; d.spin += s[2];
        if (d.step >= STOP_STEPS.length) { d.mode = "stopped"; d.step = 0; d.tilt = 0; }
      } else if (d.mode === "playing" || d.mode === "paused") { d.turn = P.turn; d.tilt = P.tilt; d.spin += P.spinRate; }
      // paused looks like playing on the console: the disc spins on, only the clock stops
    }
    function setMode(want, still) {
      const d = DISC;
      if (want === "playing" && (d.mode === "stopped" || d.mode === "stopping")) {
        if (still) { d.mode = "playing"; d.turn = P.turn; d.tilt = P.tilt; return; }
        const dt = ((P.turn - d.turn) % 65536 + 65536) % 65536;
        d.from = { turn: d.turn, dTurn: dt }; d.mode = "starting"; d.step = 0;
      } else if (want === "playing" && d.mode === "paused") d.mode = "playing";
      else if (want === "paused" && d.mode === "playing") d.mode = "paused";
      else if (want === "paused" && (d.mode === "stopped" || d.mode === "stopping")) setMode("playing", still);
      else if (want === "stopped" && (d.mode === "playing" || d.mode === "starting" || d.mode === "paused")) {
        if (still) { d.mode = "stopped"; d.tilt = 0; return; }
        d.turn = P.turn; d.tilt = P.tilt; d.mode = "stopping"; d.step = 0;
      }
    }

    // ---- each frame: every object where the BIOS puts it
    let NOW = 0;
    function pose() {
      const Rd = discMatrix(DISC);
      for (const key in S.objects) {
        const o = S.objects[key], r = o.rule;
        if (!r || r.varies) { o.Rt = o.R; continue; }
        if (o.disc) { o.Rt = mul(mul(Rd, o.discInv), o.R); continue; }
        const dt = NOW - o.t0;
        o.Rt = mul(mul(axisAngle(r.camAxis, r.camRate * UNIT * dt), o.R), axisAngle(r.objAxis, r.objRate * UNIT * dt));
        if (r.ripple) {         // the cloud plane: z = amp * cos(k * r - w * t + phase)
          const rp = r.ripple;
          o.points = o.base.map(([x, y]) => [x, y, rp.amp * Math.cos(rp.k * UNIT * Math.hypot(x, y) - rp.w * UNIT * dt + rp.phase)]);
        }
      }
      const f = S.focal;
      for (let i = 0; i < NV; i++) {
        const l = LINK[i]; if (!l) continue;
        const o = S.objects[l[0]], p = o.points[l[1]], R = o.Rt, T = o.T;
        const X = R[0][0] * p[0] + R[0][1] * p[1] + R[0][2] * p[2] + T[0];
        const Y = R[1][0] * p[0] + R[1][1] * p[1] + R[1][2] * p[2] + T[1];
        const Z = R[2][0] * p[0] + R[2][1] * p[1] + R[2][2] * p[2] + T[2];
        POS[i * 3] = 320 + f * X / Z; POS[i * 3 + 1] = 240 + f * Y / Z; POS[i * 3 + 2] = 1 / Z;
        if (ENV[i] && o.normals && o.normals[l[1]]) {       // reflections: uv = 0.5 * turned normal + 0.5
          const n = o.normals[l[1]];
          UV[i * 2] = 0.5 * (R[0][0] * n[0] + R[0][1] * n[1] + R[0][2] * n[2]) + 0.5;
          UV[i * 2 + 1] = 0.5 * (R[1][0] * n[0] + R[1][1] * n[1] + R[1][2] * n[2]) + 0.5;
        }
      }
      // the console draws one side of the disc or the other: a part shows while the side
      // it was recorded on faces the camera (its normal is the axis it spins around)
      for (const key in S.objects) {
        const o = S.objects[key], r = o.rule;
        if (!(r && !r.varies && r.camRate)) { o.side = 0; continue; }
        const n = r.objAxis, R = o.Rt, T = o.T;
        const w = [0, 1, 2].map(k => R[k][0] * n[0] + R[k][1] * n[1] + R[k][2] * n[2]);
        o.side = -(w[0] * T[0] + w[1] * T[1] + w[2] * T[2]) > 0 ? 1 : -1;
      }
    }
    // the rainbow layers, lit per face as the BIOS does: a light along the view, so
    // d = how much the face turns to the camera; base = ambient + d * diffuse,
    // highlight = spec * (d * d) ^ power; the colour sits on the triangle's last vertex
    const camOf = i => { const Z = 1 / POS[i * 3 + 2]; return [(POS[i * 3] - 320) * Z / S.focal, (POS[i * 3 + 1] - 240) * Z / S.focal, Z]; };
    function lightFaces() {
      for (const t of TRI) {
        const L = t.light; if (!L) continue;
        const A = camOf(t.a), B = camOf(t.b), C = camOf(t.c);
        const u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], v = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const len = Math.hypot(n[0], n[1], n[2]); if (!len) continue;
        const d = Math.abs(n[2]) / len;
        const h = Math.min(1, L.spec * Math.pow(d * d, L.power));
        for (let k = 0; k < 3; k++) COL[t.c * 4 + k] = Math.round(255 * Math.min(1, L.ambient[k] + d * L.diffuse[k]));
        for (let k = 0; k < 3; k++) SPC[t.c * 4 + k] = Math.round(255 * h);
      }
    }
    const shown = t => { const s = S.polys[t.poly].sides; for (const k in s) if (S.objects[k] && S.objects[k].side !== s[k]) return false; return true; };

    // draw a list of screen-space triangles {t: {list, tex, tsp, pcw}, v: [[x, y, 1/w] x3], c, f, uv}
    function drawTris(list) {
      if (!list.length) return;
      const n = list.length * 3, pos = new Float32Array(n * 3), col = new Uint8Array(n * 4), spc = new Uint8Array(n * 4), uv = new Float32Array(n * 2);
      list.forEach((e, k) => { for (let j = 0; j < 3; j++) {
        const i = k * 3 + j; pos.set(e.v[j], i * 3); col.set(e.c[j], i * 4); spc.set(e.f[j], i * 4); uv.set(e.uv[j], i * 2);
      } });
      attr("pos", pos, 3, gl.FLOAT, false); attr("base", col, 4, gl.UNSIGNED_BYTE, true);
      attr("offs", spc, 4, gl.UNSIGNED_BYTE, true); attr("uv", uv, 2, gl.FLOAT, false);
      const order = list.map((e, k) => k).filter(k => list[k].t.list !== "tr").concat(list.map((e, k) => k).filter(k => list[k].t.list === "tr"));
      const key = t => t.key || (t.key = JSON.stringify([t.list, t.tex, t.tsp, t.pcw]));
      let start = 0;
      for (let r = 1; r <= order.length; r++) {
        if (r < order.length && order[r] === order[r - 1] + 1 && key(list[order[r]].t) === key(list[order[start]].t)) continue;
        const t = list[order[start]].t;
        gl.depthMask(t.list !== "tr"); setPoly(t, t.list);
        gl.drawArrays(gl.TRIANGLES, order[start] * 3, (order[r - 1] - order[start] + 1) * 3);
        start = r;
      }
    }

    // ---- the buttons: the console's lit button (one recording per phase of its 30-frame
    // rocking) and an unlit one, linked to the pill and icon points, drawn at each button's place
    function buttonTris(st) {
      const out = [], phase = ((999 + NOW) % 30 + 30) % 30;
      BT.x.forEach((x, i) => {
        const name = BT.order[i];
        const lit = st.cursor === name || (name === "repeat" && st.repeatLit && st.repeat > 0);
        const rec = lit ? (BT.lit.find(e => e.phase === phase) || BT.lit[0]) : BT.unlit;
        const k = st.press && st.press.name === name ? NOW - st.press.t - 1 : -1;
        const pop = k >= 0 && k <= 4 ? 1.64 - 0.156 * k : 1;   // a pressed button grows and shrinks back
        const C = rec.pose.pill.map(r => r[3]);
        const dx = x - (lit ? BT.litX : BT.unlitX);
        for (const t of rec.tris) {
          const m = rec.pose[t.obj]; if (!m) continue;
          const v = t.v.map(w => {
            const p = BT.points[t.obj][w.i];
            let X = m[0][0] * p[0] + m[0][1] * p[1] + m[0][2] * p[2] + m[0][3] + dx;
            let Y = m[1][0] * p[0] + m[1][1] * p[1] + m[1][2] * p[2] + m[1][3];
            let Z = m[2][0] * p[0] + m[2][1] * p[1] + m[2][2] * p[2] + m[2][3];
            if (pop !== 1) { X = x + pop * (X - x); Y = C[1] + pop * (Y - C[1]); Z = C[2] + pop * (Z - C[2]); }
            return [320 + S.focal * X / Z, 240 + S.focal * Y / Z, 1 / Z];
          });
          const ic = t.obj === "icon" && BT.icons[name];
          const tt = ic ? (t["icon:" + name] || (t["icon:" + name] = Object.assign({}, t, { tex: ic.tex, tsp: ic.tsp, key: null }))) : t;
          out.push({ t: tt, v, c: t.v.map(w => w.c), f: t.v.map(w => w.f), uv: t.v.map(w => w.uv) });
        }
      });
      return out;
    }
    // ---- TRACK and TIME: the BIOS's own digit shapes, in their places
    const minx = g => Math.min(...g.flatMap(t => t.v.map(v => v[0])));
    if (D.shift.track1 === undefined && D.trackOne.length) D.shift.track1 = minx(D.trackOne) - minx(D.glyphs[1]);
    function digitTris(st) {
      const secs = Math.max(0, Math.floor(st.seconds)), mm = Math.floor(secs / 60) % 100, ss = secs % 60, tr = st.track % 100;
      const want = { time0: Math.floor(mm / 10), time1: mm % 10, time2: Math.floor(ss / 10), time3: ss % 10, track0: Math.floor(tr / 10), track1: tr % 10 };
      const out = [];
      const add = (t, dx) => out.push({ t: t.m || (t.m = { list: "tr", tex: "", tsp: t.tsp, pcw: t.pcw }), v: t.v.map(v => [v[0] + dx, v[1], v[2]]), c: t.c, f: t.f, uv: [[0, 0], [0, 0], [0, 0]] });
      for (const cell in want) {
        const sh = D.shift[cell]; if (sh === undefined) continue;
        for (const t of D.glyphs[want[cell]]) add(t, sh);
      }
      for (const t of D.colon) add(t, 0);
      return out;
    }
    const overlay = name => ((S.overlays || {})[name] || []).map(t => ({ t, v: t.v, c: t.c, f: t.f, uv: t.uv }));

    // target: null for the page, or a framebuffer (the CRT picture's input)
    function draw(st, target) {
      pose();
      lightFaces();
      gl.bindFramebuffer(gl.FRAMEBUFFER, target || null);
      gl.useProgram(prog); gl.bindVertexArray(vao); gl.activeTexture(gl.TEXTURE0);
      gl.viewport(0, 0, SW, 480); gl.uniform1f(U.halfW, SW / 2);
      gl.depthMask(true); gl.disable(gl.BLEND);
      gl.clearColor(0, 0, 0, 1); gl.clearDepth(0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.GEQUAL);
      const onBack = st.cursor === "back", blink = ((1000 + NOW - 10) % 16 + 16) % 16 < 8;   // the console's 16-frame blink
      for (const i of backSpiral) COL.set(onBack ? [240, 32, 0, 208] : [0, 0, 0, 0], i * 4);
      for (const i of backFrame) COL.set(onBack && blink ? [204, 204, 0, 255] : [51, 51, 51, 192], i * 4);
      attr("pos", POS, 3, gl.FLOAT, false); attr("base", COL, 4, gl.UNSIGNED_BYTE, true);
      attr("offs", SPC, 4, gl.UNSIGNED_BYTE, true); attr("uv", UV, 2, gl.FLOAT, false);
      // opaque and punch-through first, then the see-through triangles back to front
      const z = i => POS[i * 3 + 2];
      const near = t => Math.min(z(t.a), z(t.b), z(t.c));   // Flycast's key: the nearest vertex, stable for ties
      const keep = st.listing ? t => !t.hud && shown(t) : shown;
      const opaque = TRI.filter(t => S.polys[t.poly].list !== "tr" && keep(t));
      const clear = TRI.filter(t => S.polys[t.poly].list === "tr" && keep(t))
        .map(t => [t, near(t)]).sort((a, b) => a[1] - b[1]).map(x => x[0]);
      const order = opaque.concat(clear);
      const idx = new Uint32Array(order.length * 3);
      order.forEach((t, k) => { idx[k * 3] = t.a; idx[k * 3 + 1] = t.b; idx[k * 3 + 2] = t.c; });
      if (!B.idx) B.idx = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, B.idx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.DYNAMIC_DRAW);
      let start = 0;
      gl.depthMask(true);
      for (let k = 1; k <= order.length; k++) {
        if (k === order.length || order[k].poly !== order[start].poly) {
          const p = S.polys[order[start].poly];
          if (p.list === "tr") gl.depthMask(false);
          setPoly(p, p.list);
          gl.drawElements(gl.TRIANGLES, (k - start) * 3, gl.UNSIGNED_INT, start * 12);
          start = k;
        }
      }
      if (st.repeat === 1 && !st.listing) drawTris(overlay("repeatOne"));
      if (st.repeat === 2 && !st.listing) drawTris(overlay("repeatAll"));
      drawTris(buttonTris(st));
      if (!st.listing) drawTris(digitTris(st));
      // the console shows the colours as drawn: make every pixel opaque for the page
      gl.colorMask(false, false, false, true); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.colorMask(true, true, true, true);
    }

    return {
      // one console frame (1/60 s)
      step() { NOW++; stepDisc(); },
      get now() { return NOW; },
      setMode, draw, gl, setWidth, get width() { return SW; },
      setSwap(s) { swap = s || {}; },
      get ready() { return loading === 0; },
      labelTex: S.labelTex || null
    };
  }

  // ======================================================================
  // CRT (an extra): the picture on a TV of the Dreamcast's time and region,
  // with the cable most people used there. Each value is marked (spec) when it
  // comes from the model's documentation or a broadcast standard, and
  // (estimate) where no document gives it.
  //
  //   "ntsc":   Sony KV-27S42, 27" curved Trinitron, sold 1999-2001 (US).
  //             Composite cable. 2-line digital comb filter (spec: CXD2073S,
  //             as in its sister KV-27V42). D65 white (spec: US broadcast).
  //   "ntsc-j": Sony KV-21SP1, 21" Trinitron, made 1998 (Japan). Composite
  //             cable (the AV cable the Dreamcast came with). Notch-filter
  //             decoding (estimate: no document found). 9300 K + 27 MPCD white
  //             (spec: Japanese broadcast).
  //   "pal":    Philips 28PT5105, 28" Black Line S tube with an Invar slot
  //             mask, released May 1999 (spec). RGB SCART, which most PAL
  //             Dreamcasts used: no colour encoding at all. D65 white (spec:
  //             EBU). 50 Hz, like a PAL Dreamcast.
  //
  // The signal (composite): the 640x480 frame is encoded at 4x the colour
  // subcarrier (NTSC 3.579545 MHz, 754 samples a line) with the subcarrier
  // flipping 180 degrees every scanline of a field and every frame (spec),
  // then decoded as the set does it. The tube: 480i fields drawn as Gaussian
  // beams (width: estimate), phosphor persistence (estimate), the mask by its
  // real geometry (pitch: estimate) and a Trinitron's two damper wires (spec).
  // ======================================================================
  const TV = {
    "ntsc":   { cable: "composite", decoder: "comb2", white: [1.0, 1.0, 1.0], mask: "grille", triads: 720, wires: 2, curve: [0.0, 0.045], rate: 60 },
    "ntsc-j": { cable: "composite", decoder: "notch", white: [0.6302, 0.7531, 1.0], mask: "grille", triads: 640, wires: 2, curve: [0.0, 0.05], rate: 60 },
    "pal":    { cable: "rgb", decoder: "", white: [1.0, 1.0, 1.0], mask: "slot", triads: 680, wires: 0, curve: [0.02, 0.02], rate: 50 }
  };
  function createCRT(gl) {
    if (!gl.getExtension("EXT_color_buffer_float")) return null;
    gl.getExtension("OES_texture_float_linear");
    const FULL = `#version 300 es
void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;
    const HEAD = `#version 300 es
precision highp float;
const float PI = 3.14159265;
uniform float frame, W;
out vec4 o;
// the NTSC subcarrier's phase at sample n of frame line l (0 = top). In 480i the next scanline of
// the same field is two frame lines down: 227.5 cycles a line flip it 180 degrees per field line,
// and an odd number of half cycles a frame flips it every frame. 33 degrees: the I axis.
float phase(float n, float l) { return PI * 0.5 * n + PI * (floor(l / 2.0) + frame) + 0.576; }
float lp(float k, float f, float R) {          // a windowed-sinc low-pass tap, cutoff f (in samples)
  float x = 2.0 * PI * f * k;
  float s = k == 0.0 ? 2.0 * f : sin(x) / (PI * k);
  return s * (0.5 + 0.5 * cos(PI * k / (R + 1.0)));
}
`;
    const ENC = HEAD + `
uniform sampler2D src;
void main() {
  float n = floor(gl_FragCoord.x), y = gl_FragCoord.y, l = 479.0 - floor(y);
  vec3 c = texture(src, vec2((n + 0.5) / W, y / 480.0)).rgb;
  float Y = dot(c, vec3(0.299, 0.587, 0.114)), p = phase(n, l);
  float I = dot(c, vec3(0.596, -0.274, -0.322)), Q = dot(c, vec3(0.211, -0.523, 0.312));
  o = vec4(Y + I * cos(p) + Q * sin(p), 0.0, 0.0, 1.0);
}`;
    const DEC1 = HEAD + `
uniform sampler2D sig; uniform int comb;
void main() {                     // separating brightness (luma) from colour (chroma)
  ivec2 p = ivec2(gl_FragCoord.xy);
  float s = texelFetch(sig, p, 0).r, Y;
  if (comb == 1) {
    // a 2-line comb: the field's line above has the subcarrier flipped, so adding the two lines
    // cancels the colour and subtracting them cancels the brightness (frame line l - 2 = row + 2)
    float up = p.y + 2 < 480 ? texelFetch(sig, ivec2(p.x, p.y + 2), 0).r : s;
    Y = 0.5 * (s + up);
    o = vec4(Y, 0.5 * (s - up), 0.0, 1.0);
    return;
  }
  // a notch: luma low-passed under the 3.58 MHz subcarrier (some of the colour gets through: dot crawl)
  float f = 3.0 / 14.318, R = 12.0, sum = 0.0; Y = 0.0;
  for (float k = -R; k <= R; k++) {
    float h = lp(k, f, R); sum += h;
    Y += h * texelFetch(sig, ivec2(clamp(float(p.x) + k, 0.0, W - 1.0), p.y), 0).r;
  }
  Y /= sum;
  o = vec4(Y, s - Y, 0.0, 1.0);
}`;
    const DEC2 = HEAD + `
uniform sampler2D yc;
void main() {                     // the colour: demodulated with the I (1.3 MHz) and Q (0.5 MHz) bandwidths
  int row = int(gl_FragCoord.y); float l = 479.0 - float(row), n0 = floor(gl_FragCoord.x), R = 28.0;
  float f1 = 1.3 / 14.318, f2 = 0.5 / 14.318;
  vec2 a = vec2(0.0), s = vec2(0.0);
  for (float k = -R; k <= R; k++) {
    float n = clamp(n0 + k, 0.0, W - 1.0);
    float c = texelFetch(yc, ivec2(n, row), 0).g, p = phase(n, l);
    vec2 h = vec2(lp(k, f1, R), lp(k, f2, R)); s += h;
    a += h * c * vec2(cos(p), sin(p)) * 2.0;
  }
  vec2 iq = a / s;
  float Y = texelFetch(yc, ivec2(gl_FragCoord.xy), 0).r;
  vec3 rgb = vec3(Y + 0.956 * iq.x + 0.621 * iq.y, Y - 0.272 * iq.x - 0.647 * iq.y, Y - 1.106 * iq.x + 1.703 * iq.y);
  o = vec4(clamp(rgb, 0.0, 1.0), 1.0);
}`;
    const RGB = HEAD + `
uniform sampler2D src;
void main() { o = vec4(texture(src, gl_FragCoord.xy / vec2(W, 480.0)).rgb, 1.0); }   // RGB SCART: the picture as sent`;
    const TUBE = HEAD + `
uniform sampler2D pic; uniform vec2 size, curve; uniform int field, slot, wires, prog, flatGlass; uniform float triads, lines; uniform vec3 white;
vec3 lin(vec3 c) { return pow(c, vec3(2.4)); }          // the tube's gamma (spec: about 2.4)
vec3 beams(float u, float yl, float fld) {              // one field's two nearest scanlines at line yl
  float step = prog == 1 ? 1.0 : 2.0;                   // progressive: every line in every field
  float base = prog == 1 ? floor(yl) : floor((yl - fld) / 2.0) * 2.0 + fld;
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 2; i++) {
    float L = base + step * float(i);
    if (L < 0.0 || L > lines - 1.0) continue;
    vec3 c = lin(texture(pic, vec2(u, (lines - 1.0 - L + 0.5) / lines)).rgb);
    float sig = mix(0.30, 0.50, sqrt(dot(c, vec3(0.3, 0.6, 0.1))));   // brighter beams are wider (estimate)
    float d = (yl - L) / step;
    acc += c * exp(-0.5 * d * d / (sig * sig)) / (sig * 2.5066);
  }
  return acc;
}
// how much of [a, b] a periodic stripe covers: width w starting at s in each period of 1
float cover(float a, float b, float s, float w) {
  float A = a - s, B = b - s;
  float FA = floor(A) * w + clamp(fract(A), 0.0, w), FB = floor(B) * w + clamp(fract(B), 0.0, w);
  return (FB - FA) / (b - a);
}
void main() {
  vec2 p = gl_FragCoord.xy / size;
  vec2 c = p * 2.0 - 1.0;
  if (flatGlass == 0) {                                 // (flat: the glass is drawn elsewhere, e.g. on a 3D model)
    c.x *= 1.0 + curve.x * c.y * c.y;                   // the glass: a Trinitron is curved left to right only,
    c.y *= 1.0 + curve.y * c.x * c.x;                   // so its top and bottom bow and its sides stay straight
    c *= 0.95;                                          // overscan: a TV hides the picture's edges (estimate: 5%)
  }
  if (abs(c.x) > 1.0 || abs(c.y) > 1.0) { o = vec4(0.0, 0.0, 0.0, 1.0); return; }
  vec2 t = c * 0.5 + 0.5;
  float yl = (1.0 - t.y) * lines - 0.5, f = float(field);
  vec3 col = prog == 1 ? beams(t.x, yl, 0.0)
    : (beams(t.x, yl, f) + 0.35 * beams(t.x, yl, 1.0 - f)) / 1.35;   // this field, the last one fading (estimate)
  col += 0.04 * lin(textureLod(pic, t, 3.0).rgb);       // light scattered in the glass (estimate)
  // the mask by its geometry, averaged over each screen pixel (so it stays right at any size)
  float px = triads / size.x;                            // one screen pixel, in triads
  float a = gl_FragCoord.x * px, b = a + px, w = 0.26;   // phosphor stripes: 26% of a triad each, the rest black (estimate)
  vec3 m = vec3(cover(a, b, 0.04, w), cover(a, b, 0.37, w), cover(a, b, 0.70, w)) / w;
  if (slot == 1) {                                       // a slot mask: slots in columns, every other column shifted half a slot
    float rows = triads * 0.75 / 1.5, py = rows / size.y;  // slot pitch: 1.5 triads tall (estimate)
    float y0 = gl_FragCoord.y * py + 0.5 * mod(floor(a), 2.0);
    m *= cover(y0, y0 + py, 0.0, 0.85) / 0.85;           // 15% bridge between slots (estimate)
  }
  float full = clamp((1.0 / px - 3.0) / 2.0, 0.0, 1.0);  // under 3 pixels a triad the mask can't be drawn: its average instead
  col *= mix(vec3(1.0), m, full) * mix(1.0, 0.82, full);
  if (wires > 0) {                                       // a Trinitron's damper wires, at a third and two thirds of the height
    float h = 1.0 / size.y, ww = 0.0012;
    for (int i = 1; i <= 2; i++) { float y = float(i) / 3.0; col *= 1.0 - 0.3 * clamp(1.0 - abs(t.y - y) / max(ww, h), 0.0, 1.0); }   // a faint shadow (estimate)
  }
  col *= white;                                          // the set's white point
  o = vec4(pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
}`;
    const sh = (type, src) => { const x = gl.createShader(type); gl.shaderSource(x, src); gl.compileShader(x);
      if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; };
    const vs = sh(gl.VERTEX_SHADER, FULL);
    const program = fs => { const p = gl.createProgram(); gl.attachShader(p, vs); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; };
    const P = { enc: program(ENC), dec1: program(DEC1), dec2: program(DEC2), rgb: program(RGB), tube: program(TUBE) };
    const vao = gl.createVertexArray();
    const target = (w, h, fmt, ifmt, type, mip) => {
      const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, type, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { tex, fb, w, h };
    };
    // the console's frame: 640x480, or wider in widescreen fullscreen (resize())
    let SW = 640, scene = null, depth = null;
    function frameTarget(w) {
      if (scene) { gl.deleteTexture(scene.tex); gl.deleteFramebuffer(scene.fb); gl.deleteRenderbuffer(depth); }
      scene = target(w, 480, gl.RGBA, gl.RGBA8, gl.UNSIGNED_BYTE);
      depth = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, 480);
      gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fb); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    }
    frameTarget(640);
    let comp = null, rgb = null;
    function drop(t) { if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); } }
    function pass(p, out, inputs, set) {
      gl.useProgram(p);
      gl.bindFramebuffer(gl.FRAMEBUFFER, out ? out.fb : null);
      inputs.forEach(([name, tex], i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(gl.getUniformLocation(p, name), i); });
      set(n => gl.getUniformLocation(p, n));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    return {
      get target() { return scene.fb; },
      rate: mode => (TV[mode] || TV.ntsc).rate,
      // widescreen: the frame w BIOS pixels wide (the signal and the tube follow)
      resize(w) {
        w = Math.max(640, Math.round(w)); if (w === SW) return;
        SW = w; frameTarget(w);
        if (comp) { drop(comp.sig); drop(comp.yc); drop(comp.pic); comp = null; }
        drop(rgb); rgb = null;
      },
      // any picture (a canvas or image) as the console's frame, instead of the scene
      upload(src) {
        gl.bindTexture(gl.TEXTURE_2D, scene.tex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      },
      // draw the TV picture of the console's frame onto the page's canvas
      // look: { lines: 480, prog: false, flat: false } (the console's 480i on a whole tube)
      render(mode, frame, w, h, look) {
        look = look || {};
        const tv = TV[mode] || TV.ntsc;
        gl.bindVertexArray(vao);
        gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.depthMask(false);
        let pic, W;
        if (tv.cable === "rgb") {
          W = SW; rgb = rgb || target(W, 480, gl.RGBA, gl.RGBA8, gl.UNSIGNED_BYTE, true);
          const common = u => { gl.uniform1f(u("frame"), frame % 2); gl.uniform1f(u("W"), W); };
          gl.viewport(0, 0, W, 480);
          pass(P.rgb, rgb, [["src", scene.tex]], common);
          pic = rgb;
        } else {
          W = Math.round(754 * SW / 640);   // 754 samples for the console's 640 pixels
          comp = comp || { sig: target(W, 480, gl.RED, gl.R32F, gl.FLOAT), yc: target(W, 480, gl.RG, gl.RG32F, gl.FLOAT),
                           pic: target(W, 480, gl.RGBA, gl.RGBA8, gl.UNSIGNED_BYTE, true) };
          const common = u => { gl.uniform1f(u("frame"), frame % 2); gl.uniform1f(u("W"), W); };
          gl.viewport(0, 0, W, 480);
          pass(P.enc, comp.sig, [["src", scene.tex]], common);
          pass(P.dec1, comp.yc, [["sig", comp.sig.tex]], u => { common(u); gl.uniform1i(u("comb"), tv.decoder === "comb2" ? 1 : 0); });
          pass(P.dec2, comp.pic, [["yc", comp.yc.tex]], common);
          pic = comp.pic;
        }
        gl.bindTexture(gl.TEXTURE_2D, pic.tex); gl.generateMipmap(gl.TEXTURE_2D);
        gl.viewport(0, 0, w, h);
        pass(P.tube, null, [["pic", pic.tex]], u => {
          gl.uniform1f(u("frame"), frame % 2); gl.uniform1f(u("W"), W);
          gl.uniform2f(u("size"), w, h); gl.uniform2f(u("curve"), tv.curve[0], tv.curve[1]);
          gl.uniform1i(u("field"), frame % 2); gl.uniform1i(u("slot"), tv.mask === "slot" ? 1 : 0);
          gl.uniform1i(u("wires"), look.flat ? 0 : tv.wires); gl.uniform1f(u("triads"), tv.triads * SW / 640); gl.uniform3fv(u("white"), tv.white);
          gl.uniform1f(u("lines"), look.lines || 480); gl.uniform1i(u("prog"), look.prog ? 1 : 0); gl.uniform1i(u("flatGlass"), look.flat ? 1 : 0);
        });
        gl.activeTexture(gl.TEXTURE0);
      }
    };
  }

  // ======================================================================
  // The player: the page around the scene (buttons to click, the title,
  // the extras) and the audio.
  // ======================================================================
  // Where the buttons are on the 640x480 screen, for clicks.
  const HIT = {
    back: [58, 370, 71, 70], prev: [136, 371, 96, 62], stop: [228, 382, 94, 51],
    play: [316, 370, 96, 62], next: [406, 370, 96, 62], repeat: [499, 370, 93, 63]
  };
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
    opts = Object.assign({ tracks: [], assets: "dc-player/assets/", disc: "label", showTitle: true, seek: false, trackList: false, repeatLit: false, crt: "", fullscreen: false, onBack: null, onChange: null }, opts || {});
    const A = opts.assets.replace(/\/?$/, "/");
    const V = opts.version ? "?v=" + encodeURIComponent(opts.version) : "";
    root.classList.add("dcp", "stopped");
    root.tabIndex = 0;
    root.setAttribute("role", "group");
    root.setAttribute("aria-label", "CD player");

    const stage = el("div", "dcp-stage", root);
    const canvas = el("canvas", "dcp-screen", stage);
    canvas.width = 640; canvas.height = 480;
    const note = el("div", "dcp-note", stage);
    note.hidden = true;

    // the buttons: a hit area over each pill
    const btn = {};
    for (const name of ORDER) {
      const [x, y, w, h] = HIT[name];
      const b = el("button", "dcp-btn", stage);
      b.type = "button"; b.tabIndex = -1;
      b.setAttribute("aria-label", LABELS[name]);
      Object.assign(b.style, { left: x + "px", top: y + "px", width: w + "px", height: h + "px" });
      b.addEventListener("mouseenter", () => setCursor(name));
      b.addEventListener("click", () => { setCursor(name); press(name); root.focus({ preventScroll: true }); });
      btn[name] = b;
    }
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
      if (font.complete && font.naturalWidth) draw(); else pending.push(() => { draw(); if (typeof fit === "function") fit(); });
      return canvas;
    }

    // the track list (trackList: true): Settings-screen rows over the sky, opened by BACK
    const list = el("div", "dcp-list", stage);
    list.hidden = true;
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

    // the track name, in the BIOS's ROM font like the extras (the text itself stays for screen readers)
    const title = el("div", "dcp-title", root);
    title.hidden = !opts.showTitle;
    const titleText = el("span", "dcp-title-text", title);
    const titleImg = el("canvas", "dcp-title-font", title);
    titleImg.setAttribute("aria-hidden", "true");
    function showTitle(str) {
      titleText.textContent = str;
      text(titleImg, str, 50);
      fit();
    }
    const audio = new Audio();
    audio.preload = "none";

    let tracks = [], index = 0, repeat = 0, cursor = "play", mode = "stopped", pressed = null;   // repeat: 0 off, 1 this track, 2 all

    // ---- the scene, once its data is in
    let scene = null;
    const isStill = () => root.classList.contains("still") || matchMedia("(prefers-reduced-motion: reduce)").matches;
    // a browser without WebGL 2 (Tor Browser turns it off) can't draw the scene: say so, and don't
    // download it at all; "make it from your BIOS" is only for a scene that really isn't there
    const cantShow = () => { note.textContent = "This browser can't show the CD player."; note.hidden = false; };
    const missing = new Error("no scene.json");
    let gl2 = false;
    try { gl2 = !!document.createElement("canvas").getContext("webgl2"); } catch (e) { gl2 = false; }
    if (!gl2) cantShow();
    else fetch(A + "scene.json" + V).then(r => { if (r.status === 404) throw missing; if (!r.ok) throw new Error(r.status); return r.json(); }).then(data => {
      scene = createScene(canvas, data, hash => A + "tex/" + hash + ".png" + V);
      if (!scene) { cantShow(); return; }
      scene.setMode(mode === "paused" ? "playing" : mode, true);
      if (mode === "paused") scene.setMode("paused", true);
      showDisc();
      fit();   // the camera's width, in case fullscreen is already on
      run();
    }).catch(e => {
      if (e !== missing) return cantShow();
      note.textContent = "The scene isn't here yet: make it from your BIOS with extract/ (see the README).";
      note.hidden = false;
    });
    // the TV picture (crt: "ntsc", "ntsc-j" or "pal"), made when first wanted
    let crt = null, crtFailed = false;
    const tvMode = () => ["ntsc", "ntsc-j", "pal"].indexOf(opts.crt) >= 0 ? opts.crt : "";
    function tv() {
      if (!tvMode() || !scene || crtFailed) return null;
      if (!crt) {
        try { crt = createCRT(scene.gl); } catch (e) { crt = null; }
        if (crt) crt.resize(scene.width || 640);   // widescreen, when it's already on
        if (!crt) { crtFailed = true; fit(); }   // no CRT here: back to the plain picture's size
      }
      return crt;
    }
    // 60 console frames a second (50 on a PAL TV), whatever the screen's refresh rate
    function run() {
      let t0 = performance.now(), done = 0, rate = 60;
      const tick = () => {
        const r = tvMode() && crt ? crt.rate(tvMode()) : 60;
        if (r !== rate) { rate = r; t0 = performance.now() - done * 1000 / rate; }
        const want = Math.floor((performance.now() - t0) * rate / 1000);
        if (isStill()) { t0 = performance.now() - done * 1000 / rate; }
        else {
          let n = want - done;
          if (n > 120) { done += n - 120; n = 120; }   // after a long pause (a hidden tab), don't race to catch up
          for (; n > 0; n--) { scene.step(); done++; }
        }
        try {
          const c = tv();
          if (c) { scene.draw(look(), c.target); c.render(tvMode(), scene.now, canvas.width, canvas.height); }
          else scene.draw(look(), null);
        }
        catch (e) { note.textContent = "The scene could not be drawn: " + e.message; note.hidden = false; return; }
        requestAnimationFrame(tick);
      };
      tick();
    }
    function look() {
      return { cursor, repeat, repeatLit: opts.repeatLit, press: pressed, listing: !list.hidden, track: index + 1, seconds: mode === "stopped" ? 0 : (audio.currentTime || 0) };
    }

    function setCursor(name) { cursor = name; }
    function state(s) {
      mode = s;
      root.classList.remove("stopped", "playing", "paused");
      root.classList.add(s);
      if (scene) scene.setMode(s, isStill());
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
      const go = () => { audio.currentTime = f * audio.duration; showSeek(); };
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
    // a finger (or a pen) drags the list up and down, a row at a time; a tap still picks a track
    let drag = null;
    list.style.touchAction = "none";   // the page doesn't scroll while the finger is on the list
    list.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" || tracks.length <= SHOWN) return;
      drag = { y: e.clientY, top: listTop, moved: false, id: e.pointerId };
    });
    list.addEventListener("pointermove", (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const row = PITCH * (stage.getBoundingClientRect().width / 640);   // one row, in screen pixels
      const rows = Math.round((drag.y - e.clientY) / row);
      if (rows) drag.moved = true;
      const t = Math.max(0, Math.min(tracks.length - SHOWN, drag.top + rows));
      if (t !== listTop) { listTop = t; placeRows(); }
    });
    const endDrag = (e) => { if (drag && e.pointerId === drag.id) { const m = drag.moved; drag = null; if (m) list.dataset.dragged = "1"; } };
    list.addEventListener("pointerup", endDrag);
    list.addEventListener("pointercancel", endDrag);
    // a drag that moved the list isn't also a tap on the row under the finger
    list.addEventListener("click", (e) => { if (list.dataset.dragged) { delete list.dataset.dragged; e.stopPropagation(); e.preventDefault(); } }, true);

    function fit() {
      // in fullscreen the player fits the screen both ways, centred; on the page, its width
      const fs = isFull();
      const titleH = title.hidden ? 0 : 31;              // the name under the screen, in BIOS pixels
      const s = fs ? Math.min(root.clientWidth / 640, root.clientHeight / (480 + titleH)) : root.clientWidth / 640;
      const top = fs ? Math.max(0, (root.clientHeight - (480 + titleH) * s) / 2) : 0;
      stage.style.transform = "scale(" + s + ")";
      stage.style.left = fs ? ((root.clientWidth - 640 * s) / 2) + "px" : "";
      stage.style.top = fs ? top + "px" : "";
      spacer.style.marginTop = fs ? top + "px" : "";
      spacer.style.height = (480 * s) + "px";
      // widescreen in fullscreen: on a screen wider than 4:3 the scene is drawn wider (up to 21:9),
      // around the console's 640x480 in the middle, instead of bars at the sides
      const SWb = fs ? Math.max(640, Math.min(1138, Math.floor(root.clientWidth / s))) : 640;
      canvas.style.width = SWb > 640 ? SWb + "px" : "";
      canvas.style.left = SWb > 640 ? -(SWb - 640) / 2 + "px" : "";
      if (scene && scene.setWidth && scene.width !== SWb) scene.setWidth(SWb);
      if (crt) crt.resize(SWb);
      // with the TV on, the canvas has the screen's own pixels (the mask and the beams need them)
      const dpr = window.devicePixelRatio || 1;
      const tvOn = tvMode() && !crtFailed;
      const w = tvOn ? Math.min(3840, Math.round(SWb * s * dpr)) : SWb, h = tvOn ? Math.round(w * 480 / SWb) : 480;
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      titleImg.style.height = (25 * s) + "px";            // the font's 24 px rows, at the player's scale
      titleImg.style.width = (titleImg.width * s) + "px";
    }

    // disc: "cover" puts the track's cover where the Dreamcast label is: the label's own
    // picture, with the cover filling the ring between its rim and its hole
    const arts = {};
    let labelImg = null;
    function discArt(src) {
      if (arts[src]) return arts[src];
      return (arts[src] = new Promise(done => {
        const go = () => {
          const cover = new Image();
          cover.crossOrigin = "anonymous";
          cover.onload = () => {
            const N = labelImg.naturalWidth, c = document.createElement("canvas");
            c.width = c.height = N;
            const g = c.getContext("2d");
            g.drawImage(labelImg, 0, 0);
            // the rim and the hole, read from the label's see-through parts along its middle row
            const row = g.getImageData(0, N >> 1, N, 1).data;
            let outer = 0, hole = 0;
            for (let x = 0; x < N / 2; x++) if (row[x * 4 + 3] > 128) { outer = N / 2 - x; break; }
            for (let x = N >> 1; x < N; x++) if (row[x * 4 + 3] > 128) { hole = x - N / 2; break; }
            g.save();
            g.beginPath(); g.arc(N / 2, N / 2, outer - 4, 0, Math.PI * 2); g.arc(N / 2, N / 2, hole + 4, 0, Math.PI * 2, true); g.clip();
            g.translate(N, 0); g.scale(-1, 1);                // stored mirrored, like the label
            const k = Math.max(N / cover.naturalWidth, N / cover.naturalHeight);
            const w = cover.naturalWidth * k, h = cover.naturalHeight * k;
            g.drawImage(cover, (N - w) / 2, (N - h) / 2, w, h);
            g.restore();
            done(c);
          };
          cover.onerror = () => done(null);
          cover.src = src;
        };
        if (labelImg && labelImg.complete) go();
        else {
          labelImg = labelImg || new Image();
          labelImg.addEventListener("load", go, { once: true });
          labelImg.addEventListener("error", () => done(null), { once: true });
          if (!labelImg.src) labelImg.src = A + "tex/" + scene.labelTex + ".png" + V;
        }
      }));
    }
    function showDisc() {
      if (!scene || !scene.labelTex) return;
      const t = tracks[index];
      if (!(opts.disc === "cover" && t && t.cover)) { scene.setSwap({}); return; }
      const want = t.cover;
      discArt(want).then(c => {
        const now = tracks[index];
        if (now && now.cover === want && opts.disc === "cover") scene.setSwap(c ? { [scene.labelTex]: c } : {});
      });
    }
    function load(i) {
      if (!tracks.length) return;
      index = (i + tracks.length) % tracks.length;
      const t = tracks[index];
      audio.src = t.src;
      showDisc();
      showTitle(t.title || "");
      showSeek();
      if (opts.onChange) opts.onChange(index, t);
    }
    function play() { if (!tracks.length) return; if (!audio.src) load(index); audio.play().catch(() => {}); }
    function pause() { audio.pause(); }
    function stop() { audio.pause(); try { audio.currentTime = 0; } catch (e) {} state("stopped"); }
    function press(name) {
      if (name !== "back" && scene) pressed = { name, t: scene.now };   // the console pops a pressed button
      if (name === "play") { audio.paused ? play() : pause(); }
      else if (name === "stop") stop();
      else if (name === "prev") { const was = !audio.paused; if (audio.currentTime > 3) audio.currentTime = 0; else load(index - 1); if (was) play(); }
      else if (name === "next") { const was = !audio.paused; load(index + 1); if (was) play(); }
      else if (name === "repeat") {
        // off -> this track -> all -> off, as on the console
        repeat = (repeat + 1) % 3;
        btn.repeat.setAttribute("aria-label", "repeat: " + ["off", "this track", "all"][repeat]);
      }
      else if (name === "back") { if (opts.onBack) opts.onBack(); else if (opts.trackList) openList(list.hidden); }
    }

    audio.addEventListener("play", () => state("playing"));
    audio.addEventListener("pause", () => { if (audio.currentTime > 0 && !audio.ended) state("paused"); });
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
      const k = ORDER.indexOf(cursor);
      if (e.key === "ArrowLeft") { setCursor(ORDER[Math.max(0, k - 1)]); e.preventDefault(); }
      else if (e.key === "ArrowRight") { setCursor(ORDER[Math.min(ORDER.length - 1, k + 1)]); e.preventDefault(); }
      else if (e.key === "Enter" || e.key === " ") { press(cursor); e.preventDefault(); }
    });

    // fullscreen (an extra, off by default): a corner button over the screen, double-click, or F
    function isFull() { return (document.fullscreenElement || document.webkitFullscreenElement) === root; }
    function fullscreen(on) {
      if (on === undefined) on = !isFull();
      if (on && !isFull()) (root.requestFullscreen || root.webkitRequestFullscreen || function () {}).call(root);
      else if (!on && isFull()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    }
    const fullBtn = el("button", "dcp-full", root);
    fullBtn.type = "button"; fullBtn.title = "fullscreen (F)"; fullBtn.setAttribute("aria-label", "fullscreen");
    fullBtn.hidden = !opts.fullscreen || !(root.requestFullscreen || root.webkitRequestFullscreen);
    fullBtn.addEventListener("click", (e) => { e.stopPropagation(); fullscreen(); root.focus({ preventScroll: true }); });
    canvas.addEventListener("dblclick", () => { if (opts.fullscreen) fullscreen(); });
    root.addEventListener("keydown", (e) => {
      if (opts.fullscreen && (e.key === "f" || e.key === "F") && list.hidden) { fullscreen(); e.preventDefault(); }
    });
    ["fullscreenchange", "webkitfullscreenchange"].forEach(ev => document.addEventListener(ev, () => {
      root.classList.toggle("dcp-is-full", isFull()); fit();
    }));

    // change settings while it runs: setOptions({ disc: "label", showTitle: false })
    function setOptions(o) {
      Object.assign(opts, o || {});
      title.hidden = !opts.showTitle;
      seek.hidden = !opts.seek;
      fullBtn.hidden = !opts.fullscreen || !(root.requestFullscreen || root.webkitRequestFullscreen);
      if (!opts.trackList) openList(false);
      showDisc();
      fit();
    }

    function setTracks(list) {
      tracks = (list || []).filter(t => t && t.src);
      if (index >= tracks.length) index = 0;
      if (tracks.length) load(index);
    }

    new ResizeObserver(fit).observe(root);
    setTracks(opts.tracks);
    fit();

    return { load, play, pause, stop, setTracks, setOptions, fullscreen, audio, get index() { return index; }, get tracks() { return tracks; }, root,
      get _scene() { return scene; } };      // for tests: step the scene by hand
  }

  // the CRT filter on its own, for any picture: const tv = DCPlayer.screen(canvas, "ntsc");
  // then tv.draw(picture) once a frame (tv.rate frames a second). null without WebGL 2.
  // look (optional): { lines: scanlines (480), prog: true for progressive, flat: true for no
  // curved glass, overscan or wires (when the glass is drawn elsewhere, like a 3D model) }
  function screen(canvas, mode, look) {
    const gl = canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: false });
    if (!gl) return null;
    let crt = null;
    try { crt = createCRT(gl); } catch (e) { crt = null; }
    if (!crt) return null;
    let frame = 0;
    return {
      rate: crt.rate(mode),
      draw(src) { crt.upload(src); crt.render(mode, frame++, canvas.width, canvas.height, look); }
    };
  }

  window.DCPlayer = { mount, screen };
})();
