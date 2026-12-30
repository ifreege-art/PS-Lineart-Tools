// 純粋ロジック：RGBA(8bit)→PNG と ZIP。外部依存なし。
(function (root) {
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(bytes) { let c = 0xffffffff; for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
  function adler32(bytes) { let a = 1, b = 0; for (let i = 0; i < bytes.length; i++) { a = (a + bytes[i]) % 65521; b = (b + a) % 65521; } return ((b << 16) | a) >>> 0; }
  function u32(v) { return [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]; }
  function chunk(type, data) {
    const body = new Uint8Array(4 + data.length);
    for (let i = 0; i < 4; i++) body[i] = type.charCodeAt(i);
    body.set(data, 4);
    const out = new Uint8Array(12 + data.length);
    out.set(u32(data.length), 0); out.set(body, 4); out.set(u32(crc32(body)), 8 + data.length);
    return out;
  }
  // deflate(固定ハフマン + LZ77)。外部依存なし
  const LEN = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258], LEX = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DST = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577], DEX = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  function deflate(data) {
    const out = [], head = new Int32Array(1 << 15).fill(-1), n = data.length; let bit = 0, acc = 0;
    const put = (v, len) => { acc |= v << bit; bit += len; while (bit >= 8) { out.push(acc & 255); acc >>>= 8; bit -= 8; } };
    const huff = (code, len) => { let r = 0; for (let i = 0; i < len; i++) r |= ((code >> i) & 1) << (len - 1 - i); put(r, len); };
    const sym = (v) => (v < 144 ? huff(48 + v, 8) : v < 256 ? huff(400 + v - 144, 9) : v < 280 ? huff(v - 256, 7) : huff(192 + v - 280, 8));
    const key = (i) => ((data[i] << 10) ^ (data[i + 1] << 5) ^ data[i + 2]) & 32767;
    put(1, 1); put(1, 2);
    for (let i = 0; i < n;) {
      let len = 0, dist = 0;
      if (i + 2 < n) {
        const k = key(i), p = head[k]; head[k] = i;
        for (const c of [i - 1, i - 4, p]) { if (c < 0 || c >= i || i - c > 32768) continue; let l = 0; while (l < 258 && i + l < n && data[c + l] === data[i + l]) l++; if (l > len) { len = l; dist = i - c; } }
      }
      if (len >= 3) {
        let a = 28; while (LEN[a] > len) a--; sym(257 + a); put(len - LEN[a], LEX[a]);
        let b = 29; while (DST[b] > dist) b--; huff(b, 5); put(dist - DST[b], DEX[b]);
        i += len;
      } else sym(data[i++]);
    }
    sym(256); if (bit) out.push(acc & 255);
    return Uint8Array.from(out);
  }
  // files: [{name(ASCII), data(Uint8Array)}]
  function zip(files) {
    const le = (v, n) => Array.from({ length: n }, (_, i) => (v >>> (8 * i)) & 255), local = [], central = []; let at = 0;
    for (const f of files) {
      const name = Uint8Array.from(f.name, (c) => c.charCodeAt(0) & 127), z = deflate(f.data), crc = crc32(f.data), common = [...le(20, 2), ...le(0, 2), ...le(8, 2), ...le(0, 4), ...le(crc, 4), ...le(z.length, 4), ...le(f.data.length, 4), ...le(name.length, 2), ...le(0, 2)];
      local.push(Uint8Array.from([...le(0x04034b50, 4), ...common]), name, z);
      central.push(Uint8Array.from([...le(0x02014b50, 4), ...le(20, 2), ...common, ...le(0, 2), ...le(0, 2), ...le(0, 2), ...le(0, 4), ...le(at, 4)]), name);
      at += 30 + name.length + z.length;
    }
    const size = central.reduce((a, p) => a + p.length, 0), end = Uint8Array.from([...le(0x06054b50, 4), ...le(0, 4), ...le(files.length, 2), ...le(files.length, 2), ...le(size, 4), ...le(at, 4), ...le(0, 2)]);
    const parts = [...local, ...central, end], out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0)); let q = 0;
    for (const p of parts) { out.set(p, q); q += p.length; }
    return out;
  }
  function encodePNG(rgba, width, height) {
    const stride = width * 4, raw = new Uint8Array((stride + 1) * height);
    for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
    const body = deflate(raw), z = new Uint8Array(body.length + 6); z[0] = 0x78; z[1] = 0x01; z.set(body, 2); z.set(u32(adler32(raw)), body.length + 2);
    const ihdr = new Uint8Array([...u32(width), ...u32(height), 8, 6, 0, 0, 0]);
    const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", z), chunk("IEND", new Uint8Array(0))];
    const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); let q = 0;
    parts.forEach((p) => { out.set(p, q); q += p.length; });
    return out;
  }
  const api = { encodePNG, deflate, zip };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.PngEncoder = api;
})(typeof window !== "undefined" ? window : globalThis);
