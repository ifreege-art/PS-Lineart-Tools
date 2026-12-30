// 取り込んだ筆先（アルファ画像）の処理。Photoshop非依存。
//  cropTip: 余白を除く / stamp・strokeAlpha: PLT側でサイズを変えてスタンプする（簡易プレビュー用の試作）
(function (root) {
  // data: getPixels の生データ(8bit)。アルファを持たない場合は null（白背景等を推測で透明にしない）
  function alphaFrom(data, w, h, components) {
    if (components !== 4 || data.length < w * h * 4) return null;
    const a = new Uint8Array(w * h); for (let i = 0; i < a.length; i++) a[i] = data[i * 4 + 3];
    return a;
  }
  function cropTip(alpha, w, h) {
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (alpha[y * w + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (x1 < 0) return null;
    const width = x1 - x0 + 1, height = y1 - y0 + 1, out = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) out.set(alpha.subarray((y0 + y) * w + x0, (y0 + y) * w + x0 + width), y * width);
    return { alpha: out, width, height, left: x0, top: y0 };
  }
  function stats(alpha) {
    let max = 0, nonzero = 0, partial = 0, sum = 0; const levels = new Set();
    for (const a of alpha) { if (a) { nonzero++; sum += a; levels.add(a); if (a > max) max = a; if (a < 255) partial++; } }
    return { max, nonzero, partial, mean: nonzero ? Math.round(sum / nonzero * 10) / 10 : 0, levels: levels.size };
  }
  function hash(alpha) { let h = 0x811c9dc5; for (let i = 0; i < alpha.length; i++) h = Math.imul(h ^ alpha[i], 0x01000193) >>> 0; return ("0000000" + h.toString(16)).slice(-8); }
  // 黒＋アルファのRGBA（PNG保存用）
  function toRGBA(alpha) { const o = new Uint8Array(alpha.length * 4); for (let i = 0; i < alpha.length; i++) o[i * 4 + 3] = alpha[i]; return o; }
  // 半分ずつ面積平均した縮小画像の列
  function mips(tip) {
    const list = [{ a: Float32Array.from(tip.alpha, (v) => v / 255), width: tip.width, height: tip.height, k: 1 }];
    for (;;) {
      const p = list[list.length - 1]; if (p.width <= 1 && p.height <= 1) return list;
      const width = Math.ceil(p.width / 2), height = Math.ceil(p.height / 2), a = new Float32Array(width * height);
      for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) a[(y >> 1) * width + (x >> 1)] += p.a[y * p.width + x] / 4;
      list.push({ a, width, height, k: p.k * 2 });
    }
  }
  function sample(m, u, v) {   // 画素中心基準の双一次。画像の外は0
    const fx = u - 0.5, fy = v - 0.5, x = Math.floor(fx), y = Math.floor(fy), tx = fx - x, ty = fy - y;
    const g = (i, j) => (i < 0 || j < 0 || i >= m.width || j >= m.height ? 0 : m.a[j * m.width + i]);
    return g(x, y) * (1 - tx) * (1 - ty) + g(x + 1, y) * tx * (1 - ty) + g(x, y + 1) * (1 - tx) * ty + g(x + 1, y + 1) * tx * ty;
  }
  // dst(0..1)へ中心(cx,cy)、倍率scaleで1回押す。出力1画素を4×4点で平均する（小さいサイズでも面積が保たれる）
  function stamp(dst, W, H, levels, cx, cy, scale) {
    const base = levels[0], w = base.width * scale, h = base.height * scale, x0 = cx - w / 2, y0 = cy - h / 2;
    let m = base; for (const l of levels) if (l.k * scale * 4 <= 1.5) m = l;   // サンプル間隔(1/4画素)に見合う縮小段
    const s = 1 / (scale * m.k);
    for (let y = Math.max(0, Math.floor(y0) - 1); y <= Math.min(H - 1, Math.ceil(y0 + h) + 1); y++)
      for (let x = Math.max(0, Math.floor(x0) - 1); x <= Math.min(W - 1, Math.ceil(x0 + w) + 1); x++) {
        let v = 0; for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) v += sample(m, (x + (i + 0.5) / 4 - x0) * s, (y + (j + 0.5) / 4 - y0) * s);
        v /= 16; if (v > 0) dst[y * W + x] = 1 - (1 - dst[y * W + x]) * (1 - Math.min(1, v));
      }
  }
  function along(points, step) {
    const out = [points[0]]; let rest = step;
    for (let i = 1; i < points.length; i++) {
      let [ax, ay] = points[i - 1]; const [bx, by] = points[i]; let d = Math.hypot(bx - ax, by - ay);
      while (d >= rest) { const t = rest / d; ax += (bx - ax) * t; ay += (by - ay) * t; out.push([ax, ay]); d -= rest; rest = step; }
      rest -= d;
    }
    return out;
  }
  // size: PLTで指定する直径px（captureSize px で取り込んだ筆先を size/captureSize 倍にする）。spacing: %（直径比）
  function strokeAlpha(o) {
    const dst = new Float32Array(o.width * o.height), scale = o.size / o.captureSize, step = Math.max(0.5, o.size * (o.spacing > 0 ? o.spacing : 25) / 100), levels = mips(o.tip);
    for (const p of along(o.points, step)) stamp(dst, o.width, o.height, levels, p[0] + (o.tip.offsetX || 0) * scale, p[1] + (o.tip.offsetY || 0) * scale, scale);
    return dst;
  }
  const api = { alphaFrom, cropTip, stats, hash, toRGBA, mips, stamp, along, strokeAlpha };
  if (typeof module !== "undefined" && module.exports) module.exports = api; root.BrushTip = api;
})(typeof window !== "undefined" ? window : globalThis);
