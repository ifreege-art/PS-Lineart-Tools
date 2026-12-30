// 純粋ロジック：中心線サンプル＋幅関数 → 可変幅ストロークの輪郭ポリゴン。Photoshop非依存。
// 限界：曲率半径が半幅より小さい急カーブでは内側オフセットが自己交差する（塗りはnonzero winding）。
(function (root) {
  function arc(cx, cy, r, ang0, n, out) { // ang0から-πまで減少
    for (let k = 1; k < n; k++) { const a = ang0 - (Math.PI * k) / n; out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
  }

  // samples: Curve.resample().samples、widthFn: s→幅、cap: "round"|"butt"
  function buildOutline(samples, widthFn, cap) {
    const n = samples.length, L = [], R = [], widths = [];
    for (const p of samples) {
      const w = widthFn(p.s), h = w / 2, nx = -p.ty, ny = p.tx;
      widths.push(w);
      L.push([p.x + nx * h, p.y + ny * h]);
      R.push([p.x - nx * h, p.y - ny * h]);
    }
    const poly = L.slice();
    if (cap === "round") {
      const e = samples[n - 1], r = widths[n - 1] / 2;
      if (r > 0) arc(e.x, e.y, r, Math.atan2(e.tx, -e.ty), Math.max(4, Math.ceil((Math.PI * r) / 0.5)), poly);
    }
    for (let i = n - 1; i >= 0; i--) poly.push(R[i]);
    if (cap === "round") {
      const b = samples[0], r = widths[0] / 2;
      if (r > 0) arc(b.x, b.y, r, Math.atan2(-b.tx, b.ty), Math.max(4, Math.ceil((Math.PI * r) / 0.5)), poly);
    }
    return { polygon: poly, widths };
  }

  const api = { buildOutline };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.StrokeGeometry = api;
})(typeof window !== "undefined" ? window : globalThis);
