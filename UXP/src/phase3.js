// Phase 3 PoC: Native Helper との WebSocket IPC・ドキュメント情報の読み取り・(3D)確定ストロークの新規ピクセルレイヤー書き込み。
(function () {
  "use strict";
  const PROTOCOL = 1, URL_ = "ws://localhost:47321";
  const ps = require("photoshop"), app = ps.app, core = ps.core, action = ps.action;
  let sessionId = null, linkState = "idle", tokenValue = "", hasToken = false, strokes = 0, calValid = false, calId = null, applied = 0, failed = 0, lastStroke = "-", queueLen = 0, chain = Promise.resolve(); const doneAcks = new Map(), inflight = new Set(); let target = null, targetTimer = null; let lastDocKey = null, pingSeq = 0, pending = {};
  const $ = (id) => document.getElementById(id);
  function log(m) { if (window.Diag) Diag.line(m); const e = $("log"); e.textContent += new Date().toISOString().slice(11, 23) + " " + m + "\n"; e.scrollTop = e.scrollHeight; }
  function setSt() {
    try { window.UI && UI.render(); } catch (e) { /* 表示のみ */ }
    $("stConn").textContent = "接続: " + (link.isOpen() ? "connected (session " + sessionId + ")" : "disconnected(" + linkState + ")");
    $("stCal").textContent = "校正: " + (calValid ? "校正済み" : "未校正/無効"); $("stStroke").textContent = "受信" + strokes + " / 確定(applied) " + applied + " / 失敗 " + failed + " / 待ち " + queueLen + "  最後: " + lastStroke;
  }
  function send(o) { return link.send(o); }

  // ---- ドキュメント情報（DOMで文書化済みの値のみ: id/name/width/height/resolution/mode）----
  function docInfo() {
    const d = app.activeDocument; if (!d) return null;
    return { documentId: String(d.id), name: String(d.name), width: Number(d.width), height: Number(d.height), resolution: Number(d.resolution), colorMode: String(d.mode), bitsPerChannel: String(d.bitsPerChannel) };
  }
  function pushDoc(force) {
    const i = docInfo(); const key = i ? [i.documentId, i.width, i.height, i.resolution].join("|") : "none";
    if (!force && key === lastDocKey) return; lastDocKey = key;
    if (!i) { $("stDoc").textContent = "ドキュメント: なし"; send({ type: "noDocument", sessionId }); return; }
    $("stDoc").textContent = "ドキュメント: " + i.name + " " + i.width + "x" + i.height + "px " + i.resolution + "ppi " + i.colorMode + " " + i.bitsPerChannel;
    send(Object.assign({ type: "docInfo", protocolVersion: PROTOCOL, sessionId }, i));
  }

  // ---- ビュー情報の探索（公式ドキュメントで確認できた値のみ型を確認。batchPlayのプロパティ名は候補で、結果をログに残す）----
  const VIEW_CANDIDATES = ["zoom", "viewTransform", "rulerOriginH", "rulerOriginV", "canvasRotation", "cursorInfo", "screenMode"];
  async function probeBatchPlay(prop) {
    try {
      const r = await action.batchPlay([{ _obj: "get", _target: [{ _property: prop }, { _ref: "document", _enum: "ordinal", _value: "targetEnum" }] }], {});
      return { ok: true, value: JSON.stringify(r[0]).slice(0, 400) };
    } catch (e) { return { ok: false, value: String(e && e.message || e) }; }
  }
  async function probeView(quiet) {
    const d = app.activeDocument; if (!d) { log("probe: ドキュメントなし"); return ""; }
    if (!quiet) { log("DOM: typeof doc.zoom=" + typeof d.zoom + " (公式: Document.zoom は 25.1〜。24.7.2では未定義の見込み)"); log("DOM: host=" + (require("uxp").host.version || "?")); }
    const parts = [];
    for (const p of VIEW_CANDIDATES) { const r = await probeBatchPlay(p); if (!quiet) log("batchPlay get " + p + ": " + (r.ok ? "OK " : "NG ") + r.value); if (r.ok) parts.push(p + "=" + r.value); }
    if (typeof d.zoom !== "undefined") parts.push("domzoom=" + d.zoom);
    return parts.join(";");
  }
  function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16); }
  let viewBusy2 = false, viewHashLast = null;
  async function viewStateTick() {   // 旧方式(ハッシュ)。自動追従が使えない場合の手動校正の無効化検知用
    if (viewBusy2 || !sessionId) return; viewBusy2 = true;
    try { const s = await probeView(true); if (s) { const h = hash(s); if (h !== viewHashLast) { viewHashLast = h; send({ type: "viewState", sessionId, hash: h }); } } } catch (e) { /* 失敗は無視 */ } viewBusy2 = false;
  }

  // ---- ビュー行列（ズーム・パンへの自動追従）----
  // batchPlay get viewTransform（ビュー→docの6要素行列。24.7.2の診断値 zoom=0.25 / 倍率4 に基づく）と zoom（比率）を読み、変化時と約1.5秒ごとにHelperへ送る。
  // 読めない場合は ok:false を通知（Helperは手動校正のみで動作）。
  const { findMatrix, findNumberByKey, shapeOf, matInv } = window.ViewParse;
  let viewBusy = false, viewKey = "", viewSentAt = 0, viewZoom = NaN, viewFail = 0, viewOk = false, viewProbeInfo = null, viewSamples = {}, routeLog = [];
  async function getProp(prop) { const r = await action.batchPlay([{ _obj: "get", _target: [{ _property: prop }, { _ref: "document", _enum: "ordinal", _value: "targetEnum" }] }], {}); return r && r[0]; }
  async function viewTick(force) {
    if (viewBusy || !link.isOpen()) return; viewBusy = true;
    try {
      const d = app.activeDocument; if (!d) { viewKey = ""; viewOk = false; return; } const docId = String(d.id);
      const vt = await getProp("viewTransform"); const arr = findMatrix(vt, 0, false); const now = Date.now();
      if (!viewProbeInfo || force) viewProbeInfo = { viewTransformShape: shapeOf(vt, 0) };
      if (!arr) { viewFail++; viewOk = false; if (viewFail >= 3 && now - viewSentAt > 3000) { viewSentAt = now; send({ type: "viewMatrix", sessionId, documentId: docId, ok: false, reason: "viewTransformから行列を取得できません" }); } return; }
      viewFail = 0; let m = { a: arr[0], b: arr[1], c: arr[2], d: arr[3], e: arr[4], f: arr[5] };
      const key = docId + "|" + arr.map((x) => x.toFixed(5)).join(",");
      if (key !== viewKey || !Number.isFinite(viewZoom)) { try { const z = await getProp("zoom"); viewZoom = findNumberByKey(z, /zoom/i, 0); viewProbeInfo.zoomShape = shapeOf(z, 0); viewProbeInfo.zoomPct = viewZoom; } catch (e) { viewZoom = NaN; viewProbeInfo.zoomErr = String(e && e.message || e); } }
      // 行列は加工せずに送る（viewTransform は view→doc。向き/倍率の検証と逆変換はHelperで行う）。zoomは24.7.2では比率(0.25=25%)で返る
      const sc = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)), inv = matInv(m); viewProbeInfo.matrixScale = sc; viewProbeInfo.inverse = inv ? [inv.a, inv.b, inv.c, inv.d, inv.e, inv.f] : null; viewProbeInfo.scaleTimesZoom = Number.isFinite(viewZoom) ? sc * viewZoom : null;
      if (key !== viewKey && Number.isFinite(viewZoom)) { const zk = String(Math.round(viewZoom * 10000) / 10000); viewSamples[zk] = { zoom: viewZoom, viewTransform: arr, matrixScale: sc, inverse: viewProbeInfo.inverse, screenPxPerDocPx: sc ? 1 / sc : null, docSize: [Number(d.width), Number(d.height)], at: new Date().toISOString() }; const ks = Object.keys(viewSamples); if (ks.length > 16) delete viewSamples[ks[0]]; }
      viewProbeInfo.raw = arr; if (key !== viewKey) { try { viewProbeInfo.rawJson = JSON.stringify(vt).slice(0, 700); } catch (e) { /* */ } } viewOk = true; if (force || key !== viewKey || now - viewSentAt > 200) { viewKey = key; viewSentAt = now; send({ type: "viewMatrix", sessionId, documentId: docId, ok: true, a: m.a, b: m.b, c: m.c, d: m.d, e: m.e, f: m.f, zoom: Number.isFinite(viewZoom) ? viewZoom : undefined }); }
    } catch (e) { viewFail++; if (viewFail === 1) log("viewTransform取得エラー: " + (e && e.message || e)); }
    finally { viewBusy = false; }
  }

  // ---- 描画先（選択レイヤー）の固定と監視 ----
  let geoLog = [], geoChildren = "";   // 診断: 座標変換の全成分（ストロークごと）とPhotoshopの子ウィンドウ一覧
  let hasUiControl = false, helperState = null;   // Helperが uiControl 機能(パネルからの操作)に対応しているか／Helperの実状態
  const useSelectedUI = () => $("chkSelected").checked;
  let modeStrategy = "auto";   // モード開始時に固定した追記方式（S3本体ではdirect単独は使わない: S1実機でdirectは期待合成と不一致のため）
  const effStrategy = () => { const v = $("optStrategy").value; return v === "composite" ? "composite" : "auto"; };
  let modeKind = null;   // モード開始時に固定した出力先種別（"selected-layer"|"new-layer"|null=モード外）。モード中にチェックを変えても反映しない（誤った先への書き込み防止）
  const useSelected = () => (modeKind ? modeKind === "selected-layer" : useSelectedUI());
  function stopTargetMonitor() { target = null; if (targetTimer) { clearInterval(targetTimer); targetTimer = null; } setSt(); }
  function onModeRequest(m) {
    const reply = (o) => send(Object.assign({ type: "modeReady", sessionId, requestId: m.requestId }, o));
    stopTargetMonitor(); modeKind = null;
    if (m.inputMode === "path") { reply({ ok: true, targetMode: "path" }); log("モード開始: パスモード（ピクセルは描かない）"); return; }
    if (!useSelectedUI()) { modeKind = "new-layer"; window.S3 && S3.onModeStart(null, "new-layer"); reply({ ok: true, targetMode: "new-layer" }); log("モード開始: 出力先=新規レイヤー(ストローク毎)"); return; }
    const r = LayerTarget.inspectSelected();
    if (!r.ok) { log("モード開始拒否 [" + r.code + "] " + r.reason); window.S3 && S3.onReject(r.code, r.reason); window.UI && UI.notice(advice(r.code), "warn"); reply({ ok: false, targetMode: "selected-layer", errorCode: r.code, reason: r.reason }); return; }
    target = { docId: r.docId, layerId: r.info.layerId, layerName: r.info.layerName, info: r.info };
    modeStrategy = effStrategy(); if ($("optStrategy").value === "direct") log("追記方式 direct は選択レイヤー追記では使用しません → auto で動作します"); log("追記方式（モード開始時に固定）: " + modeStrategy);
    modeKind = "selected-layer"; window.S3 && S3.onModeStart(target, "selected-layer"); chain = chain.then(() => window.S3 && S3.captureBaseline()).catch((e) => log("基準線取得失敗: " + (e && e.message || e)));
    Diag.event("target-fixed", { docId: r.docId, layerId: r.info.layerId, kind: r.info.kind });
    log("描画先を固定: doc=" + target.docId + " layer=" + target.layerName + "(id " + target.layerId + ") " + JSON.stringify(r.info));
    reply({ ok: true, targetMode: "selected-layer", layerId: target.layerId, layerName: target.layerName });
    setSt();
    targetTimer = setInterval(() => {   // 選択変更/削除/ロック/ドキュメント切替を監視。誤った先へは書かず、停止を要求
      if (!target) return; tools.check(false); if (!ToolRoute.captures(tools.toolId)) return;   // 他ツール使用中はレイヤー選択の変更を許し、ブラシへ戻った時点で確認する
      let c; try { c = LayerTarget.recheck(target); } catch (e) { c = { ok: false, code: "TARGET_LAYER_CHANGED", reason: String(e && e.message || e) }; }
      if (!c.ok) { log("描画先の異常を検知 [" + c.code + "] " + c.reason + " → Helperへ停止要求"); send({ type: "targetLost", sessionId, errorCode: c.code, reason: c.reason }); window.S3 && S3.onTargetLost(c.code, c.reason); window.UI && UI.notice("描画先が変わったため、描画モードを停止しました。" + advice(c.code), "warn"); stopTargetMonitor(); }
    }, 500);
  }

  // ---- ストローク確定（3D）: 受信 → 検証 → Phase1 strokeEngine → 新規ピクセルレイヤー → ACK ----
  const MAX_QUEUE = 30;   // 長い確定処理(大きなストローク)中に描き続けても取りこぼさないよう余裕を持たせる（各ストロークはサンプルのみ保持・描画は確定時）
  const TILED_MIN_PX = 1500000;   // 外接矩形がこれを超えるストロークはタイル単位で処理（小さなストロークは従来経路のまま）
  // 選択レイヤーへの追記: 大きなストロークはタイル経路。タイルの既存ピクセルを読めない場合は、何も書かずに従来の全面経路へフォールバックする
  async function commitSelected(r, name) {
    const base = { docId: target.docId, layerId: target.layerId, historyName: name };
    if (r.tiled) {
      try { return await PSCommit.appendTiled(Object.assign({ tiles: r.tiles, cropW: r.width, cropH: r.height }, base)); }
      catch (e) { if (!(e && e.errorCode === "TILE_READ_FAILED" && !e.partialWrite)) throw e; log("タイル読込不可 → 従来の全面経路で処理します: " + e.message); }
      const c = await PSCommit.appendToLayer(Object.assign({ crop: StrokeCommit.assembleCrop(r), strategy: modeStrategy }, base)); c.tiledFallback = true; return c;
    }
    return PSCommit.appendToLayer(Object.assign({ crop: r, strategy: modeStrategy }, base));
  }
  function sendAck(a) { if (!send(Object.assign({ type: "strokeAck", sessionId }, a, { perf: undefined })))   // 詳細perfはHelperへは送らない（診断レポートのみ）
    log("ACK送信不可（接続断）strokeId=" + a.strokeId + " applied=" + a.applied + "（二重実行防止のため結果を保持）"); }
  function onStrokeEnd(m) {
    strokes++; m._tWs = performance.now(); m._settings = (window.UI && ((UI.sync && UI.sync.engineFor(m.settingsRev)) || UI.engineSettings())) || null;   // このストロークに紐づく設定リビジョン(settingsRev)の設定。未知なら現在値
      // WS受信時刻（キュー待ち計測用）
    if (m.sessionId !== sessionId) { log("古いsessionIdのstrokeを無視"); return; }
    if (window.PathUI && PathUI.mode === "path" && helperState && helperState.inputMode === "path") { sendAck({ strokeId: m.strokeId, applied: false, errorCode: "PATH_MODE", stage: "mode", message: "パスモード中のため描きません" }); return; }
    if (window.PathUI && PathUI.freePs && PathUI.freePs()) { sendAck({ strokeId: m.strokeId, applied: false, errorCode: "PS_BRUSH_MODE", stage: "mode", message: "Photoshopブラシのフリーハンド中はPLTでは描きません" }); return; }
    const key = m.sessionId + ":" + m.strokeId;
    if (doneAcks.has(key)) { log("重複stroke #" + m.strokeId + " → 既存結果を返す（二重書き込みなし）"); sendAck(Object.assign({}, doneAcks.get(key), { duplicate: true })); return; }
    if (inflight.has(key)) { log("処理中のstroke #" + m.strokeId + " の重複受信を無視"); return; }
    if (queueLen >= MAX_QUEUE) { const a = { strokeId: m.strokeId, applied: false, errorCode: "BUSY", stage: "queue", message: "確定待ちが" + MAX_QUEUE + "件を超えたため拒否" }; failed++; log("BUSY: stroke #" + m.strokeId + " 拒否"); sendAck(a); setSt(); return; }
    inflight.add(key); queueLen++; setSt();
    chain = chain.then(() => commitOne(m, key)).catch((e) => log("commit chain error: " + (e && e.message || e))).then(() => { queueLen--; inflight.delete(key); setSt(); });
  }
  async function commitOne(m, key) {
    const tRecv = performance.now(); let ack; const pf = { queueWaitMs: m._tWs != null ? tRecv - m._tWs : null };
    try {
      const di = docInfo(); pf.docW = di && di.width; pf.docH = di && di.height;
      const ctx = { sessionId, docId: di && di.documentId, docW: di && di.width, docH: di && di.height, docMode: di && di.colorMode, docBits: di && di.bitsPerChannel, calibrationId: calId };
      pf.preValidateMs = performance.now() - tRecv; const tV = performance.now(); const v = StrokeCommit.validate(m, ctx); pf.validateMs = performance.now() - tV;
      if (!v.ok) { ack = { strokeId: m.strokeId, applied: false, documentMatches: !!(di && String(di.documentId) === String(m.documentId)), errorCode: v.errorCode, stage: v.stage, message: v.message }; }
      else {
        if (v.warn && v.warn.length) log("警告: " + v.warn.join(" / "));
        if (m._settings && m._settings.stamp && window.BrushUI) await BrushUI.ensure(m._settings.stamp.tipId);
        const tRn = performance.now(); const tiledWanted = useSelected() && !!target && (!!(m._settings && m._settings.stamp) || StrokeCommit.estimateCropPx(m, m._settings) > TILED_MIN_PX); const r = tiledWanted ? await StrokeCommit.renderTiledAsync(m, m._settings) : StrokeCommit.render(m, m._settings); pf.renderWallMs = performance.now() - tRn;
        if (!r.ok) ack = { strokeId: m.strokeId, applied: false, documentMatches: true, errorCode: r.errorCode, stage: r.stage, message: r.message };
        else {
          const name = "PLT Stroke " + String(m.strokeId).padStart(4, "0");
          log("stroke #" + m.strokeId + " samples=" + r.stats.samples + " points=" + r.stats.points + " docBounds=(" + r.left + "," + r.top + ")+" + r.width + "x" + r.height + " contentBounds=" + JSON.stringify(r.stats.contentBounds) + " render=" + r.stats.renderMs + "ms settings=" + JSON.stringify(r.stats.settings));
          if (useSelected()) {
            if (!target) throw Object.assign(new Error("描画先レイヤーが固定されていません（独自線画モードを開始し直してください）。"), { errorCode: "NO_TARGET", stage: "target" });
            window.S3 && S3.beforeWrite && S3.beforeWrite(m.strokeId); const tAp = performance.now(); const c = await commitSelected(r, name); window.S3 && S3.afterWrite && S3.afterWrite(c); pf.appendWallMs = performance.now() - tAp; pf.append = c.perf; pf.stats = { samples: r.stats.samples, points: r.stats.points, cropW: r.width, cropH: r.height, stamp: r.stats.stamp, renderInnerMs: r.stats.renderMs };
            const totalMs = Math.round(performance.now() - tRecv);
            ack = { strokeId: m.strokeId, applied: true, documentMatches: true, targetMode: "selected-layer", replace: false, tiled: !!c.tiled, tileCount: c.tileCount, tiledFallback: !!c.tiledFallback, strategyRequested: modeStrategy, writePath: c.writePath, writeState: c.writeState, compositeCorrectionUsed: !!c.compositeCorrectionUsed, directSkipped: !!c.directSkipped, directMatchesSourceOver: c.directMatchesSourceOver, layerId: c.layerId, layerName: c.layerName, pixelBounds: { left: r.left, top: r.top, right: r.left + r.width, bottom: r.top + r.height }, contentBounds: r.stats.contentBounds, layerBoundsBefore: c.layerBoundsBefore, layerBoundsAfter: c.layerBoundsAfter, rasterizeMs: r.stats.renderMs, readBeforeMs: c.timings.readBeforeMs, putDirectMs: c.timings.putDirectMs, putCompositeMs: c.timings.putCompositeMs, readbackMaxAlphaDiff: c.readbackMaxAlphaDiff, readbackMaxColorDiff: c.readbackMaxColorDiff, totalMs };
            log("確定(選択レイヤー追記) #" + m.strokeId + " layer=" + c.layerName + "(id " + c.layerId + ") path=" + c.writePath + " directOK=" + c.directMatchesSourceOver + " direct{" + JSON.stringify(c.directDiff) + "} composite{" + JSON.stringify(c.compositeDiff) + "} maxA=" + c.readbackMaxAlphaDiff + " maxC=" + c.readbackMaxColorDiff + " layerBounds " + JSON.stringify(c.layerBoundsBefore) + "→" + JSON.stringify(c.layerBoundsAfter) + " 内容bbox=" + JSON.stringify(r.stats.contentBounds) + " profile=" + c.profile + " total=" + totalMs + "ms timings=" + JSON.stringify(c.timings));
          } else {
          const c = await PSCommit.commitStroke({ docId: m.documentId, layerName: name, crop: r, verify: VERIFY_READBACK, historyName: "PS Lineart " + name });
          const totalMs = Math.round(performance.now() - tRecv);
          ack = { strokeId: m.strokeId, applied: true, documentMatches: true, layerId: c.layerId, layerName: c.layerName, pixelBounds: { left: r.left, top: r.top, right: r.left + r.width, bottom: r.top + r.height }, layerBounds: c.layerBounds, rasterizeMs: r.stats.renderMs, createLayerMs: c.timings.createLayerMs, putPixelsMs: c.timings.putPixelsMs, readbackMs: c.timings.readbackMs, readbackMaxAlphaDiff: c.readbackMaxAlphaDiff, totalMs };
          log("確定 #" + m.strokeId + " layer=" + c.layerName + "(id " + c.layerId + ") layerBounds=" + JSON.stringify(c.layerBounds) + " total=" + totalMs + "ms (render " + r.stats.renderMs + " / create " + c.timings.createLayerMs + " / put " + c.timings.putPixelsMs + " / readback " + c.timings.readbackMs + ") maxAlphaDiff=" + c.readbackMaxAlphaDiff + (totalMs > 500 ? "  ※500ms超" : totalMs > 250 ? "  ※250ms超" : totalMs > 100 ? "  ※100ms超" : ""));
          }
        }
      }
    } catch (e) {
      ack = { strokeId: m.strokeId, applied: false, documentMatches: false, errorCode: e.errorCode || "EXCEPTION", stage: e.stage || "commit", message: String(e && e.message || e), rolledBack: !!(e && e.detail && e.detail.rolledBack), writeState: e && e.writeState, restoredMatchesPre: e && e.restoredMatchesPre, partialWrite: !!(e && e.partialWrite), strategyRequested: e && e.detail && e.detail.strategyRequested, writePath: e && e.detail && e.detail.writePath, directMatchesSourceOver: e && e.detail && e.detail.directMatchesSourceOver, directDiff: e && e.detail && e.detail.directDiff, compositeDiff: e && e.detail && e.detail.compositeDiff, restoreCheck: e && e.detail && e.detail.restoreCheck };
      if (ack.partialWrite) { log("★ 部分書き込みの疑い #" + m.strokeId + " writeState=" + ack.writeState + " restoredMatchesPre=" + ack.restoredMatchesPre + " → 安全のため描画モードを停止します"); window.S3 && S3.onTargetLost("PARTIAL_WRITE", ack.message); send({ type: "targetLost", sessionId, errorCode: "PARTIAL_WRITE", reason: "部分書き込みの疑い: " + ack.message }); stopTargetMonitor(); }
      if (/^(TARGET_LAYER_CHANGED|LAYER_LOCKED|LAYER_NOT_PIXEL|LAYER_IS_BACKGROUND|NO_LAYER_SELECTED|MULTIPLE_LAYERS|NO_TARGET)$/.test(ack.errorCode)) { window.S3 && S3.onTargetLost(ack.errorCode, ack.message); send({ type: "targetLost", sessionId, errorCode: ack.errorCode, reason: ack.message }); stopTargetMonitor(); }
      log("確定失敗 #" + m.strokeId + " [" + ack.errorCode + "/" + ack.stage + "] " + ack.message);
    }
    { const known = (pf.preValidateMs || 0) + (pf.validateMs || 0) + (pf.renderWallMs || 0) + (pf.appendWallMs || 0); pf.totalAtAckBuildMs = performance.now() - tRecv; pf.legacyTotalMs = ack.totalMs;   // 既存のackのtotalMs(丸め済み・ack組み立て直前)との比較用
      pf.otherMs = pf.totalAtAckBuildMs - known; ack.perf = pf; }   // 段階の合計と全体の差=otherMs（計測漏れ/二重計測の検出用）
    if (ack.applied) applied++; else { failed++; log("NG ACK #" + m.strokeId + " " + ack.errorCode + ": " + ack.message); }
    if (!ack.applied) { ack.advice = advice(ack.errorCode); window.UI && UI.notice("ストロークの確定に失敗しました。" + ack.advice, "error"); }
    lastStroke = "#" + m.strokeId + (ack.applied ? " OK " + ack.layerName + (ack.writePath === "composite" ? " [合成補正を使用]" : ack.writePath === "direct" ? " [replace:false直書き]" : "") : " NG " + ack.errorCode + " — " + advice(ack.errorCode));
    try { Diag.stroke({ msg: Diag.summarizeStrokeMsg(m), ack: Object.assign({}, ack), targetMode: useSelected() ? "selected-layer" : "new-layer" }); if (!ack.applied) Diag.error(ack.errorCode, ack.stage, ack.message, { strokeId: m.strokeId }); } catch (e) { /* 診断は処理を妨げない */ }
    try { window.S3 && S3.onStroke(Diag.summarizeStrokeMsg(m), ack); } catch (e) { /* 表示のみ */ }
    doneAcks.set(key, ack); if (doneAcks.size > 200) doneAcks.delete(doneAcks.keys().next().value);
    { const tS = performance.now(); sendAck(ack); pf.ackSendMs = performance.now() - tS; pf.postAckBuildMs = tS - tRecv - pf.totalAtAckBuildMs; pf.e2eMs = (pf.queueWaitMs || 0) + (performance.now() - tRecv); }   // ack本体には ackSendMs/e2eMs は含まれない（診断のみ）
  }
  const advice = (code) => UIModel.advice(code);   // 利用者向けの案内（エラーコード→やること。通常画面には内部コードを出さない）
  const VERIFY_READBACK = true;   // デバッグ: 書き込み後に読み戻してアルファ最大差を検証（性能計測時は false）

  // ---- 接続: 自動接続・再接続。接続コードは初回ペアリング後に保存され、以後は入力不要 ----
  let helperVer = "";
  function onHelperMessage(m) {
    if (m.type === "pong") { const p = pending[m.seq]; if (p) { p(performance.now()); delete pending[m.seq]; } }
    else if (m.type === "helperState") { helperState = m; if (m.route && (!routeLog.length || routeLog[routeLog.length - 1].route !== m.route)) { routeLog.push({ at: new Date().toISOString(), route: m.route }); if (routeLog.length > 40) routeLog.shift(); } window.UI && UI.onHelperState(m); }
    else if (m.type === "pathPen") { window.PathUI && PathUI.onPen(m); return; }
    else if (m.type === "pathMods") { window.PathUI && PathUI.onMods(m); return; }
    else if (m.type === "pathConfirm") { window.PathUI && PathUI.confirmLine(); return; }
    else if (m.type === "pathShortcutFailed") { window.PathUI && PathUI.onShortcutFailed(); return; }
    else if (m.type === "calibration") { calValid = !!m.valid; calId = m.valid ? (m.calibrationId || null) : null; log("calibration valid=" + m.valid + " id=" + (m.calibrationId || "-") + " kind=" + (m.kind || "-")); }
    else if (m.type === "geoDump") { geoChildren = String(m.children || "").slice(0, 3000); }
    else if (m.type === "strokeEnd") { try { if (m.geo) { geoLog.push({ strokeId: m.strokeId, geo: m.geo }); if (geoLog.length > 8) geoLog.shift(); } } catch (e) { /* */ } onStrokeEnd(m); }
    else if (m.type === "modeRequest") onModeRequest(m);
    else if (m.type === "modeStop") { log("modeStop: 確定待ちのストロークを処理してから描画先を解除"); window.S3 && S3.onModeStop(); chain = chain.then(async () => { stopTargetMonitor(); try { window.S3 && await S3.checkBaseline(); } catch (e) { /* 表示のみ */ } }).catch(() => {}).then(() => { send({ type: "modeStopped", sessionId }); }); }   // 直前のストロークを確定し終えてから描画先を解除し、Helperへ通知（Helperはそれまで stopping）
    else if (m.type === "strokeCancel") { log("strokeCancel reason=" + m.reason); window.S3 && S3.onCancel(m.reason); }
    else if (m.type === "error") log("helper error: " + m.msg);
    else log("recv " + m.type);
    setSt();
  }
  // 入力の振り分け（ブラシツール以外はPhotoshopへ通す）
  const tools = ToolRoute.create({ app, action, send: (m) => !!sessionId && send(Object.assign({ sessionId }, m)) });
  tools.start();
  const link = PLTLink.create({
    WebSocketCtor: typeof WebSocket !== "undefined" ? WebSocket : null, url: URL_, protocol: PROTOCOL, version: window.PLTVersion, log, getToken: () => tokenValue,
    onState: (st) => { linkState = st; if (st === "authFailed") { window.UI && UI.notice("接続コードが一致しません。タスクトレイのHelperアイコン →「接続コードをコピー」で取得し、入力し直してください。", "error"); } setSt(); },
    onConnected: (m) => {
      sessionId = m.sessionId; helloAck = m; hasUiControl = Array.isArray(m.features) && m.features.includes("cmd"); helperVer = m.helperVersion || ""; log("[token認証成功] helloAck protocol=" + m.protocolVersion + " session=" + sessionId + " helper=" + helperVer + " features=" + (m.features || []).join(","));
      if (!hasToken || tokenSaved !== tokenValue) { tokenSaved = tokenValue; hasToken = true; PLTSettings.saveToken(tokenValue).catch(() => {}); }
      window.UI && UI.onConnected(hasUiControl); window.PathUI && PathUI.onConnected(); tools.check(true); lastDocKey = null; pushDoc(true); viewTick(true); viewStateTick();
    },
    onDisconnected: (was) => { sessionId = null; calValid = false; calId = null; helperState = null; hasUiControl = false; window.PathUI && PathUI.onDisconnected(); if (was && window.UI) UI.notice("Helperとの接続が切れました。自動で再接続します（Helperが終了していないか確認してください）。", "warn"); setSt(); },
    onMessage: onHelperMessage
  });
  let helloAck = null, tokenSaved = "";
  function startLink() { if (!tokenValue) { setSt(); return; } try { Diag.addSecret(tokenValue); } catch (e) { /* */ } link.setToken(tokenValue); link.start(); }
  function pingTest() {
    if (!link.isOpen()) { log("未接続です"); return; }
    const rtts = []; let n = 0;
    const one = () => {
      if (n >= 20) { rtts.sort((a, b) => a - b); log("[Ping/Pong成功] RTT(ms): n=" + rtts.length + " min=" + rtts[0].toFixed(2) + " median=" + rtts[Math.floor(rtts.length / 2)].toFixed(2) + " max=" + rtts[rtts.length - 1].toFixed(2)); return; }
      const seq = ++pingSeq, t0 = performance.now(); let done = false;
      pending[seq] = (t1) => { done = true; rtts.push(t1 - t0); n++; setTimeout(one, 20); };
      send({ type: "ping", seq, t: t0 });
      setTimeout(() => { if (!done) { delete pending[seq]; log("pong タイムアウト seq=" + seq); n = 99; rtts.length ? one() : 0; } }, 2000);
    }; one();
  }


  // ---- 診断レポート ----
  window.PathUI && PathUI.init(require("photoshop"));
  window.BrushUI && BrushUI.init(require("photoshop"));
  window.AaDemo && AaDemo.init(require("photoshop"));
  Diag.ctx = () => {
    const c = { s3: (window.S3 ? S3.summary() : null), modeKind, plugin: "uxp-phase3 " + window.PLTVersion, path: window.PathUI ? PathUI.diag() : null, aaTest: window.AaDemo ? AaDemo.diag() : null, brushImport: window.BrushUI ? BrushUI.diag() : null, protocolVersion: PROTOCOL, sessionId, calibrationId: calId, calibrationValid: calValid, connected: !!link.isOpen(), targetMode: useSelected() ? "selected-layer" : "new-layer", strategy: modeStrategy, strategyUiValue: $("optStrategy").value, counters: { received: strokes, applied, failed, queued: queueLen }, directBadInSession: PSCommit.state.directBad };
    try { const u = require("uxp"); c.host = { name: u.host && u.host.name, version: u.host && u.host.version, uxpVersions: u.versions }; } catch (e) { c.host = "取得不可"; }
    try { c.appVersion = app.version; } catch (e) { /* undefined 可 */ }
    try { const d = app.activeDocument; if (d) { c.document = { id: String(d.id), width: Number(d.width), height: Number(d.height), resolution: Number(d.resolution), mode: String(d.mode), bitsPerChannel: String(d.bitsPerChannel), colorProfile: String(d.colorProfileName), layerCount: d.layers.length, history: PSCommit.historySnapshot(d, 10) }; } else c.document = null; } catch (e) { c.document = "取得不可: " + (e && e.message || e); }
    try { const h = helperState; c.link = { state: linkState, helperVersion: helperVer, tokenSaved: hasToken, helper: h && { state: h.state, phase: h.phase, calKind: h.calKind, calWhy: h.calWhy, autoView: h.autoView, haveView: h.haveView, settingsRev: h.settingsRev, nav: h.nav, stopReason: h.stopReason, errCode: h.errCode }, view: window.PLTApp.diagView(), settingsSync: window.UI && UI.sync ? { rev: UI.sync.rev, appliedRev: UI.sync.appliedRev, error: UI.sync.error } : null, settings: window.UI ? UI.settings : null }; } catch (e) { c.link = "取得不可"; }
    try { c.geo = { viewSamplesByZoom: viewSamples, inputRoutes: routeLog, recent: geoLog, photoshopChildWindows: geoChildren, helperState: helperState }; } catch (e) { c.geo = "取得不可"; }
    c.toolRoute = tools.diag();
    c.target = target ? { docId: target.docId, layerId: target.layerId, info: target.info } : null;
    try { const r = LayerTarget.inspectSelected(); c.selectedLayerNow = r.ok ? r.info : { code: r.code, reason: r.reason }; } catch (e) { c.selectedLayerNow = "取得不可"; }
    return c;
  };
  async function saveDiag(mode) {
    try { const r = await Diag.save(mode); log(r.saved ? "診断レポートを保存しました（" + r.bytes + "文字）" : "診断レポートの保存を中止しました（" + r.reason + "）"); }
    catch (e) { log("診断レポートの保存に失敗: " + (e && e.message || e)); Diag.error("SAVE_FAILED", "diagnostics", String(e && e.message || e)); }
  }
  $("btnDiagFull").addEventListener("click", () => saveDiag("full"));
  $("btnDiagErr").addEventListener("click", () => saveDiag("errors"));

  $("btnConnect").addEventListener("click", () => { const t = $("token").value.trim(); if (!t) { window.UI && UI.notice("接続コードを入力してください。", "warn"); return; } tokenValue = t; hasToken = false; startLink(); });
  $("btnDisconnect").addEventListener("click", () => { link.stop(); });
  $("btnPing").addEventListener("click", pingTest);
  $("btnProbe").addEventListener("click", async () => { try { log("info: " + JSON.stringify(docInfo())); log("probe 結果: " + (await probeView(false) || "(読めた値なし)")); } catch (e) { log("probe例外: " + (e && e.message || e)); } });
  $("btnClear").addEventListener("click", () => { $("log").textContent = ""; });
  setInterval(() => { try { if (sessionId) pushDoc(false); } catch (e) { log("doc poll error: " + (e && e.message || e)); } }, 1000);
  setInterval(() => viewTick(false), 120);
  setInterval(() => { if (!viewOk) viewStateTick(); }, 1500);   // 行列が読めない環境のみ、旧方式(ハッシュ)で手動校正の無効化を検知
  // 通常画面(ui.js)が使う窓口。状態はHelperが通知する実状態(helperState)を優先する
  window.PLTApp = {
    send: (o) => send(Object.assign({ sessionId }, o)),
    request: (m, t) => link.request(m, t),
    logSetting: (t) => log("設定変更: " + t),
    status: () => { const di = (() => { try { return docInfo(); } catch (e) { return null; } })(); return { connected: link.isOpen(), linkState, hasToken, uiControl: hasUiControl, pathSupported: !!(helloAck && Array.isArray(helloAck.features) && helloAck.features.includes("path")), docOpen: !!di, docName: di && di.name, calValid: helperState ? !!helperState.calValid : calValid, helper: helperState, targetName: target && target.layerName, modeKind, viewOk, helperVersion: helperVer }; },
    setToken: (t) => { tokenValue = t; hasToken = false; startLink(); },
    startAuto: async () => { try { const t = await PLTSettings.loadToken(); if (t) { tokenValue = t; tokenSaved = t; hasToken = true; log("保存済みの接続コードで自動接続します"); startLink(); } else { log("接続コード未保存: 初回ペアリングが必要です"); } } catch (e) { log("接続コード読み込み失敗: " + (e && e.message || e)); } setSt(); },
    stopLink: () => link.stop(), toolId: () => tools.toolId, reconnect: () => { if (!tokenValue) return false; link.stop(); startLink(); return true; }, saveDiag: (m) => saveDiag(m), diagView: () => ({ viewOk, viewKey, viewZoom, viewProbeInfo, viewFail }), link,
  };
  window.PLTApp.startAuto();
  setSt(); log("Phase3 panel ready. app.version=" + app.version + " host=" + (require("uxp").host.version));
})();
