// 純粋ロジック：ポリゴンの被覆率ラスタライズ（nonzero winding、縦ss分割＋横は厳密面積）とAA 4段階。
// Photoshop非依存。
(function (root) {
  // 戻り値：Float32Array(width*height) 0..1 の被覆率
  function fillCoverage(width, height, poly, ss) { return fillCoverageMulti(width, height, [poly], ss); }
  // 複数ポリゴン（向きをそろえたもの）の和集合
  function fillCoverageMulti(width, height, polys, ss) {
    ss = ss || 8;
    const cov = new Float32Array(width * height);
    const rows = height * ss, buckets = new Array(rows);
    for (const poly of polys) for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      if (a[1] === b[1]) continue;
      const dir = b[1] > a[1] ? 1 : -1, y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
      const k0 = Math.max(0, Math.ceil(y0 * ss - 0.5)), k1 = Math.min(rows - 1, Math.ceil(y1 * ss - 0.5) - 1);
      for (let k = k0; k <= k1; k++) {
        const y = (k + 0.5) / ss;
        const x = a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]);
        (buckets[k] || (buckets[k] = [])).push([x, dir]);
      }
    }
    const inv = 1 / ss;
    for (let k = 0; k < rows; k++) {
      const cr = buckets[k]; if (!cr) continue;
      cr.sort((p, q) => p[0] - q[0]);
      const row = Math.floor(k / ss) * width;
      let wind = 0;
      for (let i = 0; i < cr.length - 1; i++) {
        wind += cr[i][1];
        if (wind === 0) continue;
        let xa = Math.max(0, cr[i][0]), xb = Math.min(width, cr[i + 1][0]);
        if (xb <= xa) continue;
        const ia = Math.floor(xa), ib = Math.floor(xb);
        if (ia === ib) cov[row + ia] += (xb - xa) * inv;
        else {
          cov[row + ia] += (ia + 1 - xa) * inv;
          for (let x = ia + 1; x < ib; x++) cov[row + x] += inv;
          if (ib < width) cov[row + ib] += (xb - ib) * inv;
        }
      }
    }
    for (let i = 0; i < cov.length; i++) if (cov[i] > 1) cov[i] = 1;
    return cov;
  }

  // AA 4段階（UIの なし / 弱 / 中 / 強）。輪郭内部を再構成フィルタで積分して画素のアルファにする。
  //   aa0 = 二値（画素中心が輪郭の内側なら255、外なら0）。フィルタなし
  //   aa1 = ボックス（1px幅。画素と輪郭の重なり面積そのもの）
  //   aa2 = テント（半径1px。v0.11.1 の「中」と同一）
  //   aa3 = 3次Bスプライン（半径2px）。細い部分は aa2 のテントと混ぜて芯の濃さを残す
  // どのフィルタも重みは負にならず、整数格子上の総和が常に1なので、線の実効幅（アルファの総量）は変わらない。
  const AA_LEVELS = { aa0: -1, aa1: 0, aa2: 1, aa3: 3 };
  const THIN = 3;   // この幅(px)より細い部分は aa3 でテントを混ぜる
  const wideShare = (w) => Math.min(1, Math.max(0.5, 0.5 + (w - 1) * 0.25));   // 3次Bスプラインの割合: 1px以下=半分、3px以上=全部
  const KERNELS = {
    tent: { R: 1, cdf: (d) => (d <= -1 ? 0 : d >= 1 ? 1 : d < 0 ? (d + 1) * (d + 1) / 2 : 1 - (1 - d) * (1 - d) / 2), density: (m) => (m < 1 ? 1 - m : 0) },
    cubic: { R: 2, cdf: (d) => { if (d <= -2) return 0; if (d >= 2) return 1; const a = d > 0 ? -d : d; let v; if (a < -1) { const u = 2 + a; v = u * u * u * u / 24; } else v = 0.5 + (4 * a - 2 * a * a * a - 0.75 * a * a * a * a) / 6; return d > 0 ? 1 - v : v; },
      density: (m) => (m < 1 ? (4 - 6 * m * m + 3 * m * m * m) / 6 : m < 2 ? (2 - m) * (2 - m) * (2 - m) / 6 : 0) },
  };
  // 二値: 画素中心の走査線1本。xa <= 中心 < xb の半開区間（幅1px以上の線は欠けない）
  function fillBinary(width, height, polys) {
    const cov = new Float32Array(width * height), buckets = new Array(height);
    for (const poly of polys) for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      if (a[1] === b[1]) continue;
      const dir = b[1] > a[1] ? 1 : -1, y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
      for (let k = Math.max(0, Math.ceil(y0 - 0.5)), end = Math.min(height - 1, Math.ceil(y1 - 0.5) - 1); k <= end; k++)
        (buckets[k] || (buckets[k] = [])).push([a[0] + ((k + 0.5 - a[1]) * (b[0] - a[0])) / (b[1] - a[1]), dir]);
    }
    for (let k = 0; k < height; k++) {
      const cr = buckets[k]; if (!cr) continue;
      cr.sort((p, q) => p[0] - q[0]);
      let wind = 0;
      for (let i = 0; i < cr.length - 1; i++) {
        wind += cr[i][1];
        if (wind === 0) continue;
        for (let px = Math.max(0, Math.ceil(cr[i][0] - 0.5)), end = Math.min(width - 1, Math.ceil(cr[i + 1][0] - 0.5) - 1); px <= end; px++) cov[k * width + px] = 1;
      }
    }
    return cov;
  }

  // 横はフィルタの累積分布で解析的に、縦はサブ行にフィルタの重みを掛けて集計する（高解像度バッファを作らない）
  function fillFiltered(width, height, polys, kernel, ss) {
    const { R, cdf, density } = kernel, pad = Math.ceil(R);
    const cov = new Float32Array(width * height), lo = -pad * ss, hi = (height + pad) * ss - 1, buckets = new Array(hi - lo + 1);
    for (const poly of polys) for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      if (a[1] === b[1]) continue;
      const dir = b[1] > a[1] ? 1 : -1, y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
      const k0 = Math.max(lo, Math.ceil(y0 * ss - 0.5)), k1 = Math.min(hi, Math.ceil(y1 * ss - 0.5) - 1);
      for (let k = k0; k <= k1; k++) {
        const y = (k + 0.5) / ss, x = a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]);
        (buckets[k - lo] || (buckets[k - lo] = [])).push([x, dir]);
      }
    }
    for (let k = lo; k <= hi; k++) {
      const cr = buckets[k - lo]; if (!cr) continue;
      cr.sort((p, q) => p[0] - q[0]);
      const y = (k + 0.5) / ss, rows = [], w = [];
      for (let r = Math.max(0, Math.ceil(y - 0.5 - R)); r <= Math.min(height - 1, Math.floor(y - 0.5 + R)); r++) { const v = density(Math.abs(y - r - 0.5)); if (v > 0) { rows.push(r * width); w.push(v / ss); } }
      if (!rows.length) continue;
      let wind = 0;
      for (let i = 0; i < cr.length - 1; i++) {
        wind += cr[i][1];
        if (wind === 0) continue;
        const xa = cr[i][0], xb = cr[i + 1][0];   // 端で切り詰めない（切り詰めるとタイル境界の画素が薄くなる）
        if (xb <= xa) continue;
        for (let px = Math.max(0, Math.floor(xa - R - 0.5)), end = Math.min(width - 1, Math.ceil(xb + R - 0.5)); px <= end; px++) {
          const c = px + 0.5, v = c - R >= xa && c + R <= xb ? 1 : cdf(xb - c) - cdf(xa - c);
          if (v > 0) for (let n = 0; n < rows.length; n++) cov[rows[n] + px] += v * w[n];
        }
      }
    }
    for (let i = 0; i < cov.length; i++) if (cov[i] > 1) cov[i] = 1; else if (cov[i] < 1e-6) cov[i] = 0;
    return cov;
  }
  // aa3: 3次Bスプラインで描き、細い部分(thin=[[x,y,幅],…])の周囲だけテント側へ寄せる
  function fillStrong(width, height, polys, thin) {
    const wide = fillFiltered(width, height, polys, KERNELS.cubic, 16);
    let share = null;
    for (const [x, y, w] of thin || []) {
      const r = w / 2 + 2.5, v = wideShare(w);
      if (x + r < 0 || y + r < 0 || x - r > width || y - r > height) continue;
      if (!share) share = new Float32Array(width * height).fill(1);
      for (let py = Math.max(0, Math.floor(y - r)), ey = Math.min(height - 1, Math.floor(y + r)); py <= ey; py++)
        for (let px = Math.max(0, Math.floor(x - r)), ex = Math.min(width - 1, Math.floor(x + r)); px <= ex; px++)
          if (v < share[py * width + px] && (px + 0.5 - x) * (px + 0.5 - x) + (py + 0.5 - y) * (py + 0.5 - y) <= r * r) share[py * width + px] = v;
    }
    if (share) { const tent = fillFiltered(width, height, polys, KERNELS.tent, 16); for (let i = 0; i < wide.length; i++) if (share[i] < 1) wide[i] = tent[i] + share[i] * (wide[i] - tent[i]); }
    return wide;
  }
  // AA段階を指定した被覆率（=アルファ）
  function coverage(width, height, polys, level, ss, thin) { return level < 0 ? fillBinary(width, height, polys) : level === 0 ? fillCoverageMulti(width, height, polys, ss) : level > 1 ? fillStrong(width, height, polys, thin) : fillFiltered(width, height, polys, KERNELS.tent, ss || 8); }
  // 輪郭の外側にアルファが広がる分の余白(px)
  const margin = (level) => (level > 1 ? 3 : 2);

  const api = { fillCoverage, fillCoverageMulti, fillFiltered, fillBinary, coverage, margin, wideShare, THIN, KERNELS, AA_LEVELS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.PolygonRaster = api;
})(typeof window !== "undefined" ? window : globalThis);
