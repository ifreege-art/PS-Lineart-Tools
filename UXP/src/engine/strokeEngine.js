// 純粋ロジック：ストローク仕様 → 輪郭 → RGBA。Photoshop API・DOMに依存しない。
// strokeSpec: { points, width, pressure?, pressureCurve?, taperIn?, taperOut?, cap? }
(function (root) {
  function buildStroke(spec) {
    const poly = Curve.smoothPolyline(spec.points);
    const { samples, length } = Curve.resample(poly, 0.5);
    const widthFn = WidthProfile.makeWidthFn(spec, length);
    const { polygon, widths } = StrokeGeometry.buildOutline(samples, widthFn, spec.cap || "round");
    return { samples, length, widthFn, widths, polygon };
  }

  // aa3 用: 細い部分の中心と幅（原点 ox,oy からの座標）
  function thinPoints(st, ox, oy) { const out = []; for (let i = 0; i < st.samples.length; i++) if (st.widths[i] < PolygonRaster.THIN) out.push([st.samples[i].x - ox, st.samples[i].y - oy, st.widths[i]]); return out; }

  // items: [{spec, aa:"aa0"|"aa1"|"aa2"|"aa3"|number}]。重なりはアルファ合成(union)。色は黒。
  function renderStrokes(width, height, items, opts) {
    const ss = (opts && opts.ss) || 8, color = (opts && opts.color) || [0, 0, 0];
    const alpha = new Float32Array(width * height);
    for (const it of items) {
      const level = typeof it.aa === "number" ? it.aa : PolygonRaster.AA_LEVELS[it.aa === undefined ? "aa1" : it.aa];
      if (level === undefined) throw new Error("不明なAA指定: " + it.aa);
      const st = buildStroke(it.spec);
      const cov = PolygonRaster.coverage(width, height, [st.polygon], level, ss, level > 1 ? thinPoints(st, 0, 0) : null);
      for (let i = 0; i < alpha.length; i++) {
        if (cov[i] === 0) continue;
        const a = cov[i];
        alpha[i] = 1 - (1 - alpha[i]) * (1 - a);
      }
    }
    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < alpha.length; i++) { rgba[i * 4] = color[0]; rgba[i * 4 + 1] = color[1]; rgba[i * 4 + 2] = color[2]; rgba[i * 4 + 3] = Math.round(alpha[i] * 255); }
    return rgba;
  }

  const api = { buildStroke, renderStrokes, thinPoints };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.StrokeEngine = api;
})(typeof window !== "undefined" ? window : globalThis);
