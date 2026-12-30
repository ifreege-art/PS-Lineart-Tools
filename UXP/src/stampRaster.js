// 取り込みブラシの描画エンジン（ID: plt-imported-stamp）。Photoshop非依存。標準ブラシ(StrokeEngine)とは独立。
//  中心線に沿って筆先を「取り込み元の間隔」で置く → 高解像度の面に重ね塗り(Source Over, 1回の濃さ=取り込み元の流量) →
//  標準ブラシと同じAAで縮小 → テクスチャをドキュメント座標に掛ける → 取り込み元の不透明度。
//  ブラシ固有の値は register の meta.render から読む。描画側(cfg)からは変更しない。
//  出力は標準ブラシのタイル経路と同じ形 {ok, tiles:[{left,top,width,height,rgba}], left, top, width, height, color}。
(function (root) {
  const ENGINE = "plt-imported-stamp", TS = 256, MAX_STAMPS = 200000, MAX_AREA = 64e6, MIN_STEP = 0.05;
  const DEFAULT_RENDER = { spacing: 25, base: "max", follow: false, flow: 1, opacity: 1, flowPressureMin: null, opacityPressureMin: null, texture: null };
  // AAは標準ブラシ(PolygonRaster)と同じ段階: aa0=二値 / aa1=ボックス / aa2=テント / aa3=3次Bスプライン（細い部分はテントと混合）
  const cache = new Map();   // tipId → {width, height, captureSize, render, levels, grain}
  const fail = (message) => ({ ok: false, message });

  // ---- テクスチャ ----
  // grain: {alpha(明るさ), width, height, wrap}。wrap=trueは繰り返し模様(原点固定)、falseは継ぎ目が出ないよう区画ごとに切り出す
  const hash = (a, b, c) => { let h = (Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(c, 1274126177)) | 0; h = Math.imul(h ^ (h >>> 13), 1103515245); return (h ^ (h >>> 16)) >>> 0; };
  function grainAt(g, X, Y) {
    if (g.wrap) return g.alpha[(Y % g.height) * g.width + (X % g.width)];
    const C = Math.max(1, Math.min(g.width, g.height) >> 1), cx = Math.floor(X / C), cy = Math.floor(Y / C);
    let u = X - cx * C, v = Y - cy * C; if (hash(cx, cy, 1) & 1) u = C - 1 - u; if (hash(cx, cy, 2) & 1) v = C - 1 - v;
    return g.alpha[(v + (hash(cx, cy, 4) % (g.height - C + 1))) * g.width + u + (hash(cx, cy, 3) % (g.width - C + 1))];
  }
  // 取り込み元の明るさ・コントラスト・反転を掛けた値 → 「削れやすさ」0..1 の表
  function heightTable(t) {
    const out = new Float32Array(256);
    for (let v = 0; v < 256; v++) { let q = (v - 128) * (1 + (t.contrast || 0) / 100) + 128 + (t.brightness || 0); q = Math.max(0, Math.min(255, q)); out[v] = 1 - (t.invert ? 255 - q : q) / 255; }
    return out;
  }
  // 合成式。height: 濃い所は埋まり、薄い所ほど模様が出る / multiply: 一様に掛ける / subtract: 一定量を削る
  const MODELS = {
    height: (c, h, k) => c * (1 + k) - k * h,
    multiply: (c, h, k) => c * (1 - k * h),
    subtract: (c, h, k) => c - k * h,
  };
  // cov(0..1) の w×h（左上が doc座標 x0,y0）にテクスチャを掛ける
  // measured: Photoshopの「テクスチャなし→あり」を実測した表。table[濃さ N段][模様の明るさ N段]、cmap: PLTの濃さ→Photoshopの濃さ
  const interp = (a, u) => { const q = Math.max(0, Math.min(1, u)) * (a.length - 1), i = Math.min(a.length - 2, Math.floor(q)); return a[i] + (a[i + 1] - a[i]) * (q - i); };
  function measured(c, g, t) {
    if (t.cmap) c = interp(t.cmap, c);
    const N = t.n, qc = Math.max(0, Math.min(1, c)) * (N - 1), qh = (g / 255) * (N - 1), i = Math.min(N - 2, Math.floor(qc)), j = Math.min(N - 2, Math.floor(qh)), u = qc - i, v = qh - j, T = t.table;
    return (T[i * N + j] * (1 - v) + T[i * N + j + 1] * v) * (1 - u) + (T[(i + 1) * N + j] * (1 - v) + T[(i + 1) * N + j + 1] * v) * u;
  }
  // depth: 画素ごとの深さの割合(0..1)。テクスチャの深さが筆圧で変わるブラシだけ指定する
  function applyTexture(cov, x0, y0, w, h, grain, t, binary, depth) {
    if (t.model === "measured") {
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (!cov[i]) continue; let v = measured(cov[i], grainAt(grain, x0 + x, y0 + y), t); if (depth) v = cov[i] + depth[i] * (v - cov[i]); cov[i] = binary ? (v >= 0.5 ? 1 : 0) : v; }
      return;
    }
    const f = MODELS[t.model] || MODELS.height, k = t.strength, H = heightTable(t);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; if (!cov[i]) continue;
      const v = Math.max(0, Math.min(1, f(cov[i], H[grainAt(grain, x0 + x, y0 + y)], depth ? k * depth[i] : k)));
      cov[i] = binary ? (v >= 0.5 ? 1 : 0) : v;
    }
  }
  // 線に沿った円で塗る面。radius/valueはスタンプごと。base=塗られない画素の値（core=旧形式の中央の帯、depth=テクスチャの深さ）
  function discs(stamps, ids, x0, y0, w, h, radius, value, base) {
    const out = new Float32Array(w * h).fill(base), cover = base ? new Float32Array(w * h) : out; let px = Infinity, py = Infinity;
    ids.forEach((i, n) => {
      const st = stamps[i], r = radius(st);
      if (n && n < ids.length - 1 && Math.abs(st.x - px) + Math.abs(st.y - py) < r / 8) return;
      px = st.x; py = st.y;
      const cx = st.x - x0, cy = st.y - y0, val = value(st);
      for (let y = Math.max(0, Math.floor(cy - r - 1)), ey = Math.min(h - 1, Math.ceil(cy + r + 1)); y <= ey; y++)
        for (let x = Math.max(0, Math.floor(cx - r - 1)), ex = Math.min(w - 1, Math.ceil(cx + r + 1)); x <= ex; x++) {
          const v = Math.min(1, r + 0.5 - Math.hypot(x + 0.5 - cx, y + 0.5 - cy));
          if (v > cover[y * w + x]) { cover[y * w + x] = v; if (base) out[y * w + x] = val; }
        }
    });
    return out;
  }
  // デュアルブラシの合成。p=主の筆先、d=2次の筆先（どちらも0..1）。Photoshopで選べる方式のうち式が分かるもの
  const BLENDS = {
    multiply: (p, d) => p * d,
    darken: (p, d) => Math.min(p, d),
    overlay: (b, s) => (b <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s)),
    colorDodge: (b, s) => (s >= 1 ? 1 : Math.min(1, b / (1 - s))),
    colorBurn: (b, s) => (s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s)),
    linearBurn: (p, d) => Math.max(0, p + d - 1),
    hardMix: (p, d) => (p + d >= 1 ? 1 : 0),
  };
  // dual: {mode, swap(下地を2次にする), clip(2次の無い所は塗らない)}
  function combine(p, d, dual) {
    const f = BLENDS[dual.mode] || BLENDS.multiply, out = new Float32Array(p.length);
    for (let i = 0; i < p.length; i++) {
      if (!(p[i] > 0) || (dual.clip && !(d[i] > 0))) continue;
      out[i] = Math.max(0, Math.min(1, dual.swap ? f(d[i], p[i]) : f(p[i], d[i])));
    }
    return out;
  }
  const entry = (tip, captureSize, render) => ({ width: tip.width, height: tip.height, captureSize, ox: tip.offsetX || 0, oy: tip.offsetY || 0, render: Object.assign({}, DEFAULT_RENDER, render), levels: root.BrushTip.mips(tip) });
  // tip: {alpha, width, height}, meta: {captureSize, render, grain, tip2(2次の筆先), bank(取り込んだ複数サンプル)}
  function register(id, tip, meta) {
    const e = entry(tip, meta.captureSize, meta.render); e.grain = meta.grain || null;
    const d = e.render.dual;
    if (d && meta.tip2) e.second = entry(meta.tip2, meta.captureSize, { spacing: d.spacing, scatter: d.scatter || null, flow: 1, opacity: 1 });
    if (e.render.response) e.render.response = weakOnly(e.render.response);
    if (e.render.useBank) { const list = usableBank(meta.bank || []); if (list.length > 1) e.bank = list.map((t) => entry(t, meta.captureSize, {})); }
    cache.set(id, e);
  }
  const unregister = (id) => cache.delete(id);
  // 濃さの実測倍率は弱い筆圧(20%以下)だけに使う。強い筆圧の倍率は元の直径で測った値で、線画の直径では逆に薄くなる（実機画素で確認）
  const WEAK = 0.2;
  const weakOnly = (table) => table.map(([e, v]) => [e, e <= WEAK + 1e-9 ? v : 1]).concat(table.some(([e]) => e > WEAK + 1e-9) || !table.length ? [] : [[1, 1]]);
  // サンプル群: ほとんど欠けた切り抜き（面積が中央値の1/4未満）は使わない
  function usableBank(bank) {
    const area = bank.map((t) => t.width * t.height).sort((a, b) => a - b), mid = area[area.length >> 1] || 0;
    return bank.filter((t) => t.width * t.height >= mid / 4);
  }

  // 中心線 line=[{x,y,s}]（sは弧長、昇順）の位置 s の座標
  function at(line, s, from) {
    let i = from || 0; while (i < line.length - 2 && line[i + 1].s < s) i++; while (i > 0 && line[i].s > s) i--;
    const a = line[i], b = line[i + 1], u = Math.max(0, Math.min(1, (s - a.s) / (b.s - a.s || 1)));
    return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, i };
  }
  // 間隔の基準になる直径。サイズ=筆先の長辺。base="min" は短辺を基準にする
  const spacingBase = (tip, w) => (tip.render.base === "min" ? (w * Math.min(tip.width, tip.height)) / Math.max(tip.width, tip.height) : w);
  // table=[[実効の濃さ, 倍率]]（濃さの昇順）。間は直線でつなぐ
  function respond(table, e) {
    if (e <= table[0][0]) return table[0][1];
    for (let i = 1; i < table.length; i++) if (e <= table[i][0]) { const a = table[i - 1], b = table[i]; return a[1] + ((b[1] - a[1]) * (e - a[0])) / (b[0] - a[0]); }
    return table[table.length - 1][1];
  }
  const byPressure = (min, p) => (min === null || min === undefined ? 1 : min + (1 - min) * Math.max(0, Math.min(1, p)));
  // ストロークごとの乱数の種。同じ線を描き直すと同じ結果になるように、線の形から決める
  const seedOf = (line, length) => hash(Math.round(line[0].x * 8), Math.round(line[0].y * 8), Math.round(length * 8));
  const random = (seed, i, channel) => hash(i, channel, seed) / 4294967296;
  // pressureAt(s): 0..1（なければ常に1）。f: そのスタンプの流量、c: 不透明度の上限（重ねても超えない）
  // ratio: 2次の筆先の直径 ÷ 主の直径
  function placeStamps(line, length, widthAt, tip, pressureAt, seed, ratio) {
    const R = tip.render, J = R.jitter || {}, sc = R.scatter || null, out = [];
    let s = 0, i = 0, n = 0;
    for (;;) {
      const w = widthAt(s) * (ratio || 1), p = at(line, s, i), step = Math.max(MIN_STEP, (spacingBase(tip, w) * R.spacing) / 100); i = p.i;
      if (w >= 0.05) {
        const r = Math.max(2, w / 4), a = at(line, Math.max(0, s - r), i), b = at(line, Math.min(length, s + r), i), dir = a.x !== b.x || a.y !== b.y ? Math.atan2(b.y - a.y, b.x - a.x) : 0;
        const pr = pressureAt ? pressureAt(s) : 1;
        const count = sc ? Math.max(1, Math.round((sc.count || 1) * (1 - random(seed, n, 9) * (sc.countJitter || 0)))) : 1;
        for (let k = 0; k < count; k++, n++) {
          const st = { x: p.x, y: p.y, w, angle: R.follow ? dir : 0, step, f: R.flow * byPressure(R.flowPressureMin, pr), c: byPressure(R.opacityPressureMin, pr), p: pr,
            e: R.opacityPressureMin === null || R.opacityPressureMin === undefined ? byPressure(R.flowPressureMin, pr) : byPressure(R.opacityPressureMin, pr), q: byPressure(R.roundnessPressureMin, pr) };
          if (J.size) st.w *= 1 - random(seed, n, 1) * J.size * (1 - (J.sizeMin || 0));
          if (J.angle) st.angle += (random(seed, n, 2) - 0.5) * 2 * Math.PI * J.angle;
          if (J.roundness) st.q *= 1 - random(seed, n, 3) * J.roundness * (1 - (J.roundnessMin || 0));
          if (J.flow) st.f *= 1 - random(seed, n, 4) * J.flow;
          if (J.opacity) st.c *= 1 - random(seed, n, 5) * J.opacity;
          if (tip.bank) st.v = hash(n, 8, seed) % tip.bank.length;
          const shape = shapeOf(tip, st);
          if (shape.ox || shape.oy) {   // 取り込んだ画像の中心が押した点からずれている分
            const k = st.w / tip.captureSize, c = Math.cos(st.angle), sn = Math.sin(st.angle);
            st.x += (shape.ox * c - shape.oy * sn) * k; st.y += (shape.ox * sn + shape.oy * c) * k;
          }
          if (sc && sc.amount) {
            const across = (random(seed, n, 6) * 2 - 1) * sc.amount * w, fwd = sc.bothAxes ? (random(seed, n, 7) * 2 - 1) * sc.amount * w : 0;
            st.x += -Math.sin(dir) * across + Math.cos(dir) * fwd; st.y += Math.cos(dir) * across + Math.sin(dir) * fwd;
          }
          out.push(st);
        }
        if (out.length > MAX_STAMPS) return null;
      }
      if (s >= length) return out;
      if (s + step <= length) s += step; else if (length - s >= step / 2) s = length; else return out;   // 終点は、残りが間隔の半分以上あるときだけ置く
    }
  }
  const shapeOf = (tip, st) => (tip.bank ? tip.bank[st.v] : tip);
  const extent = (st, tip) => {   // 回転後の半幅・半高（doc px）
    const t = shapeOf(tip, st), k = st.w / t.captureSize, c = Math.abs(Math.cos(st.angle)), sn = Math.abs(Math.sin(st.angle));
    return [((c * t.width + sn * t.height) * k) / 2, ((sn * t.width + c * t.height) * k) / 2];
  };
  // hi: 高解像度の面(0..255)。原点は doc座標 (ox,oy)、1docpx = S セル
  function stamp(hi, W, H, ox, oy, S, st, tip, full) {
    const shape = shapeOf(tip, st), scale = st.w / shape.captureSize, levels = shape.levels;
    let m = levels[0]; for (const l of levels) if (l.k * scale * S <= 1) m = l;   // 標本間隔に見合う縮小段
    const c = Math.cos(st.angle), sn = Math.sin(st.angle), [ex, ey] = extent(st, tip), inv = 1 / (scale * m.k), cu = shape.width / 2 / m.k, cv = shape.height / 2 / m.k;
    // 円形度の変化: 筆先の基準角度に直交する方向へ q 倍に潰す
    const q0 = st.q === undefined ? 1 : Math.max(0.01, st.q), squash = q0 < 0.999, ac = Math.cos(((tip.render.angle || 0) * Math.PI) / 180), as = Math.sin(((tip.render.angle || 0) * Math.PI) / 180);
    const x0 = Math.max(0, Math.floor((st.x - ex - ox) * S) - 1), x1 = Math.min(W - 1, Math.ceil((st.x + ex - ox) * S) + 1);
    const y0 = Math.max(0, Math.floor((st.y - ey - oy) * S) - 1), y1 = Math.min(H - 1, Math.ceil((st.y + ey - oy) * S) + 1);
    const a = m.a, mw = m.width, mh = m.height, lut = lutFor(full ? tip.render.flow : st.f);
    const cap = full ? 255 : st.c * 255;
    if (!sn && c === 1 && !squash) return straight(hi, W, ox, oy, S, st, m, inv, cu, cv, lut, cap, x0, x1, y0, y1);
    for (let y = y0; y <= y1; y++) {
      const dy = oy + (y + 0.5) / S - st.y;
      for (let x = x0; x <= x1; x++) {
        const dx = ox + (x + 0.5) / S - st.x;
        const n = y * W + x;
        if (!(hi[n] < cap - 0.5)) continue;   // 上限に達した画素は読み飛ばす（結果は変わらない）
        let lx = dx * c + dy * sn, ly = dy * c - dx * sn;
        if (squash) { const a1 = lx * ac - ly * as, b1 = (lx * as + ly * ac) / q0; lx = a1 * ac + b1 * as; ly = -a1 * as + b1 * ac; }
        const u = cu + lx * inv - 0.5, v = cv + ly * inv - 0.5;
        const iu = Math.floor(u), iv = Math.floor(v);
        if (iu < -1 || iv < -1 || iu >= mw || iv >= mh) continue;
        const tx = u - iu, ty = v - iv, l = iu >= 0, r = iu + 1 < mw, t = iv >= 0, b = iv + 1 < mh;
        const val = (l && t ? a[iv * mw + iu] * (1 - tx) * (1 - ty) : 0) + (r && t ? a[iv * mw + iu + 1] * tx * (1 - ty) : 0) + (l && b ? a[(iv + 1) * mw + iu] * (1 - tx) * ty : 0) + (r && b ? a[(iv + 1) * mw + iu + 1] * tx * ty : 0);
        let q = (val * 255 + 0.5) | 0;
        if (q > 255) q = 255;
        if (q) hi[n] += (cap - hi[n]) * lut[q];
      }
    }
  }
  let lutValue = NaN; const LUT = new Float32Array(256);
  function lutFor(f) { if (f !== lutValue) { for (let q = 1; q < 256; q++) LUT[q] = (q / 255) * f; lutValue = f; } return LUT; }
  // 回転も潰しも無い場合の同じ計算。列の係数を先に求め、筆先が透明だけの行と列は読まない（結果は変わらない）
  let colI = new Int32Array(1024), colT = new Float64Array(1024);
  function extents(m) {
    if (m.lo) return m;
    m.lo = new Int32Array(m.height).fill(m.width); m.hi = new Int32Array(m.height).fill(-1);
    for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) if (m.a[y * m.width + x] > 0) { if (x < m.lo[y]) m.lo[y] = x; m.hi[y] = x; }
    return m;
  }
  function straight(hi, W, ox, oy, S, st, m, inv, cu, cv, lut, cap, x0, x1, y0, y1) {
    const n = x1 - x0 + 1; if (n <= 0) return;
    if (n > colI.length) { colI = new Int32Array(n * 2); colT = new Float64Array(n * 2); }
    const a = m.a, mw = m.width, mh = m.height, limit = cap - 0.5; extents(m);
    for (let k = 0; k < n; k++) { const u = cu + (ox + (x0 + k + 0.5) / S - st.x) * inv - 0.5, iu = Math.floor(u); colI[k] = iu; colT[k] = u - iu; }
    for (let y = y0; y <= y1; y++) {
      const v = cv + (oy + (y + 0.5) / S - st.y) * inv - 0.5, iv = Math.floor(v);
      if (iv < -1 || iv >= mh) continue;
      const t = iv >= 0, b = iv + 1 < mh, ty = v - iv;
      const first = Math.min(t ? m.lo[iv] : mw, b ? m.lo[iv + 1] : mw) - 1, last = Math.max(t ? m.hi[iv] : -1, b ? m.hi[iv + 1] : -1);
      let k = 0, e = n - 1; while (k <= e && colI[k] < first) k++; while (e >= k && colI[e] > last) e--;
      for (let p = y * W + x0 + k; k <= e; k++, p++) {
        const h = hi[p]; if (!(h < limit)) continue;
        const iu = colI[k]; if (iu < -1 || iu >= mw) continue;
        const tx = colT[k], l = iu >= 0, r = iu + 1 < mw;
        const val = (l && t ? a[iv * mw + iu] * (1 - tx) * (1 - ty) : 0) + (r && t ? a[iv * mw + iu + 1] * tx * (1 - ty) : 0) + (l && b ? a[(iv + 1) * mw + iu] * (1 - tx) * ty : 0) + (r && b ? a[(iv + 1) * mw + iu + 1] * tx * ty : 0);
        let q = (val * 255 + 0.5) | 0;
        if (q > 255) q = 255;
        if (q) hi[p] = h + (cap - h) * lut[q];
      }
    }
  }
  const box = { R: 0.5, density: (m) => (m < 0.5 ? 1 : 0) };
  // 高解像度の面をフィルタ k で縮小する。pad は面の外周の余白(px)
  function filter(hi, W, tw, th, S, pad, k) {
    const out = new Float32Array(tw * th), offs = [], ws = []; let sum = 0;
    for (let i = -pad * S; i < (pad + 1) * S; i++) { const v = k.density(Math.abs((i + 0.5) / S - 0.5)); if (v > 0) { offs.push(i); ws.push(v); sum += v; } }
    const H = (th + 2 * pad) * S, tmp = new Float32Array(tw * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < tw; x++) { let v = 0; const b = y * W + (x + pad) * S; for (let n = 0; n < offs.length; n++) v += hi[b + offs[n]] * ws[n]; tmp[y * tw + x] = v / sum; }
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) { let v = 0; for (let n = 0; n < offs.length; n++) v += tmp[((y + pad) * S + offs[n]) * tw + x] * ws[n]; out[y * tw + x] = v / sum / 255; }
    return out;
  }
  // 高解像度の面 → 画素。thin=[スタンプ…] は aa3 で細い部分(PolygonRaster.THIN未満)をテント側へ寄せる対象
  function resolve(hi, W, tw, th, S, pad, level, thin, x0, y0) {
    const P = root.PolygonRaster;
    if (level < 0) {   // なし: 画素中心の点を取り、半分以上なら塗る
      const out = new Float32Array(tw * th);
      for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) out[y * tw + x] = hi[((y + pad) * S + (S >> 1)) * W + (x + pad) * S + (S >> 1)] >= 128 ? 1 : 0;
      return out;
    }
    if (level === 0) return filter(hi, W, tw, th, S, pad, box);
    if (level === 1) return filter(hi, W, tw, th, S, pad, P.KERNELS.tent);
    const wide = filter(hi, W, tw, th, S, pad, P.KERNELS.cubic);
    let share = null;
    for (const st of thin) {
      const r = st.w / 2 + 2.5, v = P.wideShare(st.w), cx = st.x - x0, cy = st.y - y0;
      if (cx + r < 0 || cy + r < 0 || cx - r > tw || cy - r > th) continue;
      if (!share) share = new Float32Array(tw * th).fill(1);
      for (let y = Math.max(0, Math.floor(cy - r)), ey = Math.min(th - 1, Math.floor(cy + r)); y <= ey; y++)
        for (let x = Math.max(0, Math.floor(cx - r)), ex = Math.min(tw - 1, Math.floor(cx + r)); x <= ex; x++)
          if (v < share[y * tw + x] && (x + 0.5 - cx) * (x + 0.5 - cx) + (y + 0.5 - cy) * (y + 0.5 - cy) <= r * r) share[y * tw + x] = v;
    }
    if (share) { const tent = filter(hi, W, tw, th, S, pad, P.KERNELS.tent); for (let i = 0; i < wide.length; i++) if (share[i] < 1) wide[i] = tent[i] + share[i] * (wide[i] - tent[i]); }
    return wide;
  }
  // 診断用: 実際に使った値
  function info(stamps, tip) {
    const R = tip.render, mean = (f) => Math.round((stamps.reduce((a, q) => a + f(q), 0) / stamps.length) * 100) / 100;
    return { spacingPercent: R.spacing, spacingPx: mean((q) => q.step), diameterPx: mean((q) => q.w), stamps: stamps.length, flow: R.flow, opacity: R.opacity, stampAlpha: mean((q) => q.f), ceiling: mean((q) => q.c), follow: R.follow, texture: R.texture && tip.grain ? { model: R.texture.model, strength: R.texture.strength } : null };
  }
  // o: {line, length, widthAt(s), pressureAt(s), cfg:{tipId}, aa, color, docW, docH}
  function* renderGen(o) {
    const tip = cache.get(o.cfg.tipId), level = root.PolygonRaster.AA_LEVELS[o.aa];
    if (!tip) return fail("取り込みブラシの筆先が読み込まれていません。ブラシを選び直してください。");
    if (level === undefined) return fail("AA指定が不正です。");
    const seed = o.seed === undefined ? seedOf(o.line, o.length) : o.seed, stamps = placeStamps(o.line, o.length, o.widthAt, tip, o.pressureAt, seed), pad = level > 1 ? 2 : 1;
    const dual = tip.second ? tip.render.dual : null, second = dual ? placeStamps(o.line, o.length, o.widthAt, tip.second, null, hash(seed, 2, 3), dual.ratio) : null;
    if (!stamps || (dual && !second)) return fail("線が長すぎます（スタンプ数の上限）。間隔を広げてください。");
    if (!stamps.length) return fail("描画されるピクセルがありません。（線の長さ" + Number(o.length).toFixed(1) + "px・始点の幅" + Number(o.widthAt(0)).toFixed(2) + "px）");
    let X0 = Infinity, Y0 = Infinity, X1 = -Infinity, Y1 = -Infinity, maxW = 0;
    const boxes = stamps.map((st) => { const [ex, ey] = extent(st, tip), b = [st.x - ex, st.y - ey, st.x + ex, st.y + ey]; X0 = Math.min(X0, b[0]); Y0 = Math.min(Y0, b[1]); X1 = Math.max(X1, b[2]); Y1 = Math.max(Y1, b[3]); maxW = Math.max(maxW, st.w); return b; });
    const left = Math.max(0, Math.floor(X0) - pad), top = Math.max(0, Math.floor(Y0) - pad), right = Math.min(o.docW, Math.ceil(X1) + pad), bottom = Math.min(o.docH, Math.ceil(Y1) + pad);
    if (right <= left || bottom <= top) return fail("描画範囲がドキュメントと交差しません。");
    const width = right - left, height = bottom - top; if (width * height > MAX_AREA) return fail("描画範囲が大きすぎます。");
    let S = maxW <= 8 ? 8 : maxW <= 48 ? 4 : 2;
    const buckets = new Map(), buckets2 = new Map();
    const fill = (map, b, i) => {
      for (let ty = Math.max(0, Math.floor((b[1] - pad - top) / TS)); ty <= Math.floor((b[3] + pad - top) / TS) && ty * TS < height; ty++)
        for (let tx = Math.max(0, Math.floor((b[0] - pad - left) / TS)); tx <= Math.floor((b[2] + pad - left) / TS) && tx * TS < width; tx++) { const key = tx + "," + ty; if (!map.has(key)) map.set(key, []); map.get(key).push(i); }
    };
    boxes.forEach((b, i) => fill(buckets, b, i));
    if (second) second.forEach((st, i) => { const [ex, ey] = extent(st, tip.second); fill(buckets2, [st.x - ex, st.y - ey, st.x + ex, st.y + ey], i); });
    const R = tip.render, tex = R.texture && tip.grain ? R.texture : null;
    const weak = stamps.some((st) => st.f < R.flow || st.c < 1);
    const tiles = [], c = o.color || [0, 0, 0];
    for (const [key, ids] of buckets) {
      yield;
      const [tx, ty] = key.split(",").map(Number), x = left + tx * TS, y = top + ty * TS, w = Math.min(TS, right - x), h = Math.min(TS, bottom - y);
      const W = (w + 2 * pad) * S, H = (h + 2 * pad) * S, hi = new Float32Array(W * H);
      for (const i of ids) stamp(hi, W, H, x - pad, y - pad, S, dual && dual.flow && dual.flow !== 1 ? Object.assign({}, stamps[i], { f: stamps[i].f * dual.flow }) : stamps[i], tip);
      const thin = level > 1 ? ids.map((i) => stamps[i]).filter((st) => st.w < root.PolygonRaster.THIN) : null;
      let cov = resolve(hi, W, w, h, S, pad, level, thin, x, y); const rgba = new Uint8Array(w * h * 4); let hit = false;
      // 2次の筆先（デュアルブラシ）の面
      let mask = null;
      if (dual) {
        const hi2 = new Float32Array(W * H), ids2 = buckets2.get(key) || [];
        for (const i of ids2) stamp(hi2, W, H, x - pad, y - pad, S, second[i], tip.second);
        mask = resolve(hi2, W, w, h, S, pad, level, level > 1 ? ids2.map((i) => second[i]).filter((st) => st.w < root.PolygonRaster.THIN) : null, x, y);
      }
      // テクスチャの深さが筆圧で変わる場合の、画素ごとの深さ
      const depth = tex && R.depthPressureMin !== null && R.depthPressureMin !== undefined ? discs(stamps, ids, x, y, w, h, (st) => st.w / 2 + 1, (st) => byPressure(R.depthPressureMin, st.p), 1) : null;
      const blend = (a) => (mask ? combine(a, mask, dual) : a);
      // 2次の筆先の合成とテクスチャの順番は、取り込み時の照合で決める
      const textured = (a) => {
        const base = mask && dual.textureFirst ? a.slice() : blend(a).slice();
        applyTexture(base, x, y, w, h, tip.grain, tex, false, depth);
        return mask && dual.textureFirst ? blend(base) : base;
      };
      const solid = tex && R.core && !mask ? cov.slice() : null;
      // 実測表(measured): 筆圧の流量・不透明度は描点ごとの値なので、そのまま重ねた濃さにテクスチャを掛ける
      // （ツールバーの不透明度だけがテクスチャの後）。近似式は弱い筆圧で削り切るため、筆圧なしの濃さに掛ける
      if (tex && weak && tex.model !== "measured") {
        const hf = new Float32Array(W * H);
        for (const i of ids) stamp(hf, W, H, x - pad, y - pad, S, stamps[i], tip, true);
        const raw = resolve(hf, W, w, h, S, pad, level, thin, x, y), base = blend(raw), now = blend(cov), done = textured(raw);
        cov = done.map((v, i) => (base[i] > 0 ? v * Math.min(1, now[i] / base[i]) : 0));
      } else cov = tex ? textured(cov) : blend(cov);
      if (solid) { const m = discs(stamps, ids, x, y, w, h, (st) => R.core.half * Math.sqrt(st.w / R.core.ref), () => 1, 0); for (let i = 0; i < cov.length; i++) if (m[i] > 0) cov[i] += m[i] * (solid[i] - cov[i]); }
      // 筆圧ごとの濃さを、取り込み時にPhotoshopの線と比べて測った倍率で合わせる
      if (R.response) {
        const em = discs(stamps, ids, x, y, w, h, (st) => st.w / 2 + 2, (st) => st.e, -1);
        for (let i = 0; i < cov.length; i++) if (cov[i] > 0) cov[i] = Math.min(1, cov[i] * respond(R.response, (em[i] < 0 ? 1 : em[i]) * R.opacity));
      }
      if (level < 0) for (let i = 0; i < cov.length; i++) cov[i] = cov[i] >= 0.5 ? 1 : 0;
      for (let i = 0; i < cov.length; i++) { rgba[i * 4] = c[0]; rgba[i * 4 + 1] = c[1]; rgba[i * 4 + 2] = c[2]; const a = Math.round(Math.min(1, cov[i]) * R.opacity * 255); if (a) { rgba[i * 4 + 3] = a; hit = true; } }
      if (hit) tiles.push({ left: x, top: y, width: w, height: h, rgba });
    }
    if (!tiles.length) return fail("描画されるピクセルがありません。（点" + stamps.length + "・最大幅" + maxW.toFixed(2) + "px・最大の濃さ" + Math.max(...stamps.map((st) => st.f * st.c)).toFixed(3) + "）");
    return { ok: true, engine: ENGINE, stamp: info(stamps, tip), tiles, left, top, width, height, color: c, stamps: stamps.length, supersample: S };
  }
  function render(o) { const g = renderGen(o); for (;;) { const n = g.next(); if (n.done) return n.value; } }
  const api = { ENGINE, usableBank, register, unregister, has: (id) => cache.has(id), placeStamps, seedOf, combine, BLENDS: Object.keys(BLENDS), renderGen, render, applyTexture, MODELS: Object.keys(MODELS), DEFAULT_RENDER, get: (id) => cache.get(id) };
  if (typeof module !== "undefined" && module.exports) module.exports = api; root.StampRaster = api;
})(typeof window !== "undefined" ? window : globalThis);
