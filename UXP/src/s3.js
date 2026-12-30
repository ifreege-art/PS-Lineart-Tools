// S3 実機テスト支援: 実ペン入力→選択レイヤー連続描画の判定をパネル上で見やすくする。Photoshopのピクセルは変更しない（基準線の検査は読み取りのみ）。
// 自動判定できる項目は実測値から判定し、人の目・操作が必要な項目は選択式（未/OK/NG）で記録して診断レポートへ含める。
(function () {
  const ps = require("photoshop"), app = ps.app, $ = (id) => document.getElementById(id);
  const S = { active: false, mode: null, target: null, base: null, strokes: [], cancels: [], targetLost: [], rejects: [], modeStops: 0, manual: {}, notes: [], baselineResult: null, undoRecords: [], lastHistory: null, external: [], lowered: 0 };
  const CASES = [
    ["S3-1", "短い直線を1本（同じレイヤーに追加・新規レイヤー無し・プレビューと同位置・基準線が残る）", "auto:layer"],
    ["S3-2", "長い曲線（途切れ・ずれ・始点終点の欠けなし）", "manual"],
    ["S3-3", "筆圧変化（弱→強→弱で幅が変わる。pressure=0を無効扱いしない）", "auto:pressure"],
    ["S3-4", "5〜10本の連続描画（同一レイヤー・レイヤー数不変・前の線が消えない・交差に穴/縁なし）", "auto:continuous"],
    ["S3-5", "Undo(Ctrl+Z)3回→最後の一筆ずつ消える／Redoで順に復元／基準線は残る", "manual"],
    ["S3-6", "描画中に別レイヤーを選択→検知して停止・誤書き込みなし", "auto:targetlost"],
    ["S3-7", "ロック/文字/シェイプ等で開始を試す→拒否・理由表示・新規レイヤーに逃げない", "auto:reject"],
    ["S3-8", "描画中にEscape/緊急停止→現在の一筆を破棄・半端なピクセル無し・オーバーレイが残らない", "auto:cancel"]
  ];
  const layerCount = () => { try { return app.activeDocument.layers.length; } catch (e) { return null; } };
  const layerProps = (l) => ({ name: l.name, opacity: l.opacity, blend: String(l.blendMode), visible: l.visible });

  // ---- イベントフック（phase3.js から呼ぶ）----
  S.onModeStart = function (target, mode) {
    S.active = true; S.mode = mode; S.target = target; S.strokes = []; S.cancels = []; S.targetLost = []; S.baselineResult = null; S.lastHistory = null; S.external = []; S.lowered = 0;
    S.base = { layerCount: layerCount(), props: null, bounds: null, alpha: null, docId: target && target.docId };
    try { const l = LayerTarget.findLayer(app.activeDocument.layers, target.layerId); if (l) { S.base.props = layerProps(l); const b = l.boundsNoEffects || l.bounds; S.base.bounds = b ? { left: b.left, top: b.top, right: b.right, bottom: b.bottom } : null; } } catch (e) { /* 診断のみ */ }
    S.render();
  };
  // 履歴の現在位置。PLTの書き込みの合間に変わっていれば、PLT以外の操作(Undo・消しゴム・他ツール)があった
  const historyNow = () => { try { const h = app.activeDocument.activeHistoryState; return h ? { id: h.id, name: h.name } : null; } catch (e) { return null; } };
  S.beforeWrite = function (strokeId) { const h = historyNow(); if (h && S.lastHistory !== null && h.id !== S.lastHistory) { S.external.push({ beforeStrokeId: strokeId, state: h.name }); S.lastHistory = h.id; } };
  S.afterWrite = function (c) { const h = historyNow(); if (h) S.lastHistory = h.id; if (c && c.existingLowered) S.lowered += c.existingLowered.pixels; };
  S.captureBaseline = async function () {   // 描画開始時点の既存ピクセル(アルファ)を保存（読み取りのみ）。strokeの確定と競合しないよう呼び出し側で直列化する
    const b = S.base && S.base.bounds; if (!S.target || !b || b.right <= b.left || b.bottom <= b.top) { if (S.base) S.base.alpha = null; S.notes.push("描画開始時のレイヤーは空（基準線なし）。基準線の保持は検査できません。"); S.render(); return; }
    const crop = { left: Math.max(0, b.left), top: Math.max(0, b.top), width: Math.min(app.activeDocument.width, b.right) - Math.max(0, b.left), height: Math.min(app.activeDocument.height, b.bottom) - Math.max(0, b.top) };
    const got = await ps.core.executeAsModal(async () => PSCommit.readRegion(S.target.layerId, crop), { commandName: "S3 baseline read" });
    const a = new Uint8Array(crop.width * crop.height); let nz = 0; for (let i = 0; i < a.length; i++) { a[i] = got.rgba[i * 4 + 3]; if (a[i]) nz++; }
    S.base.alpha = a; S.base.crop = crop; S.base.nonzero = nz; if (S.lastHistory === null) { const h = historyNow(); if (h) S.lastHistory = h.id; } Diag.event("s3-baseline", { crop, nonzero: nz }); S.render();
  };
  S.checkBaseline = async function () {   // 追記後も、描画開始時の既存アルファが減っていないこと（source-over追記ではアルファは減らない）
    try {
      if (!S.base || !S.base.alpha) { S.baselineResult = { ok: null, text: "基準線データなし（描画開始時にレイヤーが空、または未取得）" }; S.render(); return S.baselineResult; }
      const crop = S.base.crop; const got = await ps.core.executeAsModal(async () => PSCommit.readRegion(S.target ? S.target.layerId : S.base.layerId, crop), { commandName: "S3 baseline check" });
      let drop = 0, bad = 0, inside = 0, x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
      const areas = S.strokes.map((q) => q.bounds).filter((b) => b && b.right !== undefined);
      for (let i = 0; i < S.base.alpha.length; i++) {
        const d = S.base.alpha[i] - got.rgba[i * 4 + 3]; if (d <= 2) continue;
        bad++; if (d > drop) drop = d; const x = crop.left + (i % crop.width), y = crop.top + Math.floor(i / crop.width);
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
        if (areas.some((b) => x >= b.left && x < b.right && y >= b.top && y < b.bottom)) inside++;
      }
      const now = historyNow(); if (now && S.lastHistory !== null && now.id !== S.lastHistory) { S.external.push({ beforeStrokeId: null, state: now.name }); S.lastHistory = now.id; }
      const info = { lowered: bad, maxDrop: drop, bounds: bad ? { left: x0, top: y0, right: x1 + 1, bottom: y1 + 1 } : null, insideStrokeAreas: inside, outsideStrokeAreas: bad - inside, pltWriteLowered: S.lowered, externalChanges: S.external.slice(-10) };
      const where = "（描画範囲内 " + inside + "／範囲外 " + (bad - inside) + "）";
      S.baselineResult = Object.assign(bad === 0 && !S.lowered ? { ok: true, text: "基準線の既存ピクセル " + S.base.nonzero + " 個は保持（アルファ低下なし）" }
        : S.lowered ? { ok: false, text: "PLTの書き込みで既存ピクセル " + S.lowered + " 個のアルファが低下しました" }
        : S.external.length ? { ok: null, text: "判定不能: 描画中にPLT以外の操作（Undoなど）があり、" + bad + " 個が薄くなっています" + where + "。PLTの各書き込みでの低下は0個" }
        : { ok: false, text: "既存ピクセル " + bad + " 個でアルファ低下（最大 " + drop + "）" + where + " → 既存が壊れた可能性" }, info);
    } catch (e) { S.baselineResult = { ok: null, text: "検査失敗: " + (e && e.message || e) }; }
    Diag.event("s3-baseline-check", S.baselineResult); S.render(); return S.baselineResult;
  };
  S.onStroke = function (msgSum, ack, sampleExtra) {
    S.strokes.push({ perf: ack.perf, strokeId: msgSum.strokeId, applied: !!ack.applied, layerId: ack.layerId, layerName: ack.layerName, samples: msgSum.sampleCount, pMin: msgSum.pMin, pMax: msgSum.pMax, bounds: ack.contentBounds || msgSum.docBounds, writePath: ack.writePath, directMatches: ack.directMatchesSourceOver, errorCode: ack.errorCode, stage: ack.stage, rasterizeMs: ack.rasterizeMs, readBeforeMs: ack.readBeforeMs, putMs: (ack.putDirectMs || 0) + (ack.putCompositeMs || 0), totalMs: ack.totalMs, maxA: ack.readbackMaxAlphaDiff, maxC: ack.readbackMaxColorDiff, coalescedExtra: msgSum.coalescedExtraSamples, maxGapMs: msgSum.maxGapMs, meanIntervalMs: msgSum.meanIntervalMs });
    S.render();
  };
  S.onCancel = (reason) => { S.cancels.push({ t: Date.now(), reason }); S.render(); };
  S.onTargetLost = (code, reason) => { S.targetLost.push({ code, reason, layerCountNow: layerCount() }); S.render(); };
  S.onReject = (code, reason) => { S.rejects.push({ code, reason, layerCountNow: layerCount() }); S.render(); };
  S.onModeStop = function () { S.active = false; S.modeStops++; S.render(); };
  S.recordUndoState = function () {   // Undo/Redo操作後に押す: 履歴の位置を記録（DOMの履歴状態名と現在位置）
    try { const d = app.activeDocument; let act = null; try { act = d.activeHistoryState && d.activeHistoryState.name; } catch (e) { /* */ }
      const snap = PSCommit.historySnapshot(d, 14); const rec = { t: new Date().toISOString(), activeHistoryState: act, history: snap, layerCount: layerCount() }; S.undoRecords.push(rec); Diag.event("s3-undo-record", rec); S.notes.push("履歴位置を記録: active=" + act); } catch (e) { S.notes.push("履歴記録失敗: " + (e && e.message || e)); }
    S.render();
  };

  // ---- 自動判定 ----
  function judge() {
    const ok = S.strokes.filter((s) => s.applied), ng = S.strokes.filter((s) => !s.applied), out = {};
    const ids = new Set(ok.map((s) => s.layerId)), lc = layerCount(), same = ids.size <= 1 && (S.target ? ok.every((s) => s.layerId === S.target.layerId) : true), lcSame = S.base && lc === S.base.layerCount;
    let propsSame = null; try { if (S.base && S.base.props && S.target) { const l = LayerTarget.findLayer(app.activeDocument.layers, S.target.layerId); propsSame = !!l && JSON.stringify(layerProps(l)) === JSON.stringify(S.base.props); } } catch (e) { /* */ }
    out["S3-1"] = !S.strokes.length ? ["未", "ストローク無し"] : (ok.length >= 1 && same && lcSame && propsSame !== false) ? ["OK(自動)", "追加先=同一レイヤー・レイヤー数不変。位置の一致と基準線は目視/基準線検査で確認"] : ["NG", (same ? "" : "レイヤーID不一致 ") + (lcSame ? "" : "レイヤー数が変化 ") + (propsSame === false ? "レイヤー属性が変化" : "")];
    const pr = ok.filter((s) => typeof s.pMin === "number"); const varied = pr.some((s) => s.pMax - s.pMin >= 0.2);
    out["S3-3"] = !pr.length ? ["未", "ストローク無し"] : varied ? ["OK(自動:筆圧変化あり)", "筆圧が変化した線を確認（幅の見た目は目視）"] : ["未", "筆圧変化の大きい線がまだ無い（pMax-pMin<0.2）"];
    const n = S.strokes.length; out["S3-4"] = n < 5 ? ["未", n + "本（5本以上で判定）"] : (ng.length === 0 && same && lcSame && propsSame !== false && (S.baselineResult ? S.baselineResult.ok !== false : true)) ? ["OK(自動)", n + "本すべて成功・同一レイヤー・レイヤー数不変" + (S.baselineResult ? "・" + S.baselineResult.text : "（基準線検査は未実施）") + "。交差の見た目は目視"] : ["NG", "失敗" + ng.length + "本 / " + (same ? "" : "レイヤーID不一致 ") + (lcSame ? "" : "レイヤー数変化 ") + (S.baselineResult && S.baselineResult.ok === false ? S.baselineResult.text : "")];
    out["S3-6"] = S.targetLost.length ? ["OK(自動:検知)", S.targetLost.map((t) => t.code).join(",") + "（以後の書き込みはHelper停止＋recheckで防止）"] : ["未", "描画中に別レイヤーを選択して試してください"];
    out["S3-7"] = S.rejects.length ? ((S.rejects.every((r) => r.layerCountNow === (S.base ? S.base.layerCount : r.layerCountNow))) ? ["OK(自動:拒否)", S.rejects.map((r) => r.code).join(",") + "・レイヤー数は増えていない"] : ["NG", "拒否後にレイヤー数が変化"]) : ["未", "ロック/文字/シェイプ等で開始を試してください"];
    out["S3-8"] = S.cancels.length ? ["OK(自動:破棄)", S.cancels.map((c) => c.reason).join(",") + "（オーバーレイ残存は目視）"] : ["未", "描画中にEscape/緊急停止を試してください"];
    return out;
  }
  function perf() {
    const ok = S.strokes.filter((s) => s.applied && typeof s.totalMs === "number"); if (!ok.length) return "性能: データなし";
    const t = ok.map((s) => s.totalMs).sort((a, b) => a - b), med = t[Math.floor(t.length / 2)], mx = t[t.length - 1], big = ok.filter((s) => s.totalMs > 500).length;
    const sm = ok.reduce((m, s) => Math.max(m, s.samples || 0), 0), gap = ok.reduce((m, s) => Math.max(m, s.maxGapMs || 0), 0), co = ok.reduce((m, s) => m + (s.coalescedExtra || 0), 0);
    return "性能: " + ok.length + "本 totalMs 中央値" + med + " 最大" + mx + (big ? "（500ms超 " + big + "本→改善案要）" : "") + " / 最大サンプル数" + sm + " / 最大サンプル間隔" + gap.toFixed(1) + "ms / coalesced追加" + co;
  }
  S.summary = function () { return { active: S.active, mode: S.mode, target: S.target && { layerId: S.target.layerId, layerName: S.target.layerName }, base: S.base && { layerCount: S.base.layerCount, props: S.base.props, bounds: S.base.bounds, nonzero: S.base.nonzero }, strokeCount: S.strokes.length, strokes: S.strokes, cancels: S.cancels, targetLost: S.targetLost, rejects: S.rejects, baselineResult: S.baselineResult, undoRecords: S.undoRecords, manual: S.manual, auto: judge(), perf: perf(), perfStats: (window.PerfStats ? PerfStats.byResolution(S.strokes) : null), notes: S.notes.slice(-20) }; };

  // ---- 表示 ----
  S.render = function () {
    const el = $("s3Panel"); if (!el) return; const j = judge(); el.innerHTML = "";
    const head = document.createElement("div"); head.textContent = (S.active ? "● 描画中 " : "停止中 ") + (S.target ? "描画先: 「" + S.target.layerName + "」(id " + S.target.layerId + ") " : "") + "ストローク " + S.strokes.length + "（成功" + S.strokes.filter((s) => s.applied).length + "/失敗" + S.strokes.filter((s) => !s.applied).length + "）"; el.appendChild(head);
    const pf = document.createElement("div"); pf.textContent = perf(); el.appendChild(pf);
    try { const ps = window.PerfStats && PerfStats.byResolution(S.strokes), ks = ps ? Object.keys(ps) : []; for (const k of ks) { const st = ps[k].stages, md = (n) => st[n] && st[n].median != null ? Math.round(st[n].median) : "-"; const d = document.createElement("div"); d.textContent = "内訳[" + k + " " + ps[k].strokes + "本・中央値ms] 待機" + md("queueWait") + " raster" + md("rasterize") + " modal入" + md("modalEnter") + " suspend" + md("suspend") + " 読込" + md("readExisting") + " 合成" + md("compositeCalc") + " put" + md("putComposite") + " 読戻" + md("readbackComposite") + " 差分" + md("diff") + " resume" + md("resume") + " 計" + md("total"); el.appendChild(d); } } catch (e) { /* 表示のみ */ }
    if (S.baselineResult) { const b = document.createElement("div"); b.textContent = "基準線: " + S.baselineResult.text; b.style.color = S.baselineResult.ok === false ? "#f77" : S.baselineResult.ok ? "#6c6" : ""; el.appendChild(b); }
    const last = S.strokes.slice(-3).map((s) => "#" + s.strokeId + (s.applied ? " OK " + s.totalMs + "ms [" + (s.writePath || "") + "]" : " NG " + s.errorCode)).join(" / "); if (last) { const l = document.createElement("div"); l.textContent = "直近: " + last; el.appendChild(l); }
    for (const [id, desc, kind] of CASES) {
      const row = document.createElement("div"); row.style.margin = "4px 0";
      const a = j[id], title = document.createElement("div"); title.textContent = id + " " + desc; row.appendChild(title);
      if (a) { const au = document.createElement("div"); au.textContent = "  自動: " + a[0] + (a[1] ? " — " + a[1] : ""); au.style.color = /^OK/.test(a[0]) ? "#6c6" : a[0] === "NG" ? "#f77" : ""; row.appendChild(au); }
      // 目視判定はボタン（UXPで動的に作った<select>が他の<select>(追記方式)の表示を壊したため、selectは使わない）
      const bar = document.createElement("div"); const cur = S.manual[id] || "未";
      for (const v of ["未", "OK", "NG"]) { const bt = document.createElement("button"); bt.textContent = (cur === v ? "● " : "") + "目視:" + v; if (cur === v) bt.style.fontWeight = "bold"; bt.addEventListener("click", () => { S.manual[id] = v; Diag.event("s3-manual", { id, value: v }); S.render(); }); bar.appendChild(bt); }
      row.appendChild(bar);
      el.appendChild(row);
    }
  };
  document.addEventListener("DOMContentLoaded", () => S.render());
  window.S3 = S;
  if ($("btnBaseline")) $("btnBaseline").addEventListener("click", () => S.checkBaseline());
  if ($("btnUndoRec")) $("btnUndoRec").addEventListener("click", () => S.recordUndoState());
  S.render();
})();
