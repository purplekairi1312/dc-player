// Plays dolphin sanctuary on this page without an audio file on the server: the server only
// has demo/track.bin, scrambled. This worker answers demo/dolphin-sanctuary.mp3 by unscrambling
// it here, with range support so seeking works. By purplekairi1312, all rights reserved.
const NAME = "/demo/dolphin-sanctuary.mp3";
let bytes = null;
function load(scope) {
  if (!bytes) bytes = fetch(new URL("demo/track.bin", scope)).then(r => r.arrayBuffer()).then(buf => {
    const d = new Uint8Array(buf).reverse();
    let x = 0x5EA5DC01;
    for (let i = 0; i < d.length; i++) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; x >>>= 0; d[i] ^= x & 255; }
    return d;
  });
  return bytes;
}
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (!url.pathname.endsWith(NAME)) return;
  e.respondWith(load(self.registration.scope).then((d) => {
    const head = { "Content-Type": "audio/mpeg", "Accept-Ranges": "bytes", "Cache-Control": "no-store" };
    const m = /bytes=(\d*)-(\d*)/.exec(e.request.headers.get("Range") || "");
    if (!m) return new Response(d, { status: 200, headers: Object.assign({ "Content-Length": String(d.length) }, head) });
    let start = m[1] === "" ? Math.max(0, d.length - Number(m[2])) : Number(m[1]);
    let end = m[1] !== "" && m[2] !== "" ? Math.min(Number(m[2]), d.length - 1) : d.length - 1;
    if (start >= d.length) return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + d.length } });
    return new Response(d.slice(start, end + 1), { status: 206, headers: Object.assign({
      "Content-Range": "bytes " + start + "-" + end + "/" + d.length, "Content-Length": String(end - start + 1) }, head) });
  }));
});
