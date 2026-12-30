// ピクセル比較: 取り込み元のPhotoshopブラシとPLTを同じ経路・サイズ・色・筆圧で描き、画素を書き出す。
//  筆圧はPhotoshopへ直接渡せないため、その筆圧の時のサイズ・流量・不透明度を設定して描く（模擬）。
//  描くのは一時ドキュメントだけ。保存せず閉じ、元の状態と一致するか確認する。
(function (root) {
  const TEMP = "PLT_BRUSH_CAPTURE_probe", W = 720, H = 160, LEVELS = [0.05, 0.1, 0.2, 0.3, 0.5, 0.75, 1];
  const err = (code, message) => Object.assign(new Error(message), { code, stage: "brush-probe" });
  const a = (x, y, dx, dy, id) => ({ id, anchorX: x, anchorY: y, leftHandleX: x - dx, leftHandleY: y - dy, rightHandleX: x + dx, rightHandleY: y + dy, pointType: dx || dy ? "smooth" : "corner" });
  const SHAPES = {
    line: [a(60, 80, 0, 0, "a"), a(660, 80, 0, 0, "b")],
    gentle: [a(60, 100, 90, -50, "a"), a(360, 80, 110, 0, "b"), a(660, 60, 90, -50, "c")],
    sharp: [a(60, 120, 20, -90, "a"), a(200, 40, 45, 0, "b"), a(340, 120, 45, 0, "c"), a(480, 40, 45, 0, "d"), a(660, 120, 20, 90, "e")],
  };
  const name = (c) => c.shape + "_" + c.kind + (c.p === undefined ? "" : "_p" + String(Math.round(c.p * 100)).padStart(3, "0")) + "_s" + String(c.size).replace(".", "_") + (c.plain ? "_notexture" : "");
  function conditions(width, textured) {
    const size = Math.max(1, Math.min(60, width)), out = [];
    for (const p of LEVELS) out.push({ shape: "line", kind: "const", p, size });
    for (const p of [0.3, 1]) { out.push({ shape: "line", kind: "const", p, size: 60 }); if (textured) out.push({ shape: "line", kind: "const", p, size: 60, plain: true }); }
    for (const shape of ["gentle", "sharp"]) for (const p of [0.3, 1]) out.push({ shape, kind: "const", p, size });
    out.push({ shape: "gentle", kind: "varying", size }, { shape: "line", kind: "taper", size });
    return out.map((c) => Object.assign(c, { name: name(c) }));
  }
  // 筆圧 p のときの値。サイズの筆圧制御が元ブラシに無い場合はサイズを変えない
  const by = (min, p) => (min === null || min === undefined ? 1 : min + (1 - min) * p);
  const emulate = (R, size, p) => ({ diameter: Math.max(1, Math.round(size * by(R.sizePressureMin, p) * 100) / 100), flow: (R.flow === undefined ? 1 : R.flow) * by(R.flowPressureMin, p), opacity: (R.opacity === undefined ? 1 : R.opacity) * by(R.opacityPressureMin, p) });
  function polyline(anchors) {
    const out = []; let s = 0;
    for (let k = 0; k + 1 < anchors.length; k++) {
      const p = anchors[k], q = anchors[k + 1];
      for (let i = k ? 1 : 0; i <= 100; i++) {
        const t = i / 100, m = 1 - t, f = (p0, p1, p2, p3) => m * m * m * p0 + 3 * m * m * t * p1 + 3 * m * t * t * p2 + t * t * t * p3;
        const x = f(p.anchorX, p.rightHandleX, q.leftHandleX, q.anchorX), y = f(p.anchorY, p.rightHandleY, q.leftHandleY, q.anchorY), l = out[out.length - 1];
        if (l) s += Math.hypot(x - l.x, y - l.y);
        out.push({ x, y, s });
      }
    }
    return out;
  }
  // PLT側。同じ経路・サイズ・筆圧。戻り値は W×H のRGBA
  function renderPlt(tipId, R, c, aa) {
    const line = polyline(SHAPES[c.shape]), length = line[line.length - 1].s, ramp = (s) => 0.1 + 0.9 * Math.sin((Math.PI * s) / length);
    const pressureAt = c.kind === "varying" ? ramp : null;
    const widthAt = c.kind === "const" ? () => emulate(R, c.size, c.p).diameter : c.kind === "varying" ? (s) => c.size * by(R.sizePressureMin, ramp(s)) : (s) => c.size * Math.min(1, s / 150, (length - s) / 150);
    const o = root.StampRaster.render({ line, length, widthAt, pressureAt, cfg: { tipId }, aa, color: [0, 0, 0], docW: W, docH: H }), rgba = new Uint8Array(W * H * 4);
    if (o.ok) for (const t of o.tiles) for (let y = 0; y < t.height; y++) rgba.set(t.rgba.subarray(y * t.width * 4, (y + 1) * t.width * 4), ((t.top + y) * W + t.left) * 4);
    return { rgba, stamp: o.ok ? o.stamp : null, error: o.ok ? "" : o.message };
  }
  function stats(rgba) {
    let max = 0, sum = 0, nonzero = 0, partial = 0; const hist = new Array(16).fill(0), cols = [];
    for (let x = 0; x < W; x++) { let n = 0; for (let y = 0; y < H; y++) { const v = rgba[(y * W + x) * 4 + 3]; if (!v) continue; nonzero++; sum += v; if (v < 255) partial++; if (v > max) max = v; hist[v >> 4]++; if (v > 8) n++; } if (n) cols.push(n); }
    cols.sort((p, q) => p - q);
    return { max, mean: nonzero ? Math.round((sum / nonzero) * 10) / 10 : 0, total: Math.round(sum / 255), nonzero, partial, histogram16: hist, widthMedian: cols.length ? cols[cols.length >> 1] : 0 };
  }
  // 中心部: 両方の線の内側(Photoshopが非透明で、上下3pxも非透明)。白抜け率=その中でPhotoshopの半分未満の画素
  function compare(ps, plt) {
    let n = 0, diff = 0, core = 0, coreDiff = 0, holes = 0;
    for (let i = 0; i < W * H; i++) {
      const p = ps[i * 4 + 3], q = plt[i * 4 + 3]; if (!p && !q) continue; n++; diff += Math.abs(p - q);
      if (p > 8 && i >= 3 * W && i < W * (H - 3) && ps[(i - 3 * W) * 4 + 3] > 8 && ps[(i + 3 * W) * 4 + 3] > 8) { core++; coreDiff += q - p; if (q < p / 2) holes++; }
    }
    const r = (v) => Math.round(v * 1000) / 1000;
    return { meanAbsDiff: n ? r(diff / n) : 0, corePixels: core, coreMeanPltMinusPs: core ? r(coreDiff / core) : 0, coreLowRatio: core ? r(holes / core) : 0 };
  }
  // 白背景の画像。diff: 赤=PLTが薄い、青=PLTが濃い
  const onWhite = (rgba) => { const out = new Uint8Array(W * H * 4).fill(255); for (let i = 0; i < W * H; i++) out.fill(255 - rgba[i * 4 + 3], i * 4, i * 4 + 3); return out; };
  function diffImage(ps, plt) {
    const out = new Uint8Array(W * H * 4).fill(255);
    for (let i = 0; i < W * H; i++) { const d = ps[i * 4 + 3] - plt[i * 4 + 3], v = 255 - Math.abs(d); if (d > 0) { out[i * 4 + 1] = v; out[i * 4 + 2] = v; } else if (d < 0) { out[i * 4] = v; out[i * 4 + 1] = v; } }
    return out;
  }
  const bytes = (s) => { const u = unescape(encodeURIComponent(s)), o = new Uint8Array(u.length); for (let i = 0; i < u.length; i++) o[i] = u.charCodeAt(i); return o; };

  // o: {ps, importer, brush, makePath, settings, record, alpha, grain, progress}
  async function run(o) {
    const ps = o.ps, app = ps.app, rec = o.record, R = Object.assign({}, rec.render), s = o.settings;
    if (o.brush.toolId() !== "paintbrushTool") throw err("BRUSH_TOOL_REQUIRED", "Photoshopでブラシツール（B）を選んでください。");
    if (o.brush.active && o.brush.active()) throw err("INPUT_ON", "入力をOFFにしてから実行してください。");
    const before = await o.importer.snapshot(), cur = before.options && before.options.brush;
    if (!cur || (rec.source.sampledDataId && cur.sampledData !== rec.source.sampledDataId)) throw err("BRUSH_MISMATCH", "Photoshopで選択中のブラシが、取り込みブラシ「" + rec.name + "」の元と違います。元のブラシを選んでから押してください。");
    const list = conditions(s.width, !!(R.texture && o.grain)), shots = new Map(), log = [], tipId = "pltb-probe";
    let failure = null, closed = false;
    await ps.core.executeAsModal(async () => {
      const original = before.docId === null ? null : app.activeDocument; let temp = null;
      const shoot = async (c) => {
        const layer = await temp.createPixelLayer({ name: c.name }), path = await o.makePath(temp, SHAPES[c.shape]);
        try {
          const e = c.kind === "const" ? emulate(R, c.size, c.p) : emulate(R, c.size, 1), pct = (v) => Math.max(1, Math.round(v * 100));
          const patch = { flow: pct(e.flow), opacity: pct(e.opacity) }; if (c.plain) patch.useTexture = false;
          // Photoshopの画面でサイズを変えると2次の直径も比例して変わる（実機確認）。設定の書き換えでは変わらないので同じ比で書く
          const main = before.options.brush.diameter, sub = before.options.dualBrush, d2 = sub && sub.useDualBrush && sub.brush && sub.brush.diameter;
          const dual = d2 && main ? d2._value * e.diameter / main._value : 0;
          const withDual = (fn) => !dual ? fn() : o.brush.withRewrite((x) => { x.dualBrush.brush.diameter._value = dual; }, (x) => Math.abs(x.dualBrush.brush.diameter._value - dual) < 0.5,
            (ok) => { if (!ok) throw err("OPTIONS_NOT_APPLIED", "試し描き用の2次の直径をPhotoshopに適用できませんでした。"); return fn(); }, (r) => log.push(Object.assign({ name: c.name, dual }, r)));
          await withDual(() => o.brush.withSize(e.diameter, () => o.brush.withOptions(patch, async (ok) => {
            if (!ok) throw err("OPTIONS_NOT_APPLIED", "試し描き用の設定をPhotoshopに適用できませんでした。");
            await o.brush.stroke(temp, layer, path, c.kind === "varying");
          }, (r) => log.push(Object.assign({ name: c.name }, r))), () => {}));
          const got = await ps.imaging.getPixels({ documentID: temp.id, layerID: layer.id, sourceBounds: { left: 0, top: 0, right: W, bottom: H }, componentSize: 8 }), img = got.imageData;
          try {
            const data = await img.getData(), comp = img.components, sb = got.sourceBounds || { left: 0, top: 0 }, rgba = new Uint8Array(W * H * 4);
            if (comp !== 4) throw err("NO_ALPHA", "画素に透明度がありません（チャンネル数 " + comp + "）。");
            for (let y = 0; y < img.height; y++) { const v = (sb.top || 0) + y, u = sb.left || 0; if (v >= 0 && v < H) rgba.set(data.subarray(y * img.width * 4, (y * img.width + Math.min(img.width, W - u)) * 4), (v * W + u) * 4); }
            shots.set(c.name, { rgba, set: { diameter: e.diameter, flow: patch.flow, opacity: patch.opacity, texture: !c.plain, simulatePressure: c.kind === "varying" } });
          } finally { if (img.dispose) img.dispose(); }
        } finally { await path.remove(); await layer.delete(); }
      };
      try {
        temp = await app.createDocument({ name: TEMP + Date.now().toString(36), width: W, height: H, resolution: 72, mode: "RGBColorMode", fill: "transparent" });
        if (!temp) throw err("TEMP_DOC_FAILED", "一時ドキュメントを作れませんでした。");
        await o.brush.withColor("#000000", async () => {
          let n = 0;
          for (const c of list) { if (c.kind !== "taper") await shoot(c); if (o.progress) o.progress(++n, list.length); }
        });
      } catch (e) { failure = e; }
      finally {
        try { if (temp) await temp.closeWithoutSaving(); closed = true; } catch (e) { failure = failure || err("TEMP_DOC_LEFT", "一時ドキュメント（" + TEMP + "…）を閉じられませんでした。保存せずに閉じてください。"); }
        if (original) { try { app.activeDocument = original; } catch (e) { /* 下の比較で検出する */ } }
      }
    }, { commandName: "PLT ピクセル比較" });
    const state = o.importer.compare(before, await o.importer.snapshot());
    if (failure) throw Object.assign(failure, { detail: { state, tempClosed: closed } });

    const files = [], results = [], sheet = [];
    const png = (file, rgba) => files.push({ name: file, data: root.PngEncoder.encodePNG(rgba, W, H) });
    const register = (plain, tool) => root.StampRaster.register(tipId, { alpha: o.alpha, width: rec.tip.width, height: rec.tip.height, offsetX: rec.tip.offsetX, offsetY: rec.tip.offsetY }, { captureSize: rec.captureSize, grain: o.grain, tip2: o.second, bank: o.bank, render: Object.assign({}, R, plain ? { texture: null, response: null } : {}, tool ? { flow: tool.flow, opacity: tool.opacity, flowPressureMin: null, opacityPressureMin: null, jitter: R.jitter } : {}) });
    try {
      for (const c of list) {
        // 固定筆圧: Photoshopはツールの流量・不透明度で描いているので、PLTも同じ値（テクスチャの後に不透明度）で描く
        register(c.plain, c.kind === "const" ? emulate(R, c.size, c.p) : null);
        const got = renderPlt(tipId, R, c, s.aa), shot = shots.get(c.name), item = { name: c.name, shape: c.shape, kind: c.kind, pressure: c.p, size: c.size, texture: !c.plain,
           sameInput: c.kind === "const" ? "同じ経路・サイズ。サイズ・流量・不透明度をツール設定で指定（ペンの筆圧とは不透明度の掛かる順番が違う）" : c.kind === "varying" ? "別入力（PhotoshopはstrokePathの模擬筆圧、PLTは山形の筆圧）" : "PLTのみ（入り抜き）",
          photoshopSettings: shot ? shot.set : null, plt: stats(got.rgba), stamp: got.stamp, pltError: got.error };
        files.push({ name: "plt/" + c.name + ".rgba", data: got.rgba }); png("plt/" + c.name + ".png", got.rgba);
        if (shot) {
          item.photoshop = stats(shot.rgba); item.compare = compare(shot.rgba, got.rgba);
          files.push({ name: "ps/" + c.name + ".rgba", data: shot.rgba }); png("ps/" + c.name + ".png", shot.rgba); png("diff/" + c.name + ".png", diffImage(shot.rgba, got.rgba));
          sheet.push(onWhite(shot.rgba), onWhite(got.rgba), diffImage(shot.rgba, got.rgba));
        }
        results.push(item);
      }
    } finally { root.StampRaster.unregister(tipId); }
    const all = new Uint8Array(W * H * 4 * sheet.length); sheet.forEach((p, i) => { all.set(p, i * W * H * 4); all.fill(128, i * W * H * 4, i * W * H * 4 + W * (i % 3 ? 1 : 3) * 4); });
    files.push({ name: "sheet.png", data: root.PngEncoder.encodePNG(all, W, H * sheet.length) });
    const json = (file, v) => files.push({ name: file, data: bytes(JSON.stringify(v, null, 1)) });
    const meta = { at: new Date().toISOString(), canvas: [W, H], rawFormat: "RGBA 8bit, straight alpha, " + W + "x" + H, color: "#000000", aa: s.aa, sizeSetting: s.width, levels: LEVELS, record: rec.id };
    json("result.json", Object.assign({}, meta, { state, results }));
    json("samples.json", { note: "PhotoshopとPLTに使った経路。筆圧は各条件の pressure（一定）", shapes: SHAPES, conditions: list });
    json("settings.json", { render: R, sourceProfile: rec.sourceProfile, sourceTexture: rec.sourceTexture, fit: rec.fit, currentOptions: before.options, pltSettings: { width: s.width, aa: s.aa, tipMin: s.tipMin, tipMax: s.tipMax, pressureGamma: s.pressureGamma, taperIn: s.taperIn, taperOut: s.taperOut }, optionLog: log });
    json("brush/brush.json", rec); files.push({ name: "brush/tip.a8", data: o.alpha }); if (o.grain) files.push({ name: "brush/grain.a8", data: o.grain.alpha });
    if (o.second) files.push({ name: "brush/tip2.a8", data: o.second.alpha });
    if (o.bank) o.bank.forEach((t, i) => files.push({ name: "brush/bank/" + String(i).padStart(2, "0") + "_" + t.width + "x" + t.height + ".a8", data: t.alpha }));
    const sheetRows = results.filter((r) => r.photoshop).map((r) => r.name);
    return { files, summary: { at: meta.at, state, sheetRows, results: results.map((r) => ({ name: r.name, psMean: r.photoshop && r.photoshop.mean, psTotal: r.photoshop && r.photoshop.total, pltMean: r.plt.mean, pltTotal: r.plt.total, compare: r.compare || null })) } };
  }
  const api = { run, conditions, emulate, polyline, stats, compare, SHAPES, LEVELS };
  if (typeof module !== "undefined" && module.exports) module.exports = api; root.BrushProbe = api;
})(typeof window !== "undefined" ? window : globalThis);
