// 純粋ロジック：制御点 → 滑らかな中心線（centripetal Catmull-Rom）→ 弧長等間隔サンプル。Photoshop非依存。
(function (root) {
  const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

  // Barry–Goldman法によるcentripetal Catmull-Rom（alpha=0.5）。区間p1→p2をn分割して点列を返す。
  function segment(p0, p1, p2, p3, n) {
    const a = 0.5, eps = 1e-6;
    const t0 = 0, t1 = t0 + Math.pow(Math.max(dist(p0, p1), eps), a), t2 = t1 + Math.pow(Math.max(dist(p1, p2), eps), a), t3 = t2 + Math.pow(Math.max(dist(p2, p3), eps), a);
    const out = [];
    const mix = (pa, pb, ta, tb, t) => { const u = (t - ta) / (tb - ta); return [pa[0] * (1 - u) + pb[0] * u, pa[1] * (1 - u) + pb[1] * u]; };
    for (let i = 0; i < n; i++) {
      const t = t1 + (t2 - t1) * (i / n);
      const A1 = mix(p0, p1, t0, t1, t), A2 = mix(p1, p2, t1, t2, t), A3 = mix(p2, p3, t2, t3, t);
      const B1 = mix(A1, A2, t0, t2, t), B2 = mix(A2, A3, t1, t3, t);
      out.push(mix(B1, B2, t1, t2, t));
    }
    return out;
  }

  // points: [[x,y],...]（2点以上）。戻り値：細かい折れ線
  function smoothPolyline(points) {
    if (points.length < 2) throw new Error("制御点は2点以上必要です。");
    const P = points.slice();
    const first = [2 * P[0][0] - P[1][0], 2 * P[0][1] - P[1][1]];
    const n = P.length, last = [2 * P[n - 1][0] - P[n - 2][0], 2 * P[n - 1][1] - P[n - 2][1]];
    const ext = [first, ...P, last];
    const out = [];
    for (let i = 1; i < ext.length - 2; i++) {
      const n_ = Math.max(8, Math.ceil(dist(ext[i], ext[i + 1]) / 1.0));
      out.push(...segment(ext[i - 1], ext[i], ext[i + 1], ext[i + 2], n_));
    }
    out.push(P[n - 1].slice());
    return out;
  }

  // 弧長 step[px] ごとに再サンプルし、位置・接線・累積長sを返す。
  function resample(poly, step) {
    step = step || 0.5;
    const cum = [0];
    for (let i = 1; i < poly.length; i++) cum.push(cum[i - 1] + dist(poly[i - 1], poly[i]));
    const total = cum[cum.length - 1];
    if (total <= 0) throw new Error("曲線の長さが0です。");
    const count = Math.max(2, Math.ceil(total / step) + 1);
    const pts = []; let j = 0;
    for (let k = 0; k < count; k++) {
      const s = (total * k) / (count - 1);
      while (j < cum.length - 2 && cum[j + 1] < s) j++;
      const seg = cum[j + 1] - cum[j] || 1, u = (s - cum[j]) / seg;
      pts.push({ x: poly[j][0] * (1 - u) + poly[j + 1][0] * u, y: poly[j][1] * (1 - u) + poly[j + 1][1] * u, s });
    }
    // 接線：前後サンプルの差分（中心差分。端は片側差分）
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy) || 1;
      pts[i].tx = dx / l; pts[i].ty = dy / l;
    }
    return { samples: pts, length: total };
  }

  const api = { smoothPolyline, resample };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.Curve = api;
})(typeof window !== "undefined" ? window : globalThis);
