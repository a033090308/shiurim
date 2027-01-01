/* שיעורים ישנים מרשמקול שמורים ב-WAV דחוס (IMA ADPCM), שהדפדפן לא מנגן. כאן הם נפתחים תוך כדי השמעה ל-WAV רגיל. */
(function (g) {
  const SRC = 'https://shiurim-audio.machon-shiurim.workers.dev/?id=';
  const STEP = new Int32Array(89), IDX = [-1, -1, -1, -1, 2, 4, 6, 8];
  '7 8 9 10 11 12 13 14 16 17 19 21 23 25 28 31 34 37 41 45 50 55 60 66 73 80 88 97 107 118 130 143 157 173 190 209 230 253 279 307 337 371 408 449 494 544 598 658 724 796 876 963 1060 1166 1282 1411 1552 1707 1878 2066 2272 2499 2749 3024 3327 3660 4026 4428 4871 5358 5894 6484 7132 7845 8630 9493 10442 11487 12635 13899 15289 16818 18500 20350 22385 24623 27086 29794 32767'
    .split(' ').forEach((n, i) => { STEP[i] = n; });
  // one block: every channel opens with its first sample, then 8 samples of each channel in turn. The channels are mixed to one
  function block(b, at, f, out, o) {
    const ch = f.ch, mix = new Int32Array(f.spb);
    for (let c = 0; c < ch; c++) {
      let p = at + c * 4, v = (b[p] | b[p + 1] << 8) << 16 >> 16, i = Math.min(88, b[p + 2]), n = 0;
      mix[n++] += v;
      for (p = at + ch * 4 + c * 4; n < f.spb; p += ch * 4)
        for (let k = 0; k < 8 && n < f.spb; k++) {
          const x = k & 1 ? b[p + (k >> 1)] >> 4 : b[p + (k >> 1)] & 15, s = STEP[i];
          let d = s >> 3; if (x & 4) d += s; if (x & 2) d += s >> 1; if (x & 1) d += s >> 2;
          v = x & 8 ? Math.max(-32768, v - d) : Math.min(32767, v + d);
          i = Math.max(0, Math.min(88, i + IDX[x & 7])); mix[n++] += v;
        }
    }
    for (let n = 0; n < f.spb; n++) out[o + n] = mix[n] / ch;
  }
  function parse(b, size) {
    const d = new DataView(b.buffer, b.byteOffset, b.length), tag = p => String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
    if (b.length < 20 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
    const f = {};
    for (let p = 12; p + 8 <= b.length;) {
      const t = tag(p), n = d.getUint32(p + 4, true);
      if (t === 'fmt ') {
        if (d.getUint16(p + 8, true) !== 17) return null;
        f.ch = d.getUint16(p + 10, true); f.rate = d.getUint32(p + 12, true); f.align = d.getUint16(p + 20, true);
        f.spb = (f.align / f.ch - 4) * 2 + 1;
      } else if (t === 'data') {
        if (!f.ch) return null;
        f.off = p + 8;
        // the recorder wrote a length that is a little too short: whole blocks up to the end of the file are all sound
        const left = size - f.off;
        f.blocks = Math.floor((left % f.align ? Math.min(n || left, left) : left) / f.align);
        f.total = 44 + f.blocks * f.spb * 2;
        return f;
      }
      p += 8 + n + (n & 1);
    }
    return null;
  }
  function header(f) {
    const d = new DataView(new ArrayBuffer(44)), s = (p, t) => [...t].forEach((c, i) => d.setUint8(p + i, c.charCodeAt(0)));
    s(0, 'RIFF'); d.setUint32(4, f.total - 8, true); s(8, 'WAVEfmt '); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true);
    d.setUint32(24, f.rate, true); d.setUint32(28, f.rate * 2, true); d.setUint16(32, 2, true); d.setUint16(34, 16, true); s(36, 'data'); d.setUint32(40, f.total - 44, true);
    return new Uint8Array(d.buffer);
  }
  const known = new Map(), PIECE = 2000000;
  function info(id) {
    if (!known.has(id)) {
      const job = (async () => {
        const [head, first] = await Promise.all([fetch(SRC + id, { method: 'HEAD' }), fetch(SRC + id, { headers: { Range: 'bytes=0-4095' } })]);
        if (!head.ok || !first.ok) throw new Error('source');
        return parse(new Uint8Array(await first.arrayBuffer()), Number(head.headers.get('Content-Length')));
      })();
      known.set(id, job); job.catch(() => known.delete(id));
    }
    return known.get(id);
  }
  // the bytes from..to (inclusive) of the opened WAV, as a stream
  function open(id, f, from, to) {
    const stop = new AbortController(), bytes = f.spb * 2;
    let pos = from, reader = null, rest = new Uint8Array(0), at = 0;
    return new ReadableStream({
      async pull(c) {
        try {
          if (pos < 44) { const end = Math.min(44, to + 1); c.enqueue(header(f).slice(pos, end)); pos = end; if (pos > to) c.close(); return; }
          if (!reader) {
            at = Math.floor((pos - 44) / bytes);
            const last = Math.floor((to - 44) / bytes);
            const r = await fetch(SRC + id, { headers: { Range: 'bytes=' + (f.off + at * f.align) + '-' + (f.off + (last + 1) * f.align - 1) }, signal: stop.signal });
            if (r.status !== 206) throw new Error('source ' + r.status);
            reader = r.body.getReader();
          }
          for (;;) {
            const { value, done } = await reader.read();
            if (done) throw new Error('cut');
            const b = new Uint8Array(rest.length + value.length); b.set(rest); b.set(value, rest.length);
            const n = Math.floor(b.length / f.align);
            rest = b.slice(n * f.align);
            if (!n) continue;
            const pcm = new Int16Array(n * f.spb);
            for (let i = 0; i < n; i++) block(b, i * f.align, f, pcm, i * f.spb);
            const start = 44 + at * bytes, out = new Uint8Array(pcm.buffer).subarray(pos - start, Math.min(pcm.byteLength, to + 1 - start));
            at += n; pos += out.length; c.enqueue(out);
            if (pos > to) { c.close(); stop.abort(); }
            return;
          }
        } catch (e) { c.error(e); }
      },
      cancel() { stop.abort(); }
    });
  }
  // the Drive sometimes refuses one request: ask again before the listener notices
  async function again(work) {
    for (let i = 0; ; i++) try { return await work(); } catch (e) { if (i === 3) throw e; await new Promise(ok => setTimeout(ok, 500 * (i + 1))); }
  }
  async function respond(id, range) {
    let f;
    try { f = await again(() => info(id)); } catch (e) { return new Response('source', { status: 502 }); }
    if (!f) return new Response('not adpcm', { status: 415 });
    const m = /^bytes=(\d+)-(\d*)$/.exec(range || ''), from = m ? Number(m[1]) : 0;
    // an open request gets a finished piece of about 20 seconds and the player asks for the next: a long stream dies when the browser puts the worker to sleep
    const piece = m && !m[2], to = Math.min(f.total - 1, piece ? from + PIECE - 1 : m && m[2] ? Number(m[2]) : Infinity);
    if (from > to) return new Response('', { status: 416, headers: { 'Content-Range': 'bytes */' + f.total } });
    const headers = { 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Content-Length': String(to - from + 1), 'Cache-Control': 'no-store' };
    if (m) headers['Content-Range'] = 'bytes ' + from + '-' + to + '/' + f.total;
    let body;
    if (!piece) body = open(id, f, from, to);
    else try { body = await again(() => new Response(open(id, f, from, to)).arrayBuffer()); } catch (e) { return new Response('source', { status: 502 }); }
    return new Response(body, { status: m ? 206 : 200, headers });
  }
  // for browsers without a service worker: the whole lesson at once
  async function whole(id, progress) {
    const f = await info(id);
    if (!f) throw new Error('not adpcm');
    const r = open(id, f, 0, f.total - 1).getReader(), parts = [];
    for (let n = 0; ;) { const { value, done } = await r.read(); if (done) break; parts.push(new Blob([value])); n += value.length; progress(n / f.total); }
    return new Blob(parts, { type: 'audio/wav' });
  }
  g.ADPCM = { respond, whole };
})(self);
