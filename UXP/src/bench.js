// Phase 4A 性能ベンチ: 実機のPhotoshopで、解像度ごとの1ストローク処理時間を再現性のある合成ストロークで測る。
// 経路は本番と同じ（StrokeCommit.render → PSCommit.appendToLayer：読み込み→自前合成→書き込み→読み戻し検証→履歴1件）。Helper・ペン入力は使わない。
// 使い捨てドキュメント専用。新規ピクセルレイヤー「PLT_Bench_<幅>x<高>」を作り、基準線を描いてから各シナリオを直列に実行する。
// 計測と判定のみ。描画品質・合成には影響する最適化を含まない。
(function () {
  const ps = require("photoshop"), app = ps.app, $ = (id) => document.getElementById(id);
  const log = (t) => { if (window.Diag) Diag.line(t); const el = $("log"); if (el) { el.textContent += t + "\n"; el.scrollTop = el.scrollHeight; } };
  let stopFlag = false, running = false;
  const P = () => performance.now();

  function mkMsg(W, H, samples, baseWidthPx) { return { samples, baseWidthPx: baseWidthPx || 3.5, pressureValid: true, pressureEnabled: true, documentWidth: W, documentHeight: H }; }
  // 点列生成: 始点(x0,y0)→終点(x1,y1)に沿った波状曲線。amp=波の振幅(px)、waves=波数、press: "const"|"vary"
  function wave(x0, y0, x1, y1, amp, waves, n, press) {
    const out = [], L = Math.hypot(x1 - x0, y1 - y0) || 1, nx = -(y1 - y0) / L, ny = (x1 - x0) / L;
    for (let i = 0; i < n; i++) { const t = i / (n - 1), off = amp * Math.sin(t * waves * 2 * Math.PI);
      const p = press === "vary" ? 0.12 + 0.85 * Math.abs(Math.sin(t * Math.PI * 2)) : 0.6;
      out.push([x0 + (x1 - x0) * t + nx * off, y0 + (y1 - y0) * t + ny * off, p, Math.round(t * n * 4), 0, 0]); }
    return out;
  }
  function scenarios(W, H, heavy) {
    const m = Math.min(W, H), f = (v) => Math.round(v);
    const S = [
      { id: "short", desc: "短い線(短辺の3%)", n: 1, build: () => [wave(f(W * 0.45), f(H * 0.5), f(W * 0.45 + m * 0.03), f(H * 0.5 + m * 0.01), 0, 0, 20, "const")] },
      { id: "long", desc: "長い曲線(幅の60%・300サンプル)", n: 1, build: () => [wave(f(W * 0.2), f(H * 0.3), f(W * 0.8), f(H * 0.32), H * 0.06, 1.5, 300, "const")] },
      { id: "dense", desc: "サンプル数の多い線(同形状・3000サンプル)", n: 1, build: () => [wave(f(W * 0.2), f(H * 0.36), f(W * 0.8), f(H * 0.38), H * 0.06, 1.5, 3000, "const")] },
      { id: "pressure", desc: "筆圧変化を含む線(400サンプル)", n: 1, build: () => [wave(f(W * 0.2), f(H * 0.42), f(W * 0.8), f(H * 0.44), H * 0.05, 2, 400, "vary")] },
      { id: "cross", desc: "既存の基準線と交差する線", n: 1, build: () => [wave(f(W * 0.5), f(H * 0.2), f(W * 0.52), f(H * 0.8), W * 0.02, 1, 200, "vary")] },
      { id: "burst", desc: "連続25本（中サイズ・位置をずらして直列）", n: 25, build: () => { const a = []; for (let i = 0; i < 25; i++) { const y = H * (0.15 + 0.7 * (i / 24)); a.push(wave(f(W * (0.15 + 0.02 * (i % 5))), f(y), f(W * (0.15 + 0.02 * (i % 5)) + m * 0.2), f(y + m * 0.03), m * 0.01, 1, 60, i % 2 ? "vary" : "const")); } return a; } }
    ];
    if (heavy) S.push({ id: "diagonal", desc: "【重】大きな外接矩形の対角線(外接矩形がほぼドキュメント全体)", n: 1, build: () => [wave(f(W * 0.05), f(H * 0.05), f(W * 0.95), f(H * 0.95), 0, 0, 800, "vary")] });
    return S;
  }
  async function createLayer(doc, name) { let layer; await ps.core.executeAsModal(async () => { layer = await doc.createPixelLayer({ name }); }, { commandName: "PLT bench layer" }); return layer; }
  const baselineSpecs = (W, H) => { const f = Math.round; return [wave(f(W * 0.1), f(H * 0.5), f(W * 0.9), f(H * 0.5), 0, 0, 100, "const"), wave(f(W * 0.1), f(H * 0.55), f(W * 0.9), f(H * 0.6), H * 0.02, 2, 150, "const"), wave(f(W * 0.3), f(H * 0.1), f(W * 0.3), f(H * 0.9), 0, 0, 100, "const"), wave(f(W * 0.7), f(H * 0.1), f(W * 0.72), f(H * 0.9), W * 0.02, 1, 150, "vary"), wave(f(W * 0.1), f(H * 0.7), f(W * 0.9), f(H * 0.72), 0, 0, 100, "const")]; };

  async function runStroke(doc, layer, W, H, samples, id, tag, tiled) {
    const msg = mkMsg(W, H, samples); msg.strokeId = id;
    const useTiled = !!tiled && StrokeCommit.estimateCropPx(msg) > 1500000;   // 本番(0.8.0)と同じ判定: 大きな外接矩形はタイル経路
    const t0 = P(), r = useTiled ? await StrokeCommit.renderTiledAsync(msg) : StrokeCommit.render(msg), renderWallMs = P() - t0;
    if (!r.ok) return { ok: false, tag, errorCode: r.errorCode, message: r.message };
    const tA = P(); let c, err = null;
    const base = { docId: String(doc.id), layerId: layer.id, historyName: "PLT Bench " + tag + " " + id, skipSelectionCheck: true };
    try {
      if (r.tiled) { try { c = await PSCommit.appendTiled(Object.assign({ tiles: r.tiles, cropW: r.width, cropH: r.height }, base)); } catch (e1) { if (e1 && e1.errorCode === "TILE_READ_FAILED" && !e1.partialWrite) { c = await PSCommit.appendToLayer(Object.assign({ crop: StrokeCommit.assembleCrop(r), strategy: "auto" }, base)); c.tiledFallback = true; } else throw e1; } }
      else c = await PSCommit.appendToLayer(Object.assign({ crop: r, strategy: "auto" }, base));
    } catch (e) { err = e; }
    const appendWallMs = P() - tA;
    const pf = { docW: W, docH: H, queueWaitMs: 0, preValidateMs: 0, validateMs: 0, renderWallMs, appendWallMs, append: c && c.perf || (err && err.detail && err.detail.perf), stats: { samples: samples.length, points: r.stats.points, cropW: r.width, cropH: r.height, renderInnerMs: r.stats.renderMs } };
    pf.totalAtAckBuildMs = renderWallMs + appendWallMs; pf.otherMs = 0;
    const row = { tag, strokeId: id, ok: !err, samples: samples.length, cropW: r.width, cropH: r.height, tiled: !!r.tiled, tiledFallback: !!(c && c.tiledFallback), cropPx: r.width * r.height, bboxFraction: (r.width * r.height) / (W * H), renderMs: renderWallMs, appendMs: appendWallMs, perf: pf };
    if (c) { Object.assign(row, { writePath: c.writePath, directMatches: c.directMatchesSourceOver, maxA: c.readbackMaxAlphaDiff, maxC: c.readbackMaxColorDiff, layerId: c.layerId, histBefore: null }); row.histLen = c.historyAfter && c.historyAfter.length; }
    if (err) Object.assign(row, { errorCode: err.errorCode, stage: err.stage, message: String(err && err.message || err), writeState: err.writeState, restoredMatchesPre: err.restoredMatchesPre });
    return row;
  }
  async function readAlpha(layerId, region) {
    const got = await ps.core.executeAsModal(async () => PSCommit.readRegion(layerId, region), { commandName: "PLT bench read" });
    const a = new Uint8Array(region.width * region.height); for (let i = 0; i < a.length; i++) a[i] = got.rgba[i * 4 + 3]; return a;
  }

  async function run(opts) {
    const out = $("benchResult"); const say = (t) => { log(t); if (out) out.textContent += t + "\n"; };
    if (running) { say("ベンチ実行中です"); return; }
    if (!$("safeDoc3").checked) { say("「使い捨てドキュメントです」にチェックを入れてください"); return; }
    const doc = app.activeDocument; if (!doc) { say("ドキュメントがありません"); return; }
    running = true; stopFlag = false; if (out) out.textContent = "";
    const W = doc.width, H = doc.height, res0 = doc.resolution, layersBefore = doc.layers.length;
    const result = { tiledPath: !!opts.tiled, startedAt: new Date().toISOString(), doc: { W, H, res: res0, mode: String(doc.mode), bits: String(doc.bitsPerChannel) }, heavy: !!opts.heavy, scenarios: [], pass: null, fails: [] };
    say("=== 性能ベンチ " + W + "x" + H + " (" + res0 + "ppi) " + (opts.heavy ? "【重いシナリオ含む】" : "") + " ===");
    try {
      const layer = await createLayer(doc, "PLT_Bench_" + W + "x" + H); const layersAfterCreate = doc.layers.length; let sid = 0;
      // 基準線（既存ピクセル）: 本番と同じ経路で追記。保持確認のため、この範囲を最後に読み戻す。
      const base = [], bRows = [];
      for (const smp of baselineSpecs(W, H)) { const row = await runStroke(doc, layer, W, H, smp, ++sid, "baseline", opts.tiled); bRows.push(row); if (!row.ok) { result.fails.push("基準線の書き込み失敗 " + row.errorCode); break; } const m = mkMsg(W, H, smp); m.strokeId = sid; const rr = StrokeCommit.render(m); base.push({ left: rr.left, top: rr.top, width: rr.width, height: rr.height }); }
      result.baseline = bRows.map((r) => ({ ok: r.ok, cropPx: r.cropPx, appendMs: r.appendMs, maxA: r.maxA, maxC: r.maxC }));
      let bb = null; if (base.length) { const L = Math.min(...base.map((b) => b.left)), T = Math.min(...base.map((b) => b.top)), R = Math.max(...base.map((b) => b.left + b.width)), B = Math.max(...base.map((b) => b.top + b.height)); bb = { left: L, top: T, width: R - L, height: B - T }; }
      let baseAlpha = null; if (bb && !result.fails.length) { say("基準線の範囲 " + bb.width + "x" + bb.height + " を保存(保持確認用)"); baseAlpha = await readAlpha(layer.id, bb); }
      for (const sc of (result.fails.length ? [] : scenarios(W, H, opts.heavy))) {
        if (stopFlag) { say("中止しました"); break; }
        const strokes = sc.build(), rows = [], t0 = P();
        for (const smp of strokes) { if (stopFlag) break; const row = await runStroke(doc, layer, W, H, smp, ++sid, sc.id, opts.tiled); rows.push(row); if (!row.ok) { result.fails.push(sc.id + ": " + row.errorCode + " " + row.message); break; } }
        const flat = rows.map((r) => PerfStats.flatten(r.perf)).filter(Boolean), ap = rows.filter((r) => r.ok);
        const sm = (k) => PerfStats.summarize(flat.map((f) => f[k]));
        const sc2 = { id: sc.id, desc: sc.desc, strokes: rows.length, applied: ap.length, wallMs: P() - t0, samples: rows.map((r) => r.samples), cropPx: rows.map((r) => r.cropPx), bboxFraction: rows.map((r) => +r.bboxFraction.toFixed(4)), totalMs: sm("total"), stages: {}, maxA: Math.max(0, ...ap.map((r) => r.maxA || 0)), maxC: Math.max(0, ...ap.map((r) => r.maxC || 0)), writePaths: [...new Set(ap.map((r) => r.writePath))], rows: rows.map((r) => ({ ok: r.ok, layerId: r.layerId, strokeId: r.strokeId, errorCode: r.errorCode, message: r.message, writeState: r.writeState, restoredMatchesPre: r.restoredMatchesPre, histLen: r.histLen, flat: PerfStats.flatten(r.perf) })) };
        for (const k of PerfStats.MAIN) sc2.stages[k] = sm(k);
        result.scenarios.push(sc2);
        const t = sc2.totalMs; say("[" + sc.id + "] " + sc.desc + ": " + ap.length + "/" + rows.length + "本成功 | total 中央値" + (t ? Math.round(t.median) : "-") + "ms 最大" + (t ? Math.round(t.max) : "-") + "ms | 外接矩形 最大" + Math.max(0, ...sc2.cropPx).toLocaleString() + "px(" + (100 * Math.max(0, ...sc2.bboxFraction)).toFixed(1) + "%) | maxA=" + sc2.maxA + " maxC=" + sc2.maxC + " path=" + sc2.writePaths.join(","));
        if (t) { const st = sc2.stages, md = (k) => st[k] ? Math.round(st[k].median) : "-"; say("   内訳中央値(ms): raster " + md("rasterize") + " / modal入 " + md("modalEnter") + " / suspend " + md("suspend") + " / 既存読込 " + md("readExisting") + " / 合成計算 " + md("compositeCalc") + " / put " + md("putComposite") + " / 読戻し " + md("readbackComposite") + " / 差分 " + md("diff") + " / verify " + md("verify") + " / resume " + md("resume") + " / modal出 " + md("modalExit")); }
        try { Diag.event("bench-scenario", { doc: result.doc, id: sc.id, summary: sc2 }); } catch (e) { /* 診断のみ */ }
      }
      // 合格判定
      const allRows = result.scenarios.flatMap((s) => s.rows), nApplied = allRows.filter((r) => r.ok).length;
      result.checks = { allApplied: result.fails.length === 0 && nApplied === allRows.length, layerIdSame: [...bRows, ...result.scenarios.flatMap((s) => s.rows)].every((r) => r.layerId === undefined || r.layerId === layer.id) && allRows.every((r) => !r.ok || true), layerCountUnchanged: doc.layers.length === layersAfterCreate && layersAfterCreate === layersBefore + 1, docUnchanged: doc.width === W && doc.height === H && doc.resolution === res0, readbackDiffZero: result.scenarios.every((s) => s.maxA === 0 && s.maxC === 0), historyOneStepPerStroke: null, baselinePreserved: null };
      if (baseAlpha) { const now = await readAlpha(layer.id, bb); let drop = 0, bad = 0; for (let i = 0; i < baseAlpha.length; i++) { const d = baseAlpha[i] - now[i]; if (d > 0) { bad++; drop = Math.max(drop, d); } } result.checks.baselinePreserved = bad === 0; result.baselineCheck = { badPixels: bad, maxDrop: drop }; }
      const hl = allRows.map((r) => r.histLen).filter((x) => typeof x === "number"); result.checks.historyOneStepPerStroke = hl.length > 1 ? hl.every((v, i) => i === 0 || v - hl[i - 1] === 1) : null;
      result.pass = Object.values(result.checks).every((v) => v === true || v === null) && !stopFlag;
      say("--- 判定 --- " + JSON.stringify(result.checks)); say(result.pass ? "★ ベンチ判定: 合格（この解像度。時間は上の表を比較）" : "✖ ベンチ判定: 未合格/中断あり → 診断レポートを保存して共有してください" + (result.fails.length ? "（" + result.fails.join(" | ") + "）" : ""));
    } catch (e) { say("ベンチ例外: " + (e && e.message || e)); result.fails.push("例外: " + (e && e.message || e)); if (window.Diag) Diag.error(e.errorCode || "BENCH_EXC", e.stage || "bench", String(e && e.message || e)); }
    result.finishedAt = new Date().toISOString(); try { Diag.event("bench-result", result); window.Bench.last = result; } catch (e) { /* 診断のみ */ } running = false;
  }
  window.Bench = { run, stop: () => { stopFlag = true; }, scenarios, wave, mkMsg, last: null };
  const hook = (id, f) => { const el = $(id); if (el) el.addEventListener("click", f); };
  hook("btnBench", () => run({ heavy: false })); hook("btnBenchHeavy", () => run({ heavy: true })); hook("btnBenchTiled", () => run({ heavy: true, tiled: true })); hook("btnBenchStop", () => window.Bench.stop());
})();
