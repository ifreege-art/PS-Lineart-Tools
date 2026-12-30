// パス線画のラスター化（Photoshop非依存）。ベジェ曲線 → 適応分割 → 弧長に沿った幅（サイズ×入り抜き。筆圧は使わない）→ 既存の被覆率ラスタライザ+AA。
//  線は「区間ごとの台形＋継ぎ目の扇/円」の和集合で塗る（急カーブや角で輪郭が自己交差して欠けないように）。プレビューと確定で同じ出力を使う。
(function (root) {
  const req = (n, f) => root[n] || require(f);
  const WP = req("WidthProfile", "./engine/widthProfile.js"), PRa = req("PolygonRaster", "./engine/polygonRaster.js"), PM = req("PathModel", "./pathModel.js");
  const TOL = 0.05, STEP = 1, TS = 256, MAX_AREA = 64e6;
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  function chordDist(p, a, b) {   // 点pと線分abの距離
    const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy, t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
    return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t);
  }
  function subdivide(p0, p1, p2, p3, depth, out) {
    if (depth >= 18 || (chordDist(p1, p0, p3) <= TOL && chordDist(p2, p0, p3) <= TOL)) { out.push(p3); return; }
    const a = mid(p0, p1), b = mid(p1, p2), c = mid(p2, p3), d = mid(a, b), e = mid(b, c), m = mid(d, e);
    subdivide(p0, a, d, m, depth + 1, out); subdivide(m, e, c, p3, depth + 1, out);
  }
  // パス → [{x,y,s}]（間隔はSTEP以下。閉じたパスは最後が始点と一致）
  function samplePath(path) {
    const segs = PM.segments(path); if (!segs.length) return { pts: [], length: 0 };
    const line = [[segs[0].p[0], segs[0].p[1]]];
    for (const s of segs) { const q = s.p; subdivide([q[0], q[1]], [q[2], q[3]], [q[4], q[5]], [q[6], q[7]], 0, line); }
    const pts = [{ x: line[0][0], y: line[0][1], s: 0 }]; let len = 0;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i], d = Math.hypot(b[0] - a[0], b[1] - a[1]); if (d < 1e-7) continue;
      const n = Math.ceil(d / STEP); for (let k = 1; k <= n; k++) pts.push({ x: a[0] + (b[0] - a[0]) * k / n, y: a[1] + (b[1] - a[1]) * k / n, s: len + d * k / n });
      len += d;
    }
    return { pts, length: len };
  }
  function oriented(poly) {   // 和集合になるよう向きをそろえる
    let a = 0; for (let i = 0; i < poly.length; i++) { const p = poly[i], q = poly[(i + 1) % poly.length]; a += p[0] * q[1] - q[0] * p[1]; }
    return a < 0 ? poly.reverse() : poly;
  }
  function disk(x, y, r) { const n = Math.max(12, Math.ceil(2 * Math.PI * r / 0.5)), o = []; for (let i = 0; i < n; i++) { const t = 2 * Math.PI * i / n; o.push([x + r * Math.cos(t), y + r * Math.sin(t)]); } return o; }
  // brush: {width, taperIn, taperOut}（taperはエンジン形式 {length,minRatio,curve}|null）
  function buildPolygons(path, brush) {
    const { pts, length } = samplePath(path); if (pts.length < 2) return { polys: [], length: 0, widthAt: () => 0 };
    const closed = !!path.closed;   // 閉じたパスは入り抜きなし（継ぎ目を作らない）
    const widthAt = WP.makeWidthFn({ width: brush.width, taperIn: closed ? undefined : brush.taperIn || undefined, taperOut: closed ? undefined : brush.taperOut || undefined }, length);
    const h = pts.map((p) => widthAt(p.s) / 2), polys = [], nrm = [];
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1], dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy) || 1, nx = -dy / l, ny = dx / l; nrm.push([nx, ny]);
      if (h[i] > 0 || h[i + 1] > 0) polys.push(oriented([[a.x + nx * h[i], a.y + ny * h[i]], [b.x + nx * h[i + 1], b.y + ny * h[i + 1]], [b.x - nx * h[i + 1], b.y - ny * h[i + 1]], [a.x - nx * h[i], a.y - ny * h[i]]]));
    }
    const joint = (i, n1, n2) => {
      const p = pts[i], r = h[i]; if (!(r > 0)) return;
      const dot = n1[0] * n2[0] + n1[1] * n2[1]; if (dot > 1 - 1e-9) return;
      if (dot < 0.98) { polys.push(oriented(disk(p.x, p.y, r))); return; }
      for (const s of [1, -1]) polys.push(oriented([[p.x, p.y], [p.x + s * n1[0] * r, p.y + s * n1[1] * r], [p.x + s * n2[0] * r, p.y + s * n2[1] * r]]));
    };
    for (let i = 1; i < nrm.length; i++) joint(i, nrm[i - 1], nrm[i]);
    if (closed) joint(0, nrm[nrm.length - 1], nrm[0]);
    else for (const i of [0, pts.length - 1]) if (h[i] > 0) polys.push(oriented(disk(pts[i].x, pts[i].y, h[i])));
    return { polys, length, widthAt };
  }
  const fail = (message) => ({ ok: false, message });
  // opts: {path, docW, docH, brush:{width,taperIn,taperOut,aa,color:[r,g,b]}} → {ok, tiles, left, top, width, height, color}
  function* renderGen(o) {
    const b = o.brush;
    if (b.stamp) {   // 取り込みブラシ: 同じ中心線(samplePath)に筆先を並べる。パスは筆圧なし、閉じたパスは入り抜きなし
      const { pts, length } = samplePath(o.path); if (pts.length < 2) return fail("2点以上の、長さのあるパスが必要です。");
      const closed = !!o.path.closed, widthAt = WP.makeWidthFn({ width: b.width, taperIn: closed ? undefined : b.taperIn || undefined, taperOut: closed ? undefined : b.taperOut || undefined }, length);
      return yield* root.StampRaster.renderGen({ line: pts, length, widthAt, cfg: b.stamp, aa: b.aa, color: b.color, docW: o.docW, docH: o.docH });
    }
    const level = PRa.AA_LEVELS[b.aa]; if (level === undefined) return fail("AA指定が不正です。");
    if (!(b.width > 0)) return fail("サイズが不正です。");
    const { polys, widthAt } = buildPolygons(o.path, b), strong = level > 1, reach = strong ? 3 : 1, mg = PRa.margin(level);
    const thin = []; if (strong && polys.length) for (const p of samplePath(o.path).pts) { const tw = widthAt(p.s); if (tw < PRa.THIN) thin.push([p.x, p.y, tw]); } if (!polys.length) return fail("2点以上の、長さのあるパスが必要です。");
    const boxes = polys.map((p) => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const q of p) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; } return [x0, y0, x1, y1]; });
    let X0 = Infinity, Y0 = Infinity, X1 = -Infinity, Y1 = -Infinity; for (const k of boxes) { X0 = Math.min(X0, k[0]); Y0 = Math.min(Y0, k[1]); X1 = Math.max(X1, k[2]); Y1 = Math.max(Y1, k[3]); }
    const left = Math.max(0, Math.floor(X0) - mg), top = Math.max(0, Math.floor(Y0) - mg), right = Math.min(o.docW, Math.ceil(X1) + mg), bottom = Math.min(o.docH, Math.ceil(Y1) + mg);
    if (right <= left || bottom <= top) return fail("パスがドキュメントの外側にあります。");
    const width = right - left, height = bottom - top; if (width * height > MAX_AREA) return fail("描画範囲が大きすぎます。");
    const buckets = new Map();
    boxes.forEach((k, i) => {
      for (let ty = Math.max(0, Math.floor((k[1] - reach - top) / TS)); ty <= Math.floor((k[3] + reach - top) / TS) && ty * TS < height; ty++)
        for (let tx = Math.max(0, Math.floor((k[0] - reach - left) / TS)); tx <= Math.floor((k[2] + reach - left) / TS) && tx * TS < width; tx++) { const key = tx + "," + ty; if (!buckets.has(key)) buckets.set(key, []); buckets.get(key).push(i); }
    });
    const tiles = [], c = b.color || [0, 0, 0]; let any = false;
    for (const [key, ids] of buckets) {
      yield;
      const [tx, ty] = key.split(",").map(Number), x = left + tx * TS, y = top + ty * TS, w = Math.min(TS, right - x), hh = Math.min(TS, bottom - y);
      const cov = PRa.coverage(w, hh, ids.map((i) => polys[i].map((q) => [q[0] - x, q[1] - y])), level, 8, strong ? thin.map((q) => [q[0] - x, q[1] - y, q[2]]) : null), rgba = new Uint8Array(w * hh * 4); let hit = false;
      for (let i = 0; i < cov.length; i++) {
        rgba[i * 4] = c[0]; rgba[i * 4 + 1] = c[1]; rgba[i * 4 + 2] = c[2]; if (cov[i] === 0) continue;
        const a = Math.round((cov[i] > 0.99999 ? 1 : cov[i]) * 255); rgba[i * 4 + 3] = a; if (a) hit = true;
      }
      if (hit) { any = true; tiles.push({ left: x, top: y, width: w, height: hh, rgba }); }
    }
    if (!any) return fail("描画されるピクセルがありません。");
    return { ok: true, tiles, left, top, width, height, color: c };
  }
  function render(o) { const g = renderGen(o); for (;;) { const n = g.next(); if (n.done) return n.value; } }
  async function renderAsync(o) { const g = renderGen(o); let t = Date.now(); for (;;) { const n = g.next(); if (n.done) return n.value; if (Date.now() - t > 30) { await new Promise((r) => setTimeout(r, 0)); t = Date.now(); } } }
  // プレビュー表示用: 出力タイルの領域(sx,sy,sw,sh)を dw×dh へ縮小/拡大し、背景色に重ねたRGB
  function viewRGB(r, sx, sy, sw, sh, dw, dh, bg) {
    const sum = new Float64Array(dw * dh), k = dw / sw, out = new Uint8Array(dw * dh * 3), al = new Float64Array(dw * dh);
    if (k < 1) {   // 縮小: 面積平均
      for (const t of r.tiles) for (let y = 0; y < t.height; y++) { const dy = Math.floor((t.top + y - sy) * k); if (dy < 0 || dy >= dh) continue; for (let x = 0; x < t.width; x++) { const a = t.rgba[(y * t.width + x) * 4 + 3]; if (!a) continue; const dx = Math.floor((t.left + x - sx) * k); if (dx >= 0 && dx < dw) sum[dy * dw + dx] += a / 255; } }
      for (let i = 0; i < al.length; i++) al[i] = Math.min(1, sum[i] * k * k);
    } else {   // 拡大: 最近傍（ドキュメントの画素がそのまま見える）
      for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
        const px = Math.floor(sx + x / k), py = Math.floor(sy + y / k), t = r.tiles.find((q) => px >= q.left && px < q.left + q.width && py >= q.top && py < q.top + q.height);
        if (t) al[y * dw + x] = t.rgba[((py - t.top) * t.width + (px - t.left)) * 4 + 3] / 255;
      }
    }
    for (let i = 0; i < al.length; i++) for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.round(r.color[c] * al[i] + bg[c] * (1 - al[i]));
    return out;
  }
  const api = { samplePath, buildPolygons, render, renderAsync, viewRGB };
  if (typeof module !== "undefined" && module.exports) module.exports = api; root.PathRaster = api;
})(typeof window !== "undefined" ? window : globalThis);
