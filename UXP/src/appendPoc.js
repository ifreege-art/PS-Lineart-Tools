// 選択レイヤー追記の最小PoC（使い捨てドキュメント専用）。各ケースは専用の新規レイヤーを作って実行する（既存レイヤーには触れない）。
// 目的: putPixels({replace:false}) の実機での合成挙動を測る。結果はログに出力。Undo/Redoは手動確認（手順をログに表示）。
(function () {
  const ps = require("photoshop"), app = ps.app, $ = (id) => document.getElementById(id);
  const log = (m) => { const e = $("log"); e.textContent += new Date().toISOString().slice(11, 23) + " " + m + "\n"; e.scrollTop = e.scrollHeight; };

  // テスト用ストローク（Phase 1エンジンでAA付きの線を描く）。doc座標の点列から StrokeCommit.render と同じ経路で作る。
  function mkStroke(points, width, aa, docW, docH, strokeId) {
    const samples = points.map((p, i) => [p[0], p[1], 1, 1000 + i * 5, 0, 0]);
    const m = { documentWidth: docW, documentHeight: docH, strokeId, baseWidthPx: width, pressureValid: false, pressureEnabled: false, samples };
    const r = StrokeCommit.render(m, { aa }); if (!r.ok) throw new Error("PoCストローク生成失敗: " + r.message); return r;
  }
  async function newScratch(doc, name) {
    let layer; await ps.core.executeAsModal(async () => { layer = await doc.createPixelLayer({ name }); }, { commandName: "PoC scratch " + name }); return layer;
  }
  async function selectLayer(layer) { try { await ps.core.executeAsModal(async () => { layer.selected = true; }, { commandName: "PoC select" }); } catch (e) { log("  (レイヤー選択: " + (e && e.message || e) + ")"); } }
  const fmtD = (d) => d ? "maxA=" + d.maxAlpha + " maxC=" + d.maxColor + " diffPx=" + d.alphaDiffPixels : "-";

  async function runCase(doc, id, desc, strokes, strategy) {
    const layer = await newScratch(doc, "PLT_PoC_" + id + "_" + strategy);
    log("--- ケース " + id + " [" + strategy + "] " + desc + " layer=" + layer.name + "(id " + layer.id + ")");
    const results = []; Diag.event("append-case", { id, strategy });
    for (let i = 0; i < strokes.length; i++) {
      const c = strokes[i];
      try {
        const o = await PSCommit.appendToLayer({ docId: String(doc.id), layerId: layer.id, crop: c, strategy, historyName: "PoC " + id + " 追記" + (i + 1), skipSelectionCheck: true });
        log("  追記" + (i + 1) + " OK path=" + o.writePath + " directMatchesSourceOver=" + o.directMatchesSourceOver + " direct{" + fmtD(o.directDiff) + "} composite{" + fmtD(o.compositeDiff) + "} 最終maxA=" + o.readbackMaxAlphaDiff + " maxC=" + o.readbackMaxColorDiff + " bounds前=" + JSON.stringify(o.layerBoundsBefore) + " 後=" + JSON.stringify(o.layerBoundsAfter) + " 内容bbox=" + JSON.stringify(c.stats.contentBounds) + " profile=" + o.profile + " preEmpty=" + o.preEmptyLayer);
        results.push(o); Diag.stroke({ poc: id, strategy, index: i + 1, writePath: o.writePath, directMatchesSourceOver: o.directMatchesSourceOver, directDiff: o.directDiff, compositeDiff: o.compositeDiff, maxA: o.readbackMaxAlphaDiff, maxC: o.readbackMaxColorDiff, boundsBefore: o.layerBoundsBefore, boundsAfter: o.layerBoundsAfter, contentBounds: c.stats.contentBounds });
      } catch (e) { Diag.error(e.errorCode || "EXC", e.stage || "", String(e && e.message || e), { poc: id, strategy }); log("  追記" + (i + 1) + " NG [" + (e.errorCode || "EXC") + "/" + (e.stage || "") + "] " + (e && e.message || e) + (e.detail ? " detail=" + JSON.stringify({ path: e.detail.writePath, direct: e.detail.directDiff, comp: e.detail.compositeDiff, rolledBack: e.detail.rolledBack }) : "")); results.push(null); break; }
    }
    return { layer, results };
  }

  async function run() {
    try {
      const doc = app.activeDocument; if (!doc) { log("ドキュメントがありません"); return; }
      if (!$("safeDoc3").checked) { log("「使い捨てドキュメントです」にチェックを入れてください（PoCは専用レイヤーを追加します）"); return; }
      const W = doc.width, H = doc.height; log("=== 追記PoC (replace:false) doc " + W + "x" + H + " ===");
      const A1 = mkStroke([[100, 100], [300, 100], [500, 140]], 6, "aa1", W, H, 1);
      const B1 = mkStroke([[200, 60], [320, 200], [440, 330]], 6, "aa1", W, H, 2);          // A1と交差する斜線
      const C1 = mkStroke([[100, 220], [400, 235]], 3.5, "aa1", W, H, 3);                    // 細線（AA境界）
      const C2 = mkStroke([[150, 210], [350, 250]], 3.5, "aa1", W, H, 4);                    // C1とAA境界が重なる
      for (const strat of ["direct", "auto"]) {
        await runCase(doc, "A", "空レイヤーに黒線を追加", [A1], strat);
        await runCase(doc, "B", "既存の黒線に別の黒線を重ねる", [A1, B1], strat);
        await runCase(doc, "C", "AA境界(部分アルファ)同士が重なる", [C1, C2], strat);
      }
      log("=== 判定の見方 ===\n directMatchesSourceOver=true → replace:false はsource-over合成と一致(Photoshop側合成で足りる)。\n false → replace:false は期待するsource-overにならない（direct{...}の差を記録）。auto経路では自前合成で補正し、最終maxA/maxCが小さければ補正方式が成立。\n レイヤー bounds と内容bbox の差はログで比較（透明余白の扱い）。見た目: PLT_PoC_* レイヤーを目視（交差部・AA境界に穴/縁が無いか）。");
    } catch (e) { log("PoC例外: " + (e && e.stack || e)); }
  }

  // Undo検証: 1枚の新規レイヤーに3本を「個別に」確定する。各ストローク=別々のstrokeId・同一の対象レイヤーID・別々のexecuteAsModal/suspendHistory（直列）。
  // 履歴方式 A: suspend名のみ / B: suspend名+finalName / C: Bに加えストローク間300ms待機。
  // 3本すべてが成功(applied:true)し、履歴(DOM)とレイヤー上のピクセルも3本分そろった場合だけ「テスト完了」とする。揃わなければUndo検証に進ませず原因を表示する。
  const setResult = (lines, ok) => { const el = $("undoResult"); if (el) { el.textContent = lines.join("\n"); el.style.color = ok === true ? "#6c6" : ok === false ? "#f77" : ""; } };
  async function runUndo() {
    const lines = [];
    try {
      const doc = app.activeDocument; if (!doc) { log("ドキュメントがありません"); setResult(["ドキュメントがありません"], false); return; }
      if (!$("safeDoc3").checked) { log("「使い捨てドキュメントです」にチェックを入れてください"); setResult(["「使い捨てドキュメントです」にチェックしてください"], null); return; }
      const W = doc.width, H = doc.height, variant = $("optHist").value, layer = await newScratch(doc, "PLT_PoC_Undo_" + variant);
      log("=== Undo検証[履歴方式" + variant + "]: 同一レイヤー " + layer.name + "(id " + layer.id + ") に3本を個別に確定 ===");
      const strokeIds = [1, 2, 3], crops = [], names = [];
      for (let i = 0; i < 3; i++) { crops.push(mkStroke([[100, 100 + i * 80], [300, 130 + i * 80], [500, 100 + i * 80]], 6, "aa1", W, H, strokeIds[i])); names.push("PLT Stroke " + String(strokeIds[i]).padStart(4, "0")); }
      log("  実行予定: strokeId=" + JSON.stringify(strokeIds) + " 対象レイヤーID=" + layer.id + " 履歴名=" + JSON.stringify(names) + " 各ストロークのdoc範囲=" + JSON.stringify(crops.map((c) => [c.left, c.top, c.width, c.height])));
      const r = await PSCommit.appendSequence({ docId: String(doc.id), layerId: layer.id, strokeIds, crops, names, strategy: $("optStrategy").value, useFinalName: variant !== "A", gapMs: variant === "C" ? 300 : 0, skipSelectionCheck: true });
      const okN = r.units.filter((u) => u.ok && u.appliedTrue).length;
      for (let i = 0; i < 3; i++) { const u = r.units[i];
        lines.push("ストローク" + (i + 1) + "（strokeId " + strokeIds[i] + "・" + names[i] + "）：" + (u ? (u.ok ? "成功" : "失敗 [" + u.errorCode + "/" + u.stage + "] " + u.message + (u.rolledBack ? "（ロールバック済み）" : "")) : "未実行（前のストロークの失敗で中止）"));
        if (u) log("  " + (i + 1) + "本目 [" + u.historyName + "] strokeId=" + u.strokeId + " 対象レイヤー=" + u.targetLayerId + " executeAsModal=" + u.executeAsModalCalls + " suspend=" + u.suspendHistoryCalls + " " + (u.ok ? "OK applied:true path=" + u.writePath + " preSkip=" + u.preSkipReason + " maxA=" + u.maxA + " 履歴数 " + (u.historyBefore && u.historyBefore.length) + "→" + (u.historyAfter && u.historyAfter.length) + " finalName=" + u.finalNameSet : "NG [" + u.errorCode + "/" + u.stage + "] " + u.message)); }
      const sameLayer = r.units.length === 3 && r.units.every((u) => u.layerId === layer.id);
      lines.push("対象レイヤーID：" + (sameLayer ? "すべて一致（" + layer.id + "）" : "不一致または未確定 " + JSON.stringify(r.units.map((u) => u.layerId))));
      lines.push("確定数：" + okN + "/3");
      // 履歴(DOM)とレイヤー上のピクセルの実在確認
      const tail = (r.historyEnd && r.historyEnd.tail) || null, histOk = tail ? names.every((n) => tail.includes(n)) : null;
      if (tail) lines.push("History(DOM)：" + (histOk ? names.join(" / ") + " の3項目あり" : "不足 → 末尾=" + JSON.stringify(tail))); else lines.push("History(DOM)：取得不可 " + JSON.stringify(r.historyEnd) + "（パネルで目視確認してください）");
      let pixOk = null;
      if (okN === 3) { pixOk = true; const detail = [];
        for (let i = 0; i < 3; i++) { try { const got = await ps.core.executeAsModal(async () => PSCommit.readRegion(layer.id, crops[i]), { commandName: "PoC verify" }); const d = Compositing.diff(crops[i].rgba, got.rgba); detail.push(d.maxAlpha); if (d.maxAlpha > 2) pixOk = false; } catch (e) { pixOk = false; detail.push("読取失敗:" + (e && e.message || e)); } }
        lines.push("レイヤー上の3本：" + (pixOk ? "3本とも存在（各範囲の最大アルファ差 " + detail.join(",") + "）" : "不一致 " + JSON.stringify(detail))); }
      const complete = okN === 3 && sameLayer && pixOk === true && histOk !== false;
      lines.push(complete ? "★ テスト完了：3ストロークを別々に確定しました。Historyパネルに PLT Stroke 0001/0002/0003 が3項目あるか確認（スクリーンショット）し、Ctrl+Zを1回→3本目のみ、もう1回→2本目が消えるか、Ctrl+Shift+Zで復元されるかを手動で確認してください。" : "✖ テスト未完了：3本そろっていないため、Undo検証には進まないでください。上の失敗原因を「診断レポートを保存」で共有してください。");
      setResult(lines, complete); lines.forEach((l) => log("  " + l));
      log("  履歴(末尾): " + JSON.stringify(tail));
      const inc = r.units.map((u) => (u.historyAfter && u.historyBefore && typeof u.historyAfter.length === "number") ? u.historyAfter.length - u.historyBefore.length : null);
      Diag.undoTest({ variant, complete, strokeIds, layerId: layer.id, appliedCount: okN, units: r.units, historyBefore: r.historyBefore, historyEnd: r.historyEnd, historyIncrements: inc, summary: lines });
      if (!complete) Diag.error("UNDO_POC_INCOMPLETE", "undoPoc", lines.join(" | "));
    } catch (e) { log("Undo PoC例外: " + (e && e.stack || e)); lines.push("例外: " + (e && e.message || e)); setResult(lines.concat(["✖ テスト未完了"]), false); Diag.error(e.errorCode || "EXC", e.stage || "undoPoc", String(e && e.message || e)); }
  }
  $("btnAppendPoc").addEventListener("click", run); $("btnUndoPoc").addEventListener("click", runUndo);
})();
