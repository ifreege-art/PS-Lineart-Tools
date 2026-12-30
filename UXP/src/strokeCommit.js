// 純粋ロジック（Photoshop非依存）：Native Helperの strokeEnd メッセージ → 検証 → Phase 1 strokeEngine → クロップ済みRGBA。
// 座標: strokeEnd のサンプルは Helper が校正変換済みの document px（coordinateSpace:"document-px"）。ここでは再変換しない。
(function (root) {
  const SAMPLE_FIELDS = ["x", "y", "pressure", "tMs", "tiltX", "tiltY"];
  // 確定ストロークの描画設定（UI未実装のため、コード上の明示的なテスト設定。ストロークごとにログへ記録する）
  const DEFAULTS = {
    aa: "aa1",                          // aa0 | aa1 | aa2 | aa3（なし/弱/中/強）
    pressureCurve: { min: 0, gamma: 1 },// 幅 = base × (min + (1-min)×p^gamma)。Helperのプレビュー(幅=base×p)と同じ線形
    taperIn: null,                      // 例 {length: 12, minRatio: 0, curve: 1}。null=なし
    taperOut: null,
    cap: "round",
    color: [0, 0, 0],                   // 黒
    minPointDist: 0.25,                 // これより近い連続サンプルは間引く(document px)
    margin: 2,                          // クロップ余白(px)
    maxSamples: 200000
  };

  const fail = (code, message, stage) => ({ ok: false, errorCode: code, message, stage: stage || "validate" });

  // ctx: {sessionId, docId, docW, docH, docMode, docBits, calibrationId, seenIds:Set}
  function validate(m, ctx) {
    if (!m || typeof m !== "object") return fail("BAD_MESSAGE", "メッセージが不正です。");
    if (m.sessionId !== ctx.sessionId) return fail("BAD_SESSION", "sessionIdが一致しません（古い/不正）。");
    if (!Number.isInteger(m.strokeId) || m.strokeId <= 0) return fail("BAD_STROKE_ID", "strokeIdが不正です。");
    if (!ctx.docId) return fail("NO_DOCUMENT", "アクティブなドキュメントがありません。");
    if (String(m.documentId) !== String(ctx.docId)) return fail("DOC_MISMATCH", "documentIdが現在のドキュメントと一致しません（切替/閉じられた可能性）。");
    if (m.documentWidth !== ctx.docW || m.documentHeight !== ctx.docH) return fail("DOC_SIZE_MISMATCH", "ドキュメント寸法が校正時と異なります（" + m.documentWidth + "x" + m.documentHeight + " vs " + ctx.docW + "x" + ctx.docH + "）。");
    if (!ctx.calibrationId) return fail("CAL_UNKNOWN", "校正IDが不明です（Helperから校正通知を受信していません）。");
    if (m.calibrationId !== ctx.calibrationId) return fail("CAL_STALE", "calibrationIdが現在の校正と一致しません。");
    if (m.coordinateSpace !== "document-px") return fail("BAD_COORD_SPACE", "coordinateSpaceが document-px ではありません: " + m.coordinateSpace);
    if (!Array.isArray(m.sampleFields) || m.sampleFields.join() !== SAMPLE_FIELDS.join()) return fail("BAD_SAMPLE_FIELDS", "sampleFieldsが想定と異なります。");
    if (!Array.isArray(m.samples) || m.samples.length < 2) return fail("TOO_FEW_SAMPLES", "サンプルが2点未満です。");
    if (m.samples.length > DEFAULTS.maxSamples) return fail("TOO_MANY_SAMPLES", "サンプルが多すぎます。");
    // 色モード/bit深度：初回は RGB 8bit のみ。既知の非対応値は拒否、表記が未知の場合は警告扱い(warn)で通す
    const warn = [];
    const mode = String(ctx.docMode || "").toLowerCase(), bits = String(ctx.docBits || "").toLowerCase();
    if (mode) { if (/rgb/.test(mode)) { /* ok */ } else if (/(cmyk|gray|grey|lab|bitmap|index|duotone|multichannel)/.test(mode)) return fail("UNSUPPORTED_MODE", "RGB以外のカラーモードは未対応です: " + ctx.docMode); else warn.push("colorMode表記が未知: " + ctx.docMode); }
    if (bits) { if (/(^8$|eight)/.test(bits)) { /* ok */ } else if (/(16|32|sixteen|thirty)/.test(bits) || /^1$|one/.test(bits)) return fail("UNSUPPORTED_BITS", "8bit以外は未対応です: " + ctx.docBits); else warn.push("bitsPerChannel表記が未知: " + ctx.docBits); }
    let prevT = -Infinity, minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < m.samples.length; i++) {
      const s = m.samples[i];
      if (!Array.isArray(s) || s.length < 4) return fail("BAD_SAMPLE", "sample[" + i + "]の形式が不正です。");
      for (let k = 0; k < 4; k++) if (!Number.isFinite(s[k])) return fail("NON_FINITE", "sample[" + i + "]に非有限値があります。");
      if (s[2] < -1e-6 || s[2] > 1 + 1e-6) return fail("BAD_PRESSURE", "sample[" + i + "]の筆圧が0..1の範囲外: " + s[2]);
      if (s[3] < prevT) return fail("TIMESTAMP_ORDER", "sample[" + i + "]のtimestampが逆行しています。");
      prevT = s[3]; minX = Math.min(minX, s[0]); maxX = Math.max(maxX, s[0]); minY = Math.min(minY, s[1]); maxY = Math.max(maxY, s[1]);
    }
    // ドキュメント外へ描くのは許容（描画はドキュメント範囲でクロップ）。完全に外側なら拒否。
    if (maxX < 0 || maxY < 0 || minX > ctx.docW || minY > ctx.docH) return fail("OUT_OF_DOC", "ストローク全体がドキュメントの外側です。");
    return { ok: true, warn, bounds: { minX, minY, maxX, maxY } };
  }

  // samples([x,y,p,t,tx,ty]) → engine用 {points, pressure keys}
  function toSpec(m, settings) {
    const st = Object.assign({}, DEFAULTS, settings || {});
    const pts = [], pr = [];
    for (const s of m.samples) {
      const last = pts[pts.length - 1];
      if (last && Math.hypot(s[0] - last[0], s[1] - last[1]) < st.minPointDist) continue;
      pts.push([s[0], s[1]]); pr.push(s[2]);
    }
    const lastRaw = m.samples[m.samples.length - 1];
    if (pts.length >= 2 && (pts[pts.length - 1][0] !== lastRaw[0] || pts[pts.length - 1][1] !== lastRaw[1])) { pts[pts.length - 1] = [lastRaw[0], lastRaw[1]]; pr[pr.length - 1] = lastRaw[2]; }
    if (pts.length < 2) return { error: fail("TOO_SHORT", "ストロークが短すぎます（間引き後2点未満。タップのみの点は未対応）。", "prepare") };
    const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const total = cum[cum.length - 1];
    if (!(total > 0.5)) return { error: fail("TOO_SHORT", "ストロークの長さが0.5px未満です。", "prepare") };
    const usePressure = m.pressureValid !== false && m.pressureEnabled !== false;
    const spec = { points: pts, width: m.baseWidthPx, pressureCurve: st.pressureCurve, taperIn: st.taperIn || undefined, taperOut: st.taperOut || undefined, cap: st.cap };
    if (usePressure) spec.pressure = pts.map((p, i) => [cum[i] / total, pr[i]]);
    if (!(m.baseWidthPx > 0 && m.baseWidthPx <= 500)) return { error: fail("BAD_WIDTH", "baseWidthPxが不正です: " + m.baseWidthPx, "prepare") };
    return { spec, settings: st, usePressure, pointCount: pts.length, length: total };
  }

  // ---- 取り込みブラシ（StampRaster）。標準ブラシと同じ toSpec（間引き・筆圧・入り抜き）を使い、描画だけを差し替える ----
  // 最大径%: 幅 = サイズ × (最小 + (最大-最小)×筆圧)。筆圧を使わないときは指定サイズのまま
  function stampSpec(spec) {
    const c = spec.pressureCurve || {}, max = c.max || 1; if (!spec.pressure || max === 1) return spec;
    return Object.assign({}, spec, { width: spec.width * max, pressureCurve: { min: Math.min(1, (c.min || 0) / max), gamma: c.gamma } });
  }
  // [[長さの割合, 筆圧]] → s の位置の筆圧
  function pressureFn(list, length) {
    if (!list || !list.length) return null; let i = 0;
    return (s) => { const u = length ? s / length : 0; while (i < list.length - 2 && list[i + 1][0] < u) i++; while (i > 0 && list[i][0] > u) i--; const a = list[i], b = list[i + 1] || a, t = Math.max(0, Math.min(1, (u - a[0]) / (b[0] - a[0] || 1))); return a[1] + (b[1] - a[1]) * t; };
  }
  function* stampGen(m, sp) {
    const t0 = Date.now(), st = sp.settings, curve = root.Curve.resample(root.Curve.smoothPolyline(sp.spec.points), 0.5);
    // サイズ: 筆圧と入り抜きは細い方を使う(掛け合わせない)。濃さ: 筆圧カーブを通した筆圧だけ(入り抜きは関係しない)
    const size = stampSpec(sp.spec), byPressure = root.WidthProfile.makeWidthFn(Object.assign({}, size, { taperIn: undefined, taperOut: undefined }), curve.length), byTaper = root.WidthProfile.makeWidthFn(Object.assign({}, size, { pressure: undefined }), curve.length);
    const raw = pressureFn(sp.spec.pressure, curve.length), gamma = (size.pressureCurve && size.pressureCurve.gamma) || 1;
    const r = yield* root.StampRaster.renderGen({ line: curve.samples, length: curve.length, widthAt: (d) => Math.min(byPressure(d), byTaper(d)), pressureAt: raw && ((d) => Math.pow(Math.max(0, Math.min(1, raw(d))), gamma)), cfg: st.stamp, aa: st.aa === undefined ? "aa1" : st.aa, color: st.color, docW: m.documentWidth, docH: m.documentHeight });
    if (!r.ok) return fail("BRUSH_STAMP", r.message, "prepare");
    let nz = 0, mx = 0, cb = null;
    for (const t of r.tiles) {
      for (let i = 3; i < t.rgba.length; i += 4) if (t.rgba[i]) { nz++; if (t.rgba[i] > mx) mx = t.rgba[i]; }
      const b = Compositing.contentBounds(t.rgba, t.width, t.height, t.left, t.top); if (b) cb = cb ? { left: Math.min(cb.left, b.left), top: Math.min(cb.top, b.top), right: Math.max(cb.right, b.right), bottom: Math.max(cb.bottom, b.bottom) } : b;
    }
    r.tiled = true; r.stats = { contentBounds: cb, samples: m.samples.length, points: sp.pointCount, length: sp.length, nonzero: nz, maxAlpha: mx, engine: r.engine, stamp: r.stamp, stamps: r.stamps, supersample: r.supersample, occupiedTiles: r.tiles.length, cropPx: r.width * r.height, renderMs: Date.now() - t0, settings: { aa: st.aa, stamp: st.stamp, color: st.color, pressureCurve: st.pressureCurve, taperIn: st.taperIn, taperOut: st.taperOut } };
    return r;
  }
  const drain = (g) => { for (;;) { const n = g.next(); if (n.done) return n.value; } };

  // 戻り値: {ok, rgba(Uint8Array, cropW*cropH*4), width, height, left, top, stats}
  function render(m, settings) {
    const t0 = Date.now();
    const sp = toSpec(m, settings); if (sp.error) return sp.error;
    const st = sp.settings, docW = m.documentWidth, docH = m.documentHeight;
    if (st.stamp) { const r = drain(stampGen(m, sp)); return r.ok ? assembleCrop(r) : r; }
    const built = StrokeEngine.buildStroke(sp.spec);           // doc座標で輪郭を作り、外接矩形を得る
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of built.polygon) { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
    const level = PolygonRaster.AA_LEVELS[st.aa === undefined ? "aa1" : st.aa];
    const mg = Math.max(st.margin, PolygonRaster.margin(level)), left = Math.max(0, Math.floor(minX) - mg), top = Math.max(0, Math.floor(minY) - mg);
    const right = Math.min(docW, Math.ceil(maxX) + mg), bottom = Math.min(docH, Math.ceil(maxY) + mg);
    if (right <= left || bottom <= top) return fail("EMPTY_RENDER", "描画範囲がドキュメントと交差しません。", "prepare");
    const w = right - left, h = bottom - top;
    const shifted = Object.assign({}, sp.spec, { points: sp.spec.points.map((p) => [p[0] - left, p[1] - top]) });   // 整数オフセットで平行移動
    const rgba = StrokeEngine.renderStrokes(w, h, [{ spec: shifted, aa: st.aa }], { color: st.color });
    let nz = 0, mx = 0; for (let i = 3; i < rgba.length; i += 4) if (rgba[i]) { nz++; mx = Math.max(mx, rgba[i]); }
    const cb = Compositing.contentBounds(rgba, w, h, left, top);
    if (nz === 0) return fail("EMPTY_RENDER", "生成されたピクセルがありません。", "prepare");
    return { ok: true, rgba, width: w, height: h, left, top, stats: { contentBounds: cb, samples: m.samples.length, points: sp.pointCount, length: sp.length, nonzero: nz, maxAlpha: mx, polygonBounds: { minX, minY, maxX, maxY }, settings: { aa: st.aa, baseWidthPx: m.baseWidthPx, pressure: sp.usePressure, taperIn: st.taperIn, taperOut: st.taperOut, pressureCurve: st.pressureCurve, color: st.color }, renderMs: Date.now() - t0 } };
  }

  // ---- 大きな外接矩形向け: タイル単位ラスタライズ（Phase 4B）----
  // 外接矩形が大きくても、ストロークが実際に触れるタイルだけをRGBA化する（細い対角線などで面積の大半が空）。
  // 出力は render() と**同一**（同じ輪郭 buildStroke(平行移動済み仕様) を整数タイルオフセットで切り出して fillCoverage → 同じAA/アルファ式）。
  // 注意: render() が使う renderStrokes のアルファ計算（Float32のunion）を同じ式で再現している: alpha=fround(1-(1-0)*(1-a)); a8=round(alpha*255)
  function estimateCropPx(m, settings) {
    const st = Object.assign({}, DEFAULTS, settings || {}); let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of m.samples || []) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
    if (!isFinite(x0)) return 0; const pad = (m.baseWidthPx || 0) / 2 + st.margin + 3;
    const w = Math.max(0, Math.min(m.documentWidth, x1 + pad) - Math.max(0, x0 - pad)), h = Math.max(0, Math.min(m.documentHeight, y1 + pad) - Math.max(0, y0 - pad));
    return w * h;
  }
  // ポリゴンが触れる(可能性のある)タイル。頂点間を1px刻みでたどり、各点の±1px四隅が属するタイルを印付け→行ごとに最小〜最大の間を埋める（過大側に倒す＝取りこぼさない）。
  function candidateTiles(poly, w, h, TS, reach) {
    const gx = Math.ceil(w / TS), gy = Math.ceil(h / TS), mark = new Uint8Array(gx * gy);
    const put = (x, y) => { for (const dx of [-reach, reach]) for (const dy of [-reach, reach]) { const tx = Math.floor((x + dx) / TS), ty = Math.floor((y + dy) / TS); if (tx >= 0 && ty >= 0 && tx < gx && ty < gy) mark[ty * gx + tx] = 1; } };
    for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]))); for (let k = 0; k <= n; k++) put(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n); }
    const list = []; for (let ty = 0; ty < gy; ty++) { let lo = -1, hi = -1; for (let tx = 0; tx < gx; tx++) if (mark[ty * gx + tx]) { if (lo < 0) lo = tx; hi = tx; } if (lo >= 0) for (let tx = lo; tx <= hi; tx++) list.push([tx, ty]); }
    return list;
  }
  function* renderTiledGen(m, settings, opt) {   // タイルごとに yield（非同期版でイベントループへ制御を返し、パネルが固まらないようにする）
    const t0 = Date.now(), sp = toSpec(m, settings); if (sp.error) return sp.error;
    const st = sp.settings, docW = m.documentWidth, docH = m.documentHeight;
    if (st.stamp) return yield* stampGen(m, sp);
    const level = PolygonRaster.AA_LEVELS[st.aa === undefined ? "aa1" : st.aa];
    const built = StrokeEngine.buildStroke(sp.spec);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of built.polygon) { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
    const mg = Math.max(st.margin, PolygonRaster.margin(level)), left = Math.max(0, Math.floor(minX) - mg), top = Math.max(0, Math.floor(minY) - mg);
    const right = Math.min(docW, Math.ceil(maxX) + mg), bottom = Math.min(docH, Math.ceil(maxY) + mg);
    if (right <= left || bottom <= top) return fail("EMPTY_RENDER", "描画範囲がドキュメントと交差しません。", "prepare");
    const w = right - left, h = bottom - top;
    const shifted = Object.assign({}, sp.spec, { points: sp.spec.points.map((p) => [p[0] - left, p[1] - top]) });
    const moved = StrokeEngine.buildStroke(shifted), poly = moved.polygon, o = opt || {}, thin = level > 1 ? StrokeEngine.thinPoints(moved, 0, 0) : null, reach = level > 1 ? 3 : 1;
    let TS = o.tileSize || 256, cand; const maxTiles = o.maxTiles || 48;
    for (;;) { cand = candidateTiles(poly, w, h, TS, reach); if (cand.length <= maxTiles || TS >= 1024 || o.tileSize) break; TS *= 2; }
    const tiles = []; let nz = 0, mx = 0, cb = null;
    for (const [tx, ty] of cand) {
      yield;
      const x0 = tx * TS, y0 = ty * TS, tw = Math.min(TS, w - x0), th = Math.min(TS, h - y0);
      const cov = PolygonRaster.coverage(tw, th, [poly.map((p) => [p[0] - x0, p[1] - y0])], level, 8, thin && thin.map((p) => [p[0] - x0, p[1] - y0, p[2]])), rgba = new Uint8Array(tw * th * 4); let any = false;
      for (let i = 0; i < cov.length; i++) {
        rgba[i * 4] = st.color[0]; rgba[i * 4 + 1] = st.color[1]; rgba[i * 4 + 2] = st.color[2];
        if (cov[i] === 0) continue; const a = cov[i], a8 = Math.round(Math.fround(1 - (1 - 0) * (1 - a)) * 255);
        rgba[i * 4 + 3] = a8; if (a8) { any = true; nz++; if (a8 > mx) mx = a8; }
      }
      if (!any) continue;
      const tb = Compositing.contentBounds(rgba, tw, th, left + x0, top + y0); if (tb) cb = cb ? { left: Math.min(cb.left, tb.left), top: Math.min(cb.top, tb.top), right: Math.max(cb.right, tb.right), bottom: Math.max(cb.bottom, tb.bottom) } : tb;
      tiles.push({ left: left + x0, top: top + y0, width: tw, height: th, rgba });
    }
    if (nz === 0) return fail("EMPTY_RENDER", "生成されたピクセルがありません。", "prepare");
    return { ok: true, tiled: true, color: st.color, tiles, left, top, width: w, height: h, stats: { contentBounds: cb, samples: m.samples.length, points: sp.pointCount, length: sp.length, nonzero: nz, maxAlpha: mx, tileSize: TS, candidateTiles: cand.length, occupiedTiles: tiles.length, gridTiles: Math.ceil(w / TS) * Math.ceil(h / TS), cropPx: w * h, renderMs: Date.now() - t0 } };
  }
  function renderTiled(m, settings, opt) { const g = renderTiledGen(m, settings, opt); for (;;) { const n = g.next(); if (n.done) return n.value; } }
  async function renderTiledAsync(m, settings, opt) { const g = renderTiledGen(m, settings, opt); for (;;) { const n = g.next(); if (n.done) return n.value; await new Promise((res) => setTimeout(res, 0)); } }
  // 全面のクロップへ組み立てる（タイル経路が使えない場合に従来経路へフォールバックするため）
  function assembleCrop(r) {
    const rgba = new Uint8Array(r.width * r.height * 4); const c = r.color || [0, 0, 0]; for (let i = 0; i < rgba.length; i += 4) { rgba[i] = c[0]; rgba[i + 1] = c[1]; rgba[i + 2] = c[2]; }
    for (const t of r.tiles) for (let y = 0; y < t.height; y++) rgba.set(t.rgba.subarray(y * t.width * 4, (y + 1) * t.width * 4), (((t.top - r.top) + y) * r.width + (t.left - r.left)) * 4);
    return { ok: true, rgba, width: r.width, height: r.height, left: r.left, top: r.top, stats: r.stats };
  }

  const api = { DEFAULTS, SAMPLE_FIELDS, validate, toSpec, render, renderTiled, renderTiledAsync, estimateCropPx, assembleCrop };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.StrokeCommit = api;
})(typeof window !== "undefined" ? window : globalThis);
