// 診断レポート: ログ・イベント・ストローク要約・Undo試験結果を貯め、ボタン1つでファイル保存する（ユーザーにコンソールやコピーを要求しない）。
// 保存は Phase 1 で実機成功済みの方式（localFileSystem.getFileForSaving + binary write）を使用。クリップボードは公式確認ができていないため未実装。
// プライバシー: Tokenは伏せる / ファイルパス・ドキュメント名は含めない / サンプル座標列は件数・範囲・先頭末尾のみ。
(function () {
  const MAX_LOG = 1200, MAX_EV = 400, MAX_STROKES = 200;
  const D = { logLines: [], events: [], strokes: [], undoTests: [], errors: [], secrets: new Set(), ctx: () => ({}) };
  const now = () => new Date().toISOString();

  D.addSecret = (s) => { if (s && String(s).length >= 4) D.secrets.add(String(s)); };
  D.redact = (str) => {
    let t = String(str);
    for (const sec of D.secrets) t = t.split(sec).join("***");
    t = t.replace(/[A-Za-z]:\\[^\s"',]*/g, "<path>").replace(/\/(Users|home)\/[^\s"',]*/g, "<path>").replace(/file:\/\/[^\s"',]*/g, "<path>");
    return t;
  };
  D.line = (m) => { D.logLines.push(now().slice(11, 23) + " " + m); if (D.logLines.length > MAX_LOG) D.logLines.shift(); };
  D.event = (type, data) => { D.events.push({ t: now(), type, data }); if (D.events.length > MAX_EV) D.events.shift(); };
  D.error = (code, stage, message, extra) => { D.errors.push({ t: now(), code, stage, message, extra }); if (D.errors.length > 100) D.errors.shift(); D.event("error", { code, stage, message }); };
  D.stroke = (o) => { D.strokes.push(Object.assign({ t: now() }, o)); if (D.strokes.length > MAX_STROKES) D.strokes.shift(); };
  D.undoTest = (o) => { D.undoTests.push(Object.assign({ t: now() }, o)); if (D.undoTests.length > 20) D.undoTests.shift(); };

  // ストロークメッセージの要約（座標列は含めない）
  D.summarizeStrokeMsg = (m) => {
    const s = m.samples || [], f = s[0], l = s[s.length - 1]; let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const p of s) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    let pMin = 1e9, pMax = -1e9; for (const p of s) { if (typeof p[2] === 'number') { pMin = Math.min(pMin, p[2]); pMax = Math.max(pMax, p[2]); } }
    return { strokeId: m.strokeId, sampleCount: s.length, pMin: s.length ? pMin : null, pMax: s.length ? pMax : null, coalescedExtraSamples: m.coalescedExtraSamples, maxGapMs: m.maxGapMs, meanIntervalMs: m.meanIntervalMs, docBounds: s.length ? { x0, y0, x1, y1 } : null, first: f && [f[0], f[1], f[2]], last: l && [l[0], l[1], l[2]], baseWidthPx: m.baseWidthPx, pressureValid: m.pressureValid, pressureEnabled: m.pressureEnabled, calibrationId: m.calibrationId, startMs: m.startMs, endMs: m.endMs };
  };

  function build(mode) {
    let c = {}; try { c = D.ctx() || {}; } catch (e) { c = { ctxError: String(e && e.message || e) }; }
    const rep = { reportVersion: 1, generatedAt: now(), mode, notes: ["Tokenは伏せています", "ファイルパス・ドキュメント名は含みません", "サンプル座標列は含みません（要約のみ）"], context: c, errors: D.errors };
    if (mode === "full") { rep.strokes = D.strokes; rep.undoTests = D.undoTests; rep.events = D.events; rep.logTail = D.logLines.slice(-400); }
    else { rep.recentEvents = D.events.slice(-30); rep.lastStrokes = D.strokes.slice(-3); rep.lastUndoTest = D.undoTests.slice(-1); rep.logTail = D.logLines.slice(-80); }
    return rep;
  }
  D.buildText = (mode) => D.redact(JSON.stringify(build(mode), null, 2));

  function utf8(str) {   // 手動UTF-8エンコード（TextEncoderの有無に依存しない）
    const out = []; for (let i = 0; i < str.length; i++) { let c = str.charCodeAt(i);
      if (c >= 0xd800 && c < 0xdc00 && i + 1 < str.length) { const d = str.charCodeAt(i + 1); if (d >= 0xdc00 && d < 0xe000) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; } }
      if (c < 0x80) out.push(c); else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63)); else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); }
    return Uint8Array.from(out);
  }
  D.utf8 = utf8;

  D.save = async (mode) => {
    const uxp = require("uxp"), stamp = now().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "_");
    const text = D.buildText(mode);
    const file = await uxp.storage.localFileSystem.getFileForSaving("plt_diag_" + (mode === "full" ? "full_" : "errors_") + stamp + ".txt", { types: ["txt", "json"] });
    if (!file) return { saved: false, reason: "キャンセル" };
    await file.write(utf8(text).buffer, { format: uxp.storage.formats.binary });
    D.event("report-saved", { mode, bytes: text.length }); return { saved: true, bytes: text.length };
  };
  window.Diag = D;
})();
