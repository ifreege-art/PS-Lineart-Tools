// 性能計測の集計（純粋ロジック・Photoshop非依存）。診断レポートとパネル表示で使う。
// ストロークごとの perf（phase3.js の ack.perf / psCommit.appendToLayer の out.perf）を、段階名に平坦化して統計を取る。
// 重複計測を避けるため、段階は互いに排他になるよう定義している（下の STAGE_DEFS の説明を参照）。
(function (root) {
  const num = (v) => (typeof v === "number" && isFinite(v) ? v : 0);
  const get = (o, path) => { let a = o; for (const k of path.split(".")) { if (a == null) return undefined; a = a[k]; } return a; };
  // 段階の定義（排他）:
  //  ストローク全体(total) = preValidate + validate + rasterize + appendTotal + other
  //  appendTotal = modalEnter + modalExit + callback + historySnapshot + appendOther
  //  callback = recheck + suspend + readExisting + compositeCalc + put(Direct/Composite) + readback(Direct/Composite) + diff + verify + resume + callbackOther
  function flatten(perf) {
    if (!perf) return null; const a = perf.append || {}, f = {};
    f.queueWait = num(perf.queueWaitMs);              // WS受信→処理開始（total外）
    f.preValidate = num(perf.preValidateMs);          // 処理開始→validate開始（docInfo取得等）
    f.validate = num(perf.validateMs);
    f.rasterize = num(perf.renderWallMs);             // StrokeCommit.render 全体（輪郭生成+ラスタライズ+集計）
    f.modalEnter = num(a.modalEnterMs);               // executeAsModal呼び出し→コールバック開始
    f.modalExit = Math.max(0, num(a.modalOverheadMs) - num(a.modalEnterMs));   // コールバック終了→executeAsModal復帰
    f.recheck = num(a.recheckMs);
    f.suspend = num(a.suspendMs);
    f.readExisting = num(get(a, "readBefore.total"));
    f.compositeCalc = num(a.compositeMs);
    f.putDirect = num(get(a, "putDirect.total")); f.putComposite = num(get(a, "putComposite.total"));
    f.readbackDirect = num(get(a, "readback_direct.total")); f.readbackComposite = num(get(a, "readback_composite.total"));
    f.diff = num(a.diff_directMs) + num(a.diff_compositeMs);
    f.verify = num(a.verifyMs); f.resume = num(a.resumeMs); f.historySnapshot = num(a.historySnapshotMs);
    const cbParts = f.recheck + f.suspend + f.readExisting + f.compositeCalc + f.putDirect + f.putComposite + f.readbackDirect + f.readbackComposite + f.diff + f.verify + f.resume;
    f.callbackOther = num(a.callbackMs) - cbParts;
    f.appendOther = num(a.appendTotalMs) - (f.modalEnter + f.modalExit + num(a.callbackMs) + f.historySnapshot);
    f.other = num(perf.otherMs);                      // total内の上記以外（ログ・ack組み立て等）
    f.total = num(perf.totalAtAckBuildMs);            // 既存のtotalMs（ack構築時点）に対応
    f.ackSend = num(perf.ackSendMs); f.e2e = num(perf.e2eMs);
    f.cropPx = num(a.cropPx); f.layerPxBefore = num(a.layerPxBefore); f.docPx = num(a.docPx);
    f.samples = num(get(perf, "stats.samples")); f.points = num(get(perf, "stats.points"));
    f.appendTotal = num(a.appendTotalMs);
    return f;
  }
  const q = (sorted, p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1) + 0.5))] : null;
  function summarize(values) {
    const v = values.filter((x) => typeof x === "number" && isFinite(x)).sort((x, y) => x - y); if (!v.length) return null;
    const sum = v.reduce((x, y) => x + y, 0);
    return { n: v.length, min: v[0], median: q(v, 0.5), p95: q(v, 0.95), max: v[v.length - 1], mean: sum / v.length };
  }
  // strokes: [{perf, applied}]。解像度(docW x docH)ごとに各段階の統計を返す。
  function byResolution(strokes) {
    const groups = {};
    for (const s of strokes) { if (!s || !s.perf) continue; const k = (s.perf.docW || "?") + "x" + (s.perf.docH || "?"); (groups[k] = groups[k] || []).push(flatten(s.perf)); }
    const out = {};
    for (const k of Object.keys(groups)) { const rows = groups[k], st = {}; for (const name of Object.keys(rows[0])) st[name] = summarize(rows.map((r) => r[name])); out[k] = { strokes: rows.length, stages: st }; }
    return out;
  }
  // 整合性: 段階の合計とtotalの差（計測漏れ/二重計測の検出）
  function consistency(perf) {
    const f = flatten(perf); if (!f) return null;
    const stageSumTotal = f.preValidate + f.validate + f.rasterize + f.appendTotal + f.other;   // otherは残差として定義されるため通常 total と一致
    return { total: f.total, stageSum: stageSumTotal, residual: f.total - stageSumTotal, appendOther: f.appendOther, callbackOther: f.callbackOther };
  }
  // 1行表示用: 主要段階の中央値
  const MAIN = ["queueWait", "rasterize", "modalEnter", "suspend", "readExisting", "compositeCalc", "putComposite", "readbackComposite", "diff", "verify", "resume", "modalExit", "total", "e2e"];
  const api = { flatten, summarize, byResolution, consistency, MAIN };
  if (typeof module !== "undefined" && module.exports) module.exports = api; root.PerfStats = api;
})(typeof window !== "undefined" ? window : globalThis);
