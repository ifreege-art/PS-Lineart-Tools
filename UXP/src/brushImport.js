// Photoshopで選択中のブラシを、一時ドキュメントに1回だけ押して筆先の画像として取り込む（試作）。
//  元のドキュメントには何も描かない。一時ドキュメントは保存せず閉じる。前景色とブラシ直径は一時的に変えて戻す。
//  これはPhotoshopが描いた結果の画像であり、Photoshop内部の筆先データそのものではない。
(function (root) {
  const TEMP = "PLT_BRUSH_CAPTURE_";
  const err = (code, message) => Object.assign(new Error(message), { code, stage: "brush-import" });
  const num = (v) => (typeof v === "number" ? v : v && typeof v._value === "number" ? v._value : null);
  const list = (c) => { const out = []; if (c) for (let i = 0; i < c.length; i++) out.push(c[i]); return out; };
  // 記述子に実在する値だけを写す
  function settingsFrom(o) {
    const b = (o && o.brush) || {}, s = { tipType: b._obj || null };
    for (const [k, v] of [["diameter", b.diameter], ["hardness", b.hardness], ["angle", b.angle], ["roundness", b.roundness], ["spacing", b.spacing], ["opacity", o && o.opacity], ["flow", o && o.flow]]) if (num(v) !== null) s[k] = num(v);
    if (typeof b.name === "string") s.name = b.name;
    if (typeof b.sampledData === "string") s.sampledDataId = b.sampledData;
    for (const k of ["flipX", "flipY"]) if (typeof b[k] === "boolean") s[k] = b[k];
    if (o && o.mode && o.mode._value) s.mode = String(o.mode._value);
    return s;
  }
  // ---- 取り込み元の設定 → 描画に使う値 ----
  // 変化の制御(bVTy): 2=ペンの筆圧, 6=進行方向
  const PRESSURE = 2, DIRECTION = 6;
  const ctrl = (d) => (d && typeof d.bVTy === "number" ? d.bVTy : d && typeof d.$bVTy === "number" ? d.$bVTy : 0);
  const minOf = (d) => (d ? (num(d.minimum) || num(d.$mnm) || 0) / 100 : 0);
  function profileFrom(o) {
    const b = (o && o.brush) || {}, pct = (v, def) => (num(v) === null ? def : num(v) / 100);
    const paint = o.usePaintDynamics !== false, flowV = o.$prVr || o.prVr, opV = o.$opVr || o.opVr, angle = o.angleDynamics;
    return {
      spacing: num(b.spacing) === null ? null : num(b.spacing), flow: pct(o.flow, 1), opacity: pct(o.opacity, 1),
      follow: o.useTipDynamics === true && ctrl(angle) === DIRECTION,
      flowPressureMin: paint && ctrl(flowV) === PRESSURE ? minOf(flowV) : null,
      opacityPressureMin: paint && ctrl(opV) === PRESSURE ? minOf(opV) : null,
      sizePressureMin: o.useTipDynamics === true && ctrl(o.$szVr || o.szVr) === PRESSURE ? (num(o.minimumDiameter) || 0) / 100 : null,
      texture: o.useTexture === true ? { name: o.texture && o.texture.name || null, scale: num(o.textureScale) === null ? 100 : num(o.textureScale), depth: num(o.textureDepth), brightness: num(o.textureBrightness) || 0, contrast: num(o.textureContrast) || 0, invert: o.invertTexture === true, blendMode: o.textureBlendMode && o.textureBlendMode._value || null } : null,
    };
  }
  // ランダム変化・散布・デュアルブラシ。取得できた値だけを使う
  function behaviorFrom(o) {
    const pct = (v) => (num(v) || 0) / 100, out = {}, tipDyn = o.useTipDynamics === true, paint = o.usePaintDynamics !== false, jit = (d) => (d ? pct(d.jitter) : 0);
    const size = o.$szVr || o.szVr, round = o.roundnessDynamics, flowV = o.$prVr || o.prVr, opV = o.$opVr || o.opVr, J = {};
    if (tipDyn) { if (jit(size)) { J.size = jit(size); J.sizeMin = pct(o.minimumDiameter); } if (jit(o.angleDynamics)) J.angle = jit(o.angleDynamics); if (jit(round)) { J.roundness = jit(round); J.roundnessMin = pct(o.minimumRoundness); } }
    if (paint) { if (jit(flowV)) J.flow = jit(flowV); if (jit(opV)) J.opacity = jit(opV); }
    if (Object.keys(J).length) out.jitter = J;
    if (tipDyn && ctrl(round) === PRESSURE) out.roundnessPressureMin = pct(o.minimumRoundness);
    if (o.useTexture === true && ctrl(o.textureDepthDynamics) === PRESSURE) out.depthPressureMin = pct(o.minimumDepth);
    if (o.useScatter === true) out.scatter = { amount: jit(o.scatterDynamics), bothAxes: o.bothAxes === true, count: num(o.count) || 1, countJitter: jit(o.countDynamics) };
    const b = o.brush || {}; if (num(b.angle)) out.angle = num(b.angle);
    return out;
  }
  // デュアルブラシの設定。ratio=2次の直径÷主の直径
  function dualFrom(o) {
    const d = o && o.dualBrush, b = d && d.brush, main = num(o && o.brush && o.brush.diameter);
    if (!d || d.useDualBrush !== true || !b || !num(b.diameter) || !main) return null;
    const mode = d.blendMode && d.blendMode._value || "", spacings = [...new Set([num(b.spacing), num(d.spacing)].filter((v) => v > 0))];
    return { brush: b, mode, known: root.StampRaster.BLENDS.includes(mode), ratio: num(b.diameter) / main, spacings: spacings.length ? spacings : [25],
      scatter: d.useScatter === true ? { amount: (num(d.scatterDynamics && d.scatterDynamics.jitter) || 0) / 100, bothAxes: d.bothAxes === true, count: num(d.count) || 1, countJitter: (num(d.countDynamics && d.countDynamics.jitter) || 0) / 100 } : num(d.count) > 1 ? { amount: 0, count: num(d.count) } : null };
  }
  // 機能ごとの状態: captured=値を取得した / parsed=意味を解釈した / implemented=描画に反映 / approximate=近似 / unsupported=未対応
  function features(o, got) {
    const out = [], add = (name, status, note) => out.push(note ? { name, status, note } : { name, status }), B = behaviorFrom(o), J = B.jitter || {}, p = profileFrom(o);
    add("筆先の形状", "implemented", "Photoshopで押した画像"); add("間隔", "implemented"); add("流量・不透明度", "implemented");
    if (p.sizePressureMin !== null) add("サイズの筆圧変化", "implemented"); if (J.size) add("サイズのジッター", "approximate", "乱数の並びはPhotoshopと異なる");
    if (p.follow) add("角度の進行方向追従", "implemented"); if (J.angle) add("角度のジッター", "approximate", "乱数の並びはPhotoshopと異なる");
    if (B.roundnessPressureMin !== undefined) add("円形度の筆圧変化", "approximate", "取り込んだ画像を潰して表現"); if (J.roundness) add("円形度のジッター", "approximate", "取り込んだ画像を潰して表現");
    if (p.flowPressureMin !== null) add("流量の筆圧変化", "implemented"); if (p.opacityPressureMin !== null) add("不透明度の筆圧変化", "implemented");
    if (J.flow) add("流量のジッター", "approximate", "乱数の並びはPhotoshopと異なる"); if (J.opacity) add("不透明度のジッター", "approximate", "乱数の並びはPhotoshopと異なる");
    if (o.useScatter === true) add("散布", o.scatterDynamics ? "approximate" : "captured", o.scatterDynamics ? "乱数の並びはPhotoshopと異なる" : "値を読めません");
    if (p.texture) add("テクスチャ", got.grain ? "approximate" : "captured"); if (B.depthPressureMin !== undefined) add("テクスチャの深さの筆圧変化", got.grain ? "approximate" : "captured");
    if (o.dualBrush && o.dualBrush.useDualBrush === true) {
      if (got.second) add("デュアルブラシ", "approximate", "2次の筆先を取得。合成は照合で選んだ式" + (got.known ? "" : "（方式 " + got.mode + " は式が未対応のため乗算）"));
      else if (got.bank) add("デュアルブラシ", "approximate", "2次の筆先は取得できず、複合筆先" + got.bank + "種を使い分ける"); else add("デュアルブラシ", "unsupported", "2次の筆先を取得できませんでした");
    }
    const other = [o.$szVr || o.szVr, o.angleDynamics, o.roundnessDynamics, o.$prVr || o.prVr, o.$opVr || o.opVr, o.textureDepthDynamics].some((d) => ![0, PRESSURE, DIRECTION].includes(ctrl(d)));
    if (other) add("筆圧・進行方向以外の制御（フェード・傾きなど）", "unsupported");
    for (const [k, label] of [["useColorDynamics", "カラーの変化"], ["wetEdges", "ウェットエッジ"], ["noise", "ノイズ"], ["useBrushPose", "ブラシポーズ"], ["protectTexture", "テクスチャ保護"], ["textureEachTip", "描点ごとにテクスチャ"]]) if (o[k] === true) add(label, "unsupported");
    return out;
  }
  const STATUS = { captured: "取得のみ", parsed: "解釈のみ", implemented: "再現", approximate: "近似", unsupported: "未対応" };
  const dynamicsFrom = (o) => { const out = {}; for (const k of ["useTipDynamics", "$szVr", "minimumDiameter", "angleDynamics", "roundnessDynamics", "minimumRoundness", "usePaintDynamics", "$prVr", "prVr", "$opVr", "opVr", "useScatter", "useColorDynamics", "dualBrush", "wetEdges", "noise", "useBrushPose", "textureEachTip", "TxtC", "textureDepthDynamics", "minimumDepth", "scatterDynamics", "countDynamics", "count", "bothAxes", "protectTexture", "brushProjection", "tiltScale"]) if (o[k] !== undefined) out[k] = o[k]; return out; };
  // ---- テクスチャ模様 ----
  // 塗りつぶした面の繰り返し周期（なければ0）。lum: N×N の明るさ
  function periodOf(lum, N, vertical) {
    const at = vertical ? (a, b) => lum[a * N + b] : (a, b) => lum[b * N + a];
    for (let p = 4; p <= N / 2; p++) {
      let sum = 0, n = 0, bad = false;
      for (let b = 0; b < N && !bad; b += 37) for (let a = 0; a + p < N; a += 3) { sum += Math.abs(at(a, b) - at(a + p, b)); n++; if (n > 40 && sum / n > 1.5) { bad = true; break; } }
      if (!bad && n && sum / n <= 1.5) return p;
    }
    return 0;
  }
  // 1周期(w×h)を scale% に面積平均で縮小（端は折り返し）
  function shrink(lum, N, w, h, scale) {
    const k = scale / 100, W = Math.max(1, Math.round(w * k)), H = Math.max(1, Math.round(h * k)), out = new Uint8Array(W * H), sx = w / W, sy = h / H, nx = Math.max(1, Math.ceil(sx)), ny = Math.max(1, Math.ceil(sy));
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let v = 0; for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) v += lum[(Math.floor((y + (j + 0.5) / ny) * sy) % h) * N + (Math.floor((x + (i + 0.5) / nx) * sx) % w)]; out[y * W + x] = Math.round(v / (nx * ny)); }
    return { alpha: out, width: W, height: H };
  }
  function tileFrom(lum, N, scale) {
    let lo = 255, hi = 0; for (let i = 0; i < lum.length; i += 97) { if (lum[i] < lo) lo = lum[i]; if (lum[i] > hi) hi = lum[i]; }
    if (hi - lo < 4) return null;   // 模様が塗られていない
    const px = periodOf(lum, N, false), py = periodOf(lum, N, true);
    return Object.assign(shrink(lum, N, px || N, py || N, scale), { wrap: true, period: [px, py], method: "pattern-fill" });
  }
  // ---- 合わせ込み: Photoshopの試し描き(ref)に近いテクスチャの掛け方を選ぶ ----
  // refs: [{alpha(W×H), cov(PLTのテクスチャなしの結果, 同じ大きさ)}]
  function fitTexture(refs, W, H, grain, texture, opacity) {
    const SR = root.StampRaster, band = refs.map((r) => { const idx = []; for (let i = 0; i < r.alpha.length; i++) if (r.alpha[i] > 0 || r.cov[i] > 0) idx.push(i); return idx; });
    const score = (t) => {
      let q = 0, mae = 0, n = 0;
      refs.forEach((r, k) => {
        const idx = band[k]; if (!idx.length) return;
        const c = new Float32Array(r.cov.length); for (const i of idx) c[i] = r.cov[i] / 255 / (opacity || 1);
        if (t) SR.applyTexture(c, 0, 0, W, H, grain, t, false);
        const a = Float32Array.from(idx, (i) => Math.min(1, c[i]) * opacity * 255), b = Float32Array.from(idx, (i) => r.alpha[i]);
        for (let j = 0; j < a.length; j++) mae += Math.abs(a[j] - b[j]);
        a.sort(); b.sort(); for (let j = 0; j < a.length; j++) q += Math.abs(a[j] - b[j]);
        n += idx.length;
      });
      return { dist: n ? q / n : Infinity, mae: n ? mae / n : Infinity };
    };
    const cands = [];
    for (const [model, ks] of [["height", [0.25, 0.5, 1, 2, 4, 8]], ["multiply", [0.25, 0.5, 0.75, 1]], ["subtract", [0.15, 0.3, 0.5, 0.75, 0.9, 1]]])
      for (const strength of ks) for (const invert of [texture.invert, !texture.invert]) { const t = Object.assign({}, texture, { model, strength, invert }); cands.push(Object.assign(score(t), { t })); }
    const best = Math.min(...cands.map((c) => c.dist)), pick = cands.filter((c) => c.dist <= best * 1.1 + 0.2).sort((a, b) => a.mae - b.mae)[0], none = score(null);
    const r1 = (v) => Math.round(v * 10) / 10;
    return { texture: pick.dist < none.dist ? pick.t : null, distance: r1(pick.dist), meanDiff: r1(pick.mae), withoutTexture: { distance: r1(none.dist), meanDiff: r1(none.mae) } };
  }
  // 分布と画素差で比べる（ランダムに位置が変わるため分布を重視）
  function distanceOf(a, b) {
    const idx = []; for (let i = 0; i < a.length; i++) if (a[i] > 0 || b[i] > 0) idx.push(i);
    if (!idx.length) return { dist: Infinity, mae: Infinity };
    const x = Float32Array.from(idx, (i) => a[i]), y = Float32Array.from(idx, (i) => b[i]); let mae = 0, q = 0;
    for (let j = 0; j < x.length; j++) mae += Math.abs(x[j] - y[j]);
    x.sort(); y.sort(); for (let j = 0; j < x.length; j++) q += Math.abs(x[j] - y[j]);
    return { dist: q / idx.length, mae: mae / idx.length };
  }
  const pickBest = (list) => { const best = Math.min(...list.map((c) => c.dist)); return list.filter((c) => c.dist <= best * 1.1 + 0.2).sort((a, b) => a.mae - b.mae)[0]; };
  // デュアルブラシの合わせ込み。layers=[{spacing, p(主の濃さ0..1), d(2次の濃さ0..1)}]、plain/textured=Photoshopの画素(0..255)
  //  1) テクスチャなしの線で、合成の下地・切り抜き・2次の間隔を選ぶ  2) ありの線で、テクスチャの掛け方と順番を選ぶ
  function fitDual(layers, plain, textured, W, H, grain, texture, mode, opacity) {
    const SR = root.StampRaster, to255 = (c) => Float32Array.from(c, (v) => Math.min(1, v) * opacity * 255), combos = [];
    for (const l of layers) for (const swap of [false, true]) for (const clip of [false, true]) {
      const dual = { mode, swap, clip }; combos.push(Object.assign(distanceOf(to255(SR.combine(l.p, l.d, dual)), plain), { dual, layer: l }));
    }
    const shape = pickBest(combos), l = shape.layer, r1 = (v) => Math.round(v * 10) / 10;
    const out = { dual: Object.assign({ spacing: l.spacing, flow: l.flow === undefined ? 1 : l.flow, textureFirst: false }, shape.dual), texture: null, plainDistance: r1(shape.dist), plainMeanDiff: r1(shape.mae), distance: r1(shape.dist), meanDiff: r1(shape.mae) };
    if (!texture || !grain || !textured) return out;
    const cands = [];
    for (const [model, ks] of [["height", [0.25, 0.5, 1, 2, 4]], ["multiply", [0.25, 0.5, 0.75, 1]], ["subtract", [0.15, 0.3, 0.5, 0.75, 0.9, 1]]])
      for (const strength of ks) for (const invert of [texture.invert, !texture.invert]) for (const textureFirst of [false, true]) {
        const t = Object.assign({}, texture, { model, strength, invert }), a = textureFirst ? l.p.slice() : SR.combine(l.p, l.d, shape.dual);
        SR.applyTexture(a, 0, 0, W, H, grain, t, false);
        cands.push(Object.assign(distanceOf(to255(textureFirst ? SR.combine(a, l.d, shape.dual) : a), textured), { t, textureFirst }));
      }
    const best = pickBest(cands);
    return Object.assign(out, { texture: best.t, dual: Object.assign(out.dual, { textureFirst: best.textureFirst }), distance: r1(best.dist), meanDiff: r1(best.mae) });
  }
  // 画像が同じかどうか（同じ画像の複製を別サンプルとして数えない）
  const distinct = (list) => new Set(list.map((t) => t.width + "x" + t.height + ":" + root.BrushTip.hash(t.alpha))).size;
  // ---- 実測: Photoshopが同じ線を「テクスチャなし→あり」で描いた画素の対応から、掛かり方の表を作る ----
  // refs: [{alpha(あり), plain(なし), cov(PLTのテクスチャなし)}]。grain は refs と同じ座標
  function measureTexture(refs, W, H, grain, n) {
    const N = n || 17, use = refs.filter((r) => r.plain), pairs = [];
    for (const r of use) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x; if (r.plain[i]) pairs.push([r.plain[i] / 255, grain.alpha[(y % grain.height) * grain.width + (x % grain.width)], r.alpha[i] / 255]); }
    if (pairs.length < 500) return { used: false, reason: "テクスチャなしの試し描きが足りません", pairs: pairs.length };
    const sum = new Float64Array(N * N), wt = new Float64Array(N * N);
    for (const [c, g, o] of pairs) {
      const qc = c * (N - 1), qh = (g / 255) * (N - 1), i = Math.min(N - 2, Math.floor(qc)), j = Math.min(N - 2, Math.floor(qh));
      for (const [di, dj] of [[0, 0], [0, 1], [1, 0], [1, 1]]) { const w = (di ? qc - i : 1 - qc + i) * (dj ? qh - j : 1 - qh + j), k = (i + di) * N + j + dj; sum[k] += o * w; wt[k] += w; }
    }
    const table = new Array(N * N).fill(null);
    for (let k = 0; k < N * N; k++) if (wt[k] > 0.5) table[k] = sum[k] / wt[k];
    for (let j = 0; j < N; j++) table[j] = 0;
    // 空の枠: 模様の明るさ方向の近い値 → 濃さ方向の補間
    for (let i = 1; i < N; i++) { const have = []; for (let j = 0; j < N; j++) if (table[i * N + j] !== null) have.push(j); if (have.length) for (let j = 0; j < N; j++) if (table[i * N + j] === null) table[i * N + j] = table[i * N + have.reduce((a, b) => (Math.abs(b - j) < Math.abs(a - j) ? b : a))]; }
    for (let j = 0; j < N; j++) for (let i = 1; i < N; i++) if (table[i * N + j] === null) { let a = i - 1, b = i + 1; while (b < N && table[b * N + j] === null) b++; const lo = table[a * N + j], hi = b < N ? table[b * N + j] : Math.min(1, lo + (i - a) / (N - 1)); table[i * N + j] = lo + ((hi - lo) * (i - a)) / ((b < N ? b : i) - a || 1); }
    const t = { model: "measured", n: N, table: table.map((v) => Math.round(v * 1000) / 1000) };
    // 検算: 模様を使った表が、濃さだけの表より実測を説明できるか（できないなら模様の位置が合っていない）
    const byC = new Float64Array(N), byW = new Float64Array(N); for (const [c, , o] of pairs) { const i = Math.round(c * (N - 1)); byC[i] += o; byW[i]++; }
    let mae = 0, flat = 0; const c1 = new Float32Array(1);
    for (const [c, g, o] of pairs) { c1[0] = c; root.StampRaster.applyTexture(c1, 0, 0, 1, 1, { alpha: [g], width: 1, height: 1, wrap: true }, t, false); mae += Math.abs(c1[0] - o); const i = Math.round(c * (N - 1)); flat += Math.abs(byC[i] / byW[i] - o); }
    mae = (mae * 255) / pairs.length; flat = (flat * 255) / pairs.length;
    const r1 = (v) => Math.round(v * 10) / 10, used = mae <= flat * 0.9 || mae < 2;
    t.cmap = coverageMap(use, W, H);
    return { used, reason: used ? "" : "模様の位置がPhotoshopと合いません", pairs: pairs.length, error: r1(mae), errorWithoutGrain: r1(flat), texture: t };
  }
  // PLTの濃さ → Photoshopの濃さ（テクスチャなし同士の分布を合わせる）。線の面積が大きく違うときは使わない
  function coverageMap(refs, W, H) {
    const a = [], b = [];
    for (const r of refs) { let na = 0, nb = 0; for (let i = 0; i < W * H; i++) { if (r.cov[i] > 8) na++; if (r.plain[i] > 8) nb++; } if (!na || nb / na < 0.75 || nb / na > 1.33) return null;
      for (let i = 0; i < W * H; i++) if (r.cov[i] > 0 || r.plain[i] > 0) { a.push(r.cov[i]); b.push(r.plain[i]); } }
    if (!a.length) return null;
    a.sort((x, y) => x - y); b.sort((x, y) => x - y);
    const map = [0]; let diff = 0;
    for (let k = 1; k < 33; k++) { const v = (k / 32) * 255; let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] <= v) lo = m + 1; else hi = m; } const out = lo ? b[Math.min(b.length - 1, lo - 1)] / 255 : 0; map.push(Math.round(Math.max(map[k - 1], out) * 1000) / 1000); }
    for (let i = 0; i < a.length; i++) diff += Math.abs(a[i] - b[i]);
    return diff / a.length > 8 ? map : null;
  }
  function interiorRatio(ps, plt, W, H, x0, x1) {
    let top = 0; for (let y = 0; y < H; y++) for (let x = x0; x < x1; x++) if (plt[y * W + x] > top) top = plt[y * W + x];
    let a = 0, b = 0; for (let y = 0; y < H; y++) for (let x = x0; x < x1; x++) { const i = y * W + x; if (top && plt[i] >= top * 0.9) { a += ps[i]; b += plt[i]; } }
    return b ? Math.min(1.4, a / b) : 1;
  }
  // 筆圧pのときにPhotoshopが使う流量・不透明度と、描画側で倍率を引く値(key)。描画側(StampRaster)の実効の濃さと同じ式
  function pressureValues(profile, p) {
    const by = (min) => (min === null || min === undefined ? 1 : min + (1 - min) * p), o = profile.opacityPressureMin;
    return { flow: profile.flow * by(profile.flowPressureMin), opacity: profile.opacity * by(o), key: by(o === null || o === undefined ? profile.flowPressureMin : o) * profile.opacity };
  }
  // テクスチャの状態: none / baked(筆先に焼き込み) / separate(模様を別に取得) / approximate(筆先の中央部で代用) / unavailable
  const TEXTURE = { none: "なし", baked: "筆先画像に焼き込み（重ねて掛けない）", separate: "模様を別に取得して掛ける（近似）", approximate: "筆先の中央部を模様の代わりにする（近似）", unavailable: "取得できていない（掛けない）" };
  function textureStateOf(r) {
    if (r.textureState) return r.textureState;
    const t = r.sourceTexture; if (!t) return "none";
    if ((r.warnings || []).some((w) => w.includes("焼き込まれ"))) return "baked";
    if (!t.file || !(r.render && r.render.texture)) return "unavailable";
    return t.method === "tip-center" ? "approximate" : "separate";
  }
  // 互換性の3段階: 対応 / 近似 / 未対応。保存データの features から作るので、以前の形式にも使える
  const SUPPORTED = ["筆先の形状・濃淡", "間隔", "サイズ", "描画色", "AA（4段階）", "実筆圧と筆圧カーブ", "入り抜き", "スムージング", "保存と再読み込み"];
  const APPROXIMATE = /テクスチャ|デュアル|ジッター|円形度|散布/;
  function compatOf(r) {
    const ok = SUPPORTED.slice(), approx = [], ng = [], state = textureStateOf(r), add = (l, v) => { if (!l.includes(v)) l.push(v); };
    for (const f of r.features || []) {
      if (/^テクスチャ/.test(f.name) && state === "baked") { add(approx, "テクスチャ（筆先に焼き込み）"); continue; }
      const bank = f.name === "デュアルブラシ" && f.status === "unsupported" && r.render && r.render.useBank && r.sampleBank;
      if (bank) add(approx, "デュアルブラシ（複合筆先のサンプル）");
      else if (f.status === "unsupported" || f.status === "captured") add(ng, f.name);
      else if (f.status === "approximate" || APPROXIMATE.test(f.name)) add(approx, f.name);
      else if (!["筆先の形状", "間隔"].includes(f.name)) add(ok, f.name);
    }
    if (!r.features) { for (const n of r.notReproduced || []) add(ng, n); add(approx, "以前の形式（取り込み直しで更新）"); }
    return { level: approx.length || ng.length ? "近似" : "対応", supported: ok, approximate: approx, unsupported: ng };
  }
  const LEVELS = [0.05, 0.1, 0.2, 0.3, 0.5, 0.75, 1];   // 濃さを実測する固定筆圧
  function create(o) {
    const ps = o.ps, app = ps.app;
    const temps = () => list(app.documents).filter((d) => String(d.name || d.title || "").indexOf(TEMP) === 0);
    async function toolOptions() {
      const r = await ps.action.batchPlay([{ _obj: "get", _target: [{ _property: "currentToolOptions" }, { _ref: "application", _enum: "ordinal", _value: "targetEnum" }] }], {});
      return r && r[0] ? r[0].currentToolOptions : null;
    }
    async function snapshot() {
      const d = list(app.documents).length ? app.activeDocument : null, c = app.foregroundColor.rgb;
      const s = { docId: d ? d.id : null, fg: [c.red, c.green, c.blue].map(Math.round).join(), tool: app.currentTool ? String(app.currentTool.id) : null, options: await toolOptions(), docCount: list(app.documents).length };
      if (d) Object.assign(s, { historyCount: d.historyStates.length, historyId: d.activeHistoryState.id, layers: list(d.layers).map((l) => l.id).join(), selected: list(d.activeLayers).map((l) => l.id).join() });
      return s;
    }
    function compare(a, b) {
      const checks = { "元のドキュメント": a.docId === b.docId, "ドキュメント数": a.docCount === b.docCount, "前景色": a.fg === b.fg, "ツール": a.tool === b.tool, "ブラシ設定": !root.PSBrush.diff(a.options, b.options).length };
      if (a.docId !== null) Object.assign(checks, { "履歴": a.historyCount === b.historyCount && a.historyId === b.historyId, "レイヤー構成": a.layers === b.layers, "レイヤー選択": a.selected === b.selected });
      return { checks, ok: Object.values(checks).every(Boolean), failed: Object.keys(checks).filter((k) => !checks[k]) };
    }
    // modal内: 1回押して、描かれた画素のアルファと位置を返す
    async function once(doc, o2, size, dx, dy) {
      const layer = await doc.createPixelLayer({ name: "PLT stamp" });
      const mid = Math.round(size * 1.5), px = mid + (dx || 0), py = mid + (dy || 0), path = await o2.makeLine(doc, px, px + 0.5, py);
      try {
        await o2.brush.stroke(doc, layer, path, false);
        const b = layer.bounds; if (!b || !(b.right > b.left && b.bottom > b.top)) throw err("STAMP_EMPTY", "ブラシで何も描かれませんでした。");
        const got = await ps.imaging.getPixels({ documentID: doc.id, layerID: layer.id, sourceBounds: { left: b.left, top: b.top, right: b.right, bottom: b.bottom }, componentSize: 8 }), img = got.imageData;
        try {
          const alpha = root.BrushTip.alphaFrom(await img.getData(), img.width, img.height, img.components);
          if (!alpha) throw err("NO_ALPHA", "描いた結果から透明度を取得できませんでした（チャンネル数 " + img.components + "）。");
          const r = got.sourceBounds || b, t = root.BrushTip.cropTip(alpha, img.width, img.height);
          if (!t) throw err("STAMP_EMPTY", "取得した画像が透明だけでした。");
          // 筆先の中心が、押した点（線の始点）からどれだけずれているか
          return { alpha: t.alpha, width: t.width, height: t.height, left: r.left + t.left, top: r.top + t.top, px, py, offsetX: Math.round((r.left + t.left + t.width / 2 - px) * 100) / 100, offsetY: Math.round((r.top + t.top + t.height / 2 - py) * 100) / 100 };
        } finally { if (img.dispose) img.dispose(); }
      } finally { await path.remove(); await layer.delete(); }
    }
    const rgbaOf = async (doc, layer, bounds) => {
      const got = await ps.imaging.getPixels({ documentID: doc.id, layerID: layer.id, sourceBounds: bounds, componentSize: 8 }), img = got.imageData;
      try { return { data: await img.getData(), width: img.width, height: img.height, components: img.components, sb: got.sourceBounds || bounds }; } finally { if (img.dispose) img.dispose(); }
    };
    // modal内: 長さ方向の試し描き。返り値は W×H のアルファ
    async function refStroke(doc, o2, W, H, x0, x1, y) {
      const layer = await doc.createPixelLayer({ name: "PLT ref" }), path = await o2.makeLine(doc, x0, x1, y);
      try {
        await o2.brush.stroke(doc, layer, path, false);
        const g = await rgbaOf(doc, layer, { left: 0, top: y - H / 2, right: W, bottom: y + H / 2 }), out = new Uint8Array(W * H), a = root.BrushTip.alphaFrom(g.data, g.width, g.height, g.components);
        if (!a) throw err("NO_ALPHA", "試し描きの透明度を取得できませんでした。");
        const ox = g.sb.left || 0, oy = (g.sb.top || 0) - (y - H / 2);
        for (let j = 0; j < g.height; j++) for (let i = 0; i < g.width; i++) { const u = ox + i, v = oy + j; if (u >= 0 && v >= 0 && u < W && v < H) out[v * W + u] = a[j * g.width + i]; }
        return out;
      } finally { await path.remove(); await layer.delete(); }
    }
    // modal内: 取り込み元のテクスチャ模様で塗りつぶして読み取る。指定は currentToolOptions が返した記述子をそのまま使う
    async function patternTile(options, scale) {
      const N = 1024; let temp = null;
      try {
        temp = await app.createDocument({ name: TEMP + "tex" + Date.now().toString(36), width: N, height: N, resolution: 72, mode: "RGBColorMode", fill: "white" });
        const layer = await temp.createPixelLayer({ name: "PLT texture" });
        const r = await ps.action.batchPlay([{ _obj: "fill", using: { _enum: "fillContents", _value: "pattern" }, pattern: JSON.parse(JSON.stringify(options.texture)), opacity: { _unit: "percentUnit", _value: 100 }, mode: { _enum: "blendMode", _value: "normal" } }], {});
        if (r && r[0] && r[0]._obj === "error") throw err("PATTERN_FILL_FAILED", String(r[0].message || r[0].result));
        const g = await rgbaOf(temp, layer, { left: 0, top: 0, right: N, bottom: N });
        if (g.width !== N || g.height !== N) throw err("PATTERN_FILL_EMPTY", "模様が全面に塗られませんでした（" + g.width + "×" + g.height + "）");
        const lum = new Uint8Array(N * N), c = g.components;
        for (let i = 0; i < N * N; i++) lum[i] = c >= 3 ? Math.round(g.data[i * c] * 0.3 + g.data[i * c + 1] * 0.59 + g.data[i * c + 2] * 0.11) : g.data[i * c];
        const t = tileFrom(lum, N, scale); if (!t) throw err("PATTERN_FILL_EMPTY", "塗りつぶした面に模様がありません。");
        return t;
      } finally { if (temp) await temp.closeWithoutSaving(); }
    }
    // o2: {brush(PSBrush), makeLine(doc,x0,x1,y), captureSize}
    async function capture(o2) {
      const size = o2.captureSize || 256, step = (t) => { if (o2.progress) o2.progress(t); };
      if (o2.brush.toolId() !== "paintbrushTool") throw err("BRUSH_TOOL_REQUIRED", "Photoshopでブラシツール（B）を選んでください。");
      if (o2.brush.active && o2.brush.active()) throw err("INPUT_ON", "入力をOFFにしてから取り込んでください。");
      const leftovers = temps().length;
      const before = await snapshot(), options = before.options;
      if (!options || !options.brush) throw err("OPTIONS_UNREADABLE", "現在のブラシ設定を取得できませんでした。");
      const profile = profileFrom(options), W = size * 3, H = 128, X0 = 84, X1 = W - 84, Y = Math.round(size * 1.5), REF = 60;
      // 筆先は「形だけ」を取る: テクスチャ・変化・流量の影響を外して押す
      // 「筆圧でサイズ／不透明度を常に調整」がONだと、シェイプの変化をOFFにできない。先に切る
      let CLEAN = { usePressureOverridesSize: false, usePressureOverridesOpacity: false, useTexture: false, useTipDynamics: false, useScatter: false, usePaintDynamics: false, flow: 100, opacity: 100 };
      const dualSpec = dualFrom(options), behavior = behaviorFrom(options);
      // 2次の筆先を一時的に主のブラシにする／デュアルブラシだけを切る。読み戻して確認できた時だけ使う
      const dualOff = (v) => { if (v.dualBrush) v.dualBrush.useDualBrush = false; };
      const isOff = (v) => !v.dualBrush || v.dualBrush.useDualBrush !== true;
      let second = null, secondError = "", bank = [], dualRef = null, levels = [];
      let shots = null, sizeRecord = null, failure = null, closed = false, after = null, grain = null, refs = [], textured = null, clean = false, textureError = "", refError = "", optionLog = [];
      await ps.core.executeAsModal(async () => {
        const original = before.docId === null ? null : app.activeDocument; let temp = null;
        const note = (r) => optionLog.push(r);
        try {
          step("1/5 テクスチャ模様を取得");
          if (profile.texture && options.texture) try { grain = await patternTile(options, profile.texture.scale); } catch (e) { textureError = String(e && e.message || e); }
          temp = await app.createDocument({ name: TEMP + Date.now().toString(36), width: size * 3, height: size * 3, resolution: 72, mode: "RGBColorMode", fill: "transparent" });
          if (!temp) throw err("TEMP_DOC_FAILED", "一時ドキュメントを作れませんでした。");
          await o2.brush.withColor("#000000", async () => {
            // それでも戻される項目があれば、その項目だけ外して残り（テクスチャなど）は切る
            for (let n = 0; n < 2; n++) {
              let rec = null; await o2.brush.withOptions(CLEAN, () => {}, (r) => { rec = r; note(r); });
              if (!rec || rec.applied || !rec.changed || !rec.changed.length) break;
              CLEAN = Object.fromEntries(Object.entries(CLEAN).filter(([k]) => !rec.changed.includes(k)));
            }
            step("2/5 筆先を取得");
            const clear = () => o2.brush.withOptions(CLEAN, (ok) => { clean = ok; return o2.brush.withSize(size, async () => [await once(temp, o2, size), await once(temp, o2, size)], (r) => { sizeRecord = r; }); }, note);
            shots = dualSpec ? await o2.brush.withRewrite(dualOff, isOff, (ok) => { if (!ok) secondError = "デュアルブラシを一時的に切れませんでした"; return clear(); }, note) : await clear();
            if (dualSpec && !secondError) try {
              const want = dualSpec.brush.sampledData;
              second = await o2.brush.withRewrite((v) => { v.brush = JSON.parse(JSON.stringify(dualSpec.brush)); if (v.brush.diameter && typeof v.brush.diameter === "object") v.brush.diameter._value = size; else v.brush.diameter = size; dualOff(v); },
                (v) => isOff(v) && !!v.brush && v.brush.sampledData === want,
                async (ok) => { if (!ok) { secondError = "2次のブラシをPhotoshopに設定できませんでした"; return null; } return o2.brush.withOptions(CLEAN, (c) => (c ? once(temp, o2, size) : null), note); }, note);
              if (second && root.BrushTip.hash(second.alpha) === root.BrushTip.hash(shots[0].alpha) && want !== options.brush.sampledData) { second = null; secondError = "取得した画像が主の筆先と同じでした"; }
            } catch (e) { secondError = String(e && e.message || e); }
            step("3/5 ランダム変化のサンプルを取得");
            // ランダム変化のあるブラシ: 元の設定のまま複数回押して、個別に保存する（模様は描画時に掛けるので外す）
            if (dualSpec || behavior.jitter || behavior.scatter) try {
              await o2.brush.withOptions({ usePressureOverridesSize: false, usePressureOverridesOpacity: false, useTexture: false, flow: 100, opacity: 100 }, async (ok) => ok && o2.brush.withSize(size, async () => {
                for (let i = 0, want = 16; i < want; i++) {
                  const dx = (i % 4) * 7 - 10, dy = ((i >> 2) % 4) * 7 - 10, t = await once(temp, o2, size, dx, dy);
                  bank.push(Object.assign(t, { diameter: size, dx, dy }));
                  if (i === 15 && distinct(bank) > 8) want = 32;
                }
              }, () => {}), note);
            } catch (e) { bank = []; }
            step("4/5 Photoshopで試し描き");
            if (profile.texture) try { textured = await o2.brush.withSize(size, () => once(temp, o2, size), () => {}); } catch (e) { /* 予備の模様は省略 */ }
            try {   // 比較の基準: 流量100%・30%の試し描き。テクスチャありの場合は、テクスチャなしでも同じ線を描く
              await o2.brush.withSize(REF, async () => {
                for (const flow of [null, 30]) await o2.brush.withOptions(flow === null ? {} : { flow }, async (ok) => {
                  if (!ok) return;
                  const ref = { flow: flow === null ? profile.flow : flow / 100, alpha: await refStroke(temp, o2, W, H, X0, X1, Y) };
                  if (profile.texture) await o2.brush.withOptions(flow === null ? { useTexture: false } : { useTexture: false, flow }, async (off) => { if (off) ref.plain = await refStroke(temp, o2, W, H, X0, X1, Y); }, note);
                  refs.push(ref);
                }, note);
              }, () => {});
            } catch (e) { refError = String(e && e.message || e); }
            // デュアルブラシの照合: 元の直径のまま（直径を変えた時の2次の大きさを推定しないため）
            if (dualSpec && second) try {
              const d = num(options.brush.diameter), y = Y, ref = { diameter: d };
              await o2.brush.withOptions({ flow: 100, opacity: 100 }, async () => { ref.textured = await refStroke(temp, o2, W, H, X0, X1, y); }, note);
              await o2.brush.withOptions(profile.texture ? { useTexture: false, flow: 100, opacity: 100 } : { flow: 100, opacity: 100 }, async (off) => { if (off) ref.plain = await refStroke(temp, o2, W, H, X0, X1, y); }, note);
              if (ref.plain) dualRef = ref;
            } catch (e) { refError = String(e && e.message || e); }
            // 筆圧ごとの濃さの実測: 元の直径で、ブラシが筆圧で変える項目（流量・不透明度）だけをその筆圧の値にした線を描く
            if (profile.flowPressureMin !== null || profile.opacityPressureMin !== null) try {
              step("5/5 筆圧ごとの濃さを測定");
              await o2.brush.withSize(num(options.brush.diameter), async () => {
                for (const p of LEVELS) { const at = pressureValues(profile, p); await o2.brush.withOptions({ flow: Math.round(at.flow * 100), opacity: Math.round(at.opacity * 100) }, async (ok) => { if (ok) levels.push(Object.assign({ p, alpha: await refStroke(temp, o2, W, H, X0, X1, Y) }, at)); }, note); }
              }, () => {});
            } catch (e) { levels = []; }
          });
        } catch (e) { failure = e; }
        finally {
          try { if (temp) await temp.closeWithoutSaving(); closed = true; } catch (e) { failure = failure || err("TEMP_DOC_LEFT", "一時ドキュメント（" + TEMP + "…）を閉じられませんでした。保存せずに閉じてください。"); }
          if (original) { try { app.activeDocument = original; } catch (e) { /* 下の比較で検出する */ } }
        }
      }, { commandName: "PLT ブラシ取り込み" });
      try { after = await snapshot(); } catch (e) { after = null; }
      const state = after ? compare(before, after) : { ok: false, failed: ["取り込み後の状態を確認できませんでした"], checks: {} };
      if (sizeRecord && !sizeRecord.restored) { state.ok = false; state.failed.push("ブラシサイズの復元"); }
      if (failure) throw Object.assign(failure, { detail: { state, tempClosed: closed } });
      const [a, b] = shots, st = root.BrushTip.stats(a.alpha), warnings = [];
      const same = a.width === b.width && a.height === b.height && a.alpha.every((v, i) => Math.abs(v - b.alpha[i]) <= 2);
      if (!same) warnings.push("2回押した結果が一致しません（ランダムな変化があります）。1回分だけを保存しました。");
      const baked = !!profile.texture && (!clean || !("useTexture" in CLEAN));
      if (!clean) warnings.push("テクスチャなどを一時的に外せませんでした。筆先画像にそれらが焼き込まれています。");
      if (Math.max(a.width, a.height) > size * 1.15 + 2) warnings.push("画像が指定直径より大きいため、複数の筆先が重なっている可能性があります。");
      // テクスチャ: 模様が読めなければ、テクスチャありで押した画像の中央部を代わりに使う
      if (profile.texture && !grain && textured && clean && "useTexture" in CLEAN) { grain = centerGrain(textured); if (grain) warnings.push("テクスチャ模様を直接読めないため、筆先の中央部で代用しています: " + textureError); }
      if (baked && clean) warnings.push("テクスチャを一時的に外せませんでした。筆先画像にそれらが焼き込まれています。");
      if (profile.texture && !grain && !baked) warnings.push("テクスチャは再現できません: " + (textureError || "模様を取得できません"));
      const s = settingsFrom(options), render = Object.assign({}, profile, { base: "max", texture: null });
      if (render.spacing === null) render.spacing = 25;
      // テクスチャを切って押せなかった場合、筆先に焼き込まれているので重ねて掛けない
      if (grain && !baked) render.texture = Object.assign({}, profile.texture, { model: "height", strength: (profile.texture.depth === null ? 50 : profile.texture.depth) / 50 });
      // 取り込み元の変化をそのまま持つ（旧形式の描画には影響しない）
      for (const k of ["jitter", "scatter", "roundnessPressureMin", "depthPressureMin", "angle"]) if (behavior[k] !== undefined) render[k] = behavior[k];
      let dualFit = null;
      if (dualSpec && second && dualRef) try {
        dualFit = calibrateDual(a, second, size, grain, render, dualSpec, dualRef, { W, H, X0, X1 });
        render.dual = Object.assign({ ratio: dualSpec.ratio, scatter: dualSpec.scatter }, dualFit.dual);
        if (dualFit.texture) render.texture = dualFit.texture;
      } catch (e) { second = null; secondError = "照合できませんでした: " + (e && e.message || e); }
      else if (dualSpec && !secondError) secondError = "照合用の試し描きができませんでした";
      if (dualSpec && !render.dual) { second = null; if (bank.length) render.useBank = true; warnings.push("デュアルブラシの2次の筆先を使えません: " + secondError); }
      let fit = null;
      if (!render.dual && refs.length) try { fit = calibrate(a, size, grain, render, refs, { W, H, X0, X1, REF }); } catch (e) { refError = String(e && e.message || e); }
      if (fit) { render.base = fit.base; if (render.texture) render.texture = fit.measured && fit.measured.used ? Object.assign({}, profile.texture, fit.measured.texture) : fit.texture; }
      else if (!render.dual) warnings.push("Photoshopの試し描きとの照合ができませんでした" + (refError ? ": " + refError : ""));
      if (baked) render.texture = null;
      if (levels.length === LEVELS.length) try { render.response = measureResponse(a, second, size, grain, render, num(options.brush.diameter), levels, { W, H, X0, X1 }); } catch (e) { refError = String(e && e.message || e); }
      if (s.mode && s.mode !== "normal") warnings.push("描画モードが通常ではありません（通常として描きます）。");
      if (leftovers) warnings.push("以前の一時ドキュメント（" + TEMP + "…）が開いたままです。保存せずに閉じてください。");
      if (!state.ok) warnings.push("Photoshopの状態が元と一致しません: " + state.failed.join("、"));
      const samples = { count: bank.length, distinct: bank.length ? distinct(bank) : 0 };
      const status = features(options, { grain: !!grain, second: !!render.dual, bank: !!render.useBank && samples.distinct > 1 ? samples.distinct : 0, known: dualSpec && dualSpec.known, mode: dualSpec && dualSpec.mode });
      const supported = status.filter((s) => s.status === "implemented" || s.status === "approximate").map((s) => s.name + (s.status === "approximate" ? "（近似）" : ""));
      const unsupported = status.filter((s) => s.status === "unsupported" || s.status === "captured").map((s) => s.name);
      const textureState = !profile.texture ? "none" : baked ? "baked" : !render.texture ? "unavailable" : grain.method === "tip-center" ? "approximate" : "separate";
      return { textureState, second, bank, samples, features: status, dualFit, secondError, shot: a, grain, clean, stats: st, settings: s, profile: JSON.parse(JSON.stringify(options)), dynamics: dynamicsFrom(options), render, fit: fit && Object.assign({ error: null }, fit), textureInfo: profile.texture, textureError, refError, optionLog, supported, unsupported, warnings, state, deterministic: same, captureSize: size };
    }
    // 筆先の中央部（形の内側）を模様の代わりにする。空白が多い筆先では使わない
    function centerGrain(shot) {
      for (const f of [0.6, 0.45, 0.3]) {
        const w = Math.floor(shot.width * f), h = Math.floor(shot.height * f); if (w < 16 || h < 16) break;
        const x0 = Math.floor((shot.width - w) / 2), y0 = Math.floor((shot.height - h) / 2), a = new Uint8Array(w * h); let empty = 0;
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = shot.alpha[(y0 + y) * shot.width + x0 + x]; a[y * w + x] = v; if (v < 8) empty++; }
        if (empty < w * h * 0.2) return { alpha: a, width: w, height: h, wrap: false, method: "tip-center" };
      }
      return null;
    }
    // 主と2次の筆先を別々に描いて、合成とテクスチャの掛け方を選ぶ
    function calibrateDual(shot, second, size, grain, render, spec, ref, g) {
      const id = "pltb-fit", line = []; for (let i = 0; i <= 200; i++) line.push({ x: g.X0 + ((g.X1 - g.X0) * i) / 200, y: g.H / 2, s: ((g.X1 - g.X0) * i) / 200 });
      const oy = Math.round(size * 1.5) - g.H / 2, shifted = grain && grain.wrap ? shiftGrain(grain, 0, oy) : grain;
      const cover = (tip, rn, width) => {
        root.StampRaster.register(id, tip, { captureSize: size, render: rn });
        const out = root.StampRaster.render({ line, length: g.X1 - g.X0, widthAt: () => width, cfg: { tipId: id }, aa: "aa2", color: [0, 0, 0], docW: g.W, docH: g.H, seed: 1 }), cov = new Float32Array(g.W * g.H);
        if (!out.ok) throw new Error(out.message);
        for (const t of out.tiles) for (let y = 0; y < t.height; y++) for (let x = 0; x < t.width; x++) cov[(t.top + y) * g.W + t.left + x] = t.rgba[(y * t.width + x) * 4 + 3] / 255;
        return cov;
      };
      try {
        const mains = [1, 0.5, 0.25].map((flow) => ({ flow, p: cover(shot, Object.assign({}, render, { flow, opacity: 1, texture: null, flowPressureMin: null, opacityPressureMin: null }), ref.diameter) }));
        const layers = [];
        for (const spacing of spec.spacings) { const d = cover(second, { spacing, scatter: spec.scatter }, ref.diameter * spec.ratio); for (const m of mains) layers.push({ spacing, flow: m.flow, p: m.p, d }); }
        return fitDual(layers, ref.plain, ref.textured, g.W, g.H, shifted, render.texture, spec.known ? spec.mode : "multiply", render.opacity);
      } finally { root.StampRaster.unregister(id); }
    }
    // 筆圧ごとに、線の内側(PLTが最大の9割以上の画素)の濃さを Photoshop と比べた倍率。総量で比べると縁の形の差が濃さに混ざる
    function measureResponse(shot, second, size, grain, render, diameter, levels, g) {
      const id = "pltb-fit", line = []; for (let i = 0; i <= 200; i++) line.push({ x: g.X0 + ((g.X1 - g.X0) * i) / 200, y: g.H / 2, s: ((g.X1 - g.X0) * i) / 200 });
      const oy = Math.round(size * 1.5) - g.H / 2, shifted = grain && grain.wrap ? shiftGrain(grain, 0, oy) : grain;
      try {
        return levels.map((l) => {
          root.StampRaster.register(id, shot, { captureSize: size, grain: shifted, tip2: second, render: Object.assign({}, render, { flow: l.flow, opacity: l.opacity, flowPressureMin: null, opacityPressureMin: null, response: null, useBank: false }) });
          const out = root.StampRaster.render({ line, length: g.X1 - g.X0, widthAt: () => diameter, cfg: { tipId: id }, aa: "aa2", color: [0, 0, 0], docW: g.W, docH: g.H, seed: 1 });
          const cov = new Uint8Array(g.W * g.H);
          if (out.ok) for (const t of out.tiles) for (let y = 0; y < t.height; y++) for (let x = 0; x < t.width; x++) cov[(t.top + y) * g.W + t.left + x] = t.rgba[(y * t.width + x) * 4 + 3];
          return [Math.round(l.key * 1000) / 1000, Math.round(interiorRatio(l.alpha, cov, g.W, g.H, g.X0 + 20, g.X1 - 20) * 1000) / 1000];
        });
      } finally { root.StampRaster.unregister(id); }
    }
    // 同じ線をPLTで描いて比べ、間隔の基準(長辺/短辺)とテクスチャの掛け方を選ぶ。取り込み元の間隔の%は変えない
    function calibrate(shot, size, grain, render, refs, g) {
      const id = "pltb-fit", line = []; for (let i = 0; i <= 200; i++) line.push({ x: g.X0 + ((g.X1 - g.X0) * i) / 200, y: g.H / 2, s: ((g.X1 - g.X0) * i) / 200 });
      const ratio = Math.max(shot.width, shot.height) / Math.min(shot.width, shot.height), bases = ratio >= 1.2 ? ["max", "min"] : ["max"];
      let best = null;
      // 試し描きの縦位置は原点から g.Y だけ下。模様は原点固定なので、合わせる時は同じ座標で掛ける
      const oy = Math.round(size * 1.5) - g.H / 2;
      const shifted = grain && grain.wrap ? shiftGrain(grain, 0, oy) : grain;
      try {
        for (const base of bases) {
          const made = refs.map((r) => {
            root.StampRaster.register(id, shot, { captureSize: size, render: Object.assign({}, render, { base, flow: r.flow, texture: null }) });
            const out = root.StampRaster.render({ line, length: g.X1 - g.X0, widthAt: () => g.REF, cfg: { tipId: id }, aa: "aa2", color: [0, 0, 0], docW: g.W, docH: g.H }), cov = new Uint8Array(g.W * g.H);
            if (!out.ok) throw new Error(out.message);
            for (const t of out.tiles) for (let y = 0; y < t.height; y++) for (let x = 0; x < t.width; x++) cov[(t.top + y) * g.W + t.left + x] = t.rgba[(y * t.width + x) * 4 + 3];
            if (r.skip) cov.fill(0, r.skip[0] * g.W, r.skip[1] * g.W);
            return { alpha: r.alpha, cov, plain: r.plain };
          });
          const f = render.texture ? fitTexture(made, g.W, g.H, shifted, render.texture, render.opacity) : Object.assign(fitTexture(made, g.W, g.H, { alpha: new Uint8Array([255]), width: 1, height: 1, wrap: true }, { invert: false }, render.opacity), { texture: null });
          const cand = Object.assign({ base }, f, render.texture ? {} : { distance: f.withoutTexture.distance, meanDiff: f.withoutTexture.meanDiff });
          if (!best || cand.distance < best.distance) { best = cand; best.made = made; }
        }
      } finally { root.StampRaster.unregister(id); }
      if (best) { if (render.texture && shifted) best.measured = measureTexture(best.made, g.W, g.H, shifted); delete best.made; }
      return best;
    }
    function shiftGrain(g, dx, dy) {
      const a = new Uint8Array(g.width * g.height);
      for (let y = 0; y < g.height; y++) for (let x = 0; x < g.width; x++) a[y * g.width + x] = g.alpha[((y + dy) % g.height) * g.width + ((x + dx) % g.width)];
      return Object.assign({}, g, { alpha: a });
    }
    return { capture, snapshot, compare };
  }
  function record(result, name) {
    const s = result.settings, a = result.shot, h = root.BrushTip.hash(a.alpha), at = new Date().toISOString(), g = result.grain;
    const rec = { id: "pltb-" + at.replace(/\D/g, "").slice(0, 14) + "-" + h + "-" + Math.floor(Math.random() * 0x10000).toString(16), name: name || s.name || (s.tipType === "computedBrush" ? "円ブラシ 硬さ" + (s.hardness === undefined ? "?" : s.hardness) + "%" : "無名の筆先"),
      source: { app: "Photoshop", method: result.clean ? "temp-document-clean-stamp" : "temp-document-single-stamp", tipType: s.tipType, sampledDataId: s.sampledDataId || null }, capturedAt: at, contentHash: h,
      tip: { file: "tip.a8", png: "tip.png", width: a.width, height: a.height, offsetX: a.offsetX, offsetY: a.offsetY, color: "alpha-only" },
      captureSize: result.captureSize, originalSize: s.diameter === undefined ? null : s.diameter, spacing: s.spacing === undefined ? null : s.spacing, angle: s.angle === undefined ? null : s.angle, settings: s,
      profileVersion: 3, features: result.features, samples: result.samples, dualFit: result.dualFit || null,
      secondaryTip: result.second ? { file: "tip2.a8", width: result.second.width, height: result.second.height, offsetX: result.second.offsetX, offsetY: result.second.offsetY } : null,
      sampleBank: result.bank && result.bank.length ? { file: "bank.a8", items: result.bank.map((t) => ({ width: t.width, height: t.height, offsetX: t.offsetX, offsetY: t.offsetY, x: t.px, y: t.py, diameter: t.diameter, hash: root.BrushTip.hash(t.alpha), angle: null, roundness: null })) } : null,
      sourceProfile: result.profile, sourceDynamics: result.dynamics, render: result.render, fit: result.fit,
      sourceTexture: result.textureInfo ? Object.assign({}, result.textureInfo, { file: g ? "grain.a8" : null, width: g ? g.width : 0, height: g ? g.height : 0, wrap: g ? !!g.wrap : false, method: g ? g.method : null, period: g && g.period || null, error: result.textureError || null }) : null,
      pltOverrides: {}, supported: result.supported, notReproduced: result.unsupported, deterministic: result.deterministic, warnings: result.warnings, stats: result.stats, textureState: result.textureState };
    rec.compat = compatOf(rec);
    return rec;
  }
  const api = { create, record, compatOf, textureStateOf, pressureValues, TEXTURE, interiorRatio, settingsFrom, profileFrom, periodOf, tileFrom, behaviorFrom, dualFrom, features, fitDual, STATUS, fitTexture, measureTexture, TEMP };
  if (typeof module !== "undefined" && module.exports) module.exports = api; root.BrushImport = api;
})(typeof window !== "undefined" ? window : globalThis);
