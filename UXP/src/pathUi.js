// パスモードの画面と、入力(Helperの pathPen)・表示(pathOverlay)・Photoshop同期・線画プレビュー/確定の接続。パスでは筆圧を使わない。
//  確定した状態はPhotoshopのヒストリーが正本。履歴が変わったら（Ctrl+Z等）ネイティブパスを読み直して合わせる。
(function (root) {
  const $ = (id) => document.getElementById(id), W = root.Widgets;
  const P = { mode: "freehand", editor: root.PathModel.createEditor(), bridge: null, listSig: "", chain: Promise.resolve(), pending: 0, gen: 0, loading: false, loadedDoc: null, lastHid: null, overlaySent: "", error: "", undoEvents: 0, resyncs: 0, busy: false, output: null, storeBroken: false, preview: true, freeMsg: "", freeSig: "", freeLog: [], applying: false, stopping: false, sizeLog: null, sizeTest: null, brush: null, psInfo: null, psLog: { last: null }, pvStale: false, mods: { alt: false, ctrl: false }, retried: 0, checked: new Set(), zoom: false, hover: "", scSig: "", pvSig: "", pvSeq: 0, pvTimer: null, last: null,
    store: { profiles: {}, calibrations: {}, brushSettings: {}, rasterOutputs: {} } };   // profiles は旧版(0.9.1)の筆圧データ。使わないが消さずに保持する
  const ed = P.editor, clone = (o) => JSON.parse(JSON.stringify(o));
  const app = () => (P.ps && P.ps.app) || null;
  const docId = () => { const a = app(); try { const d = a && a.activeDocument; return d ? String(d.id) : null; } catch (e) { return null; } };
  const notice = (t, l) => { if (root.UI && root.UI.notice) root.UI.notice(t, l); };
  const drawing = () => { const h = root.UI && root.UI.helper; return !!h && (h.state === "drawing" || h.state === "starting"); };
  const newId = () => Math.floor(Math.random() * 1e12).toString(36);
  const report = (code, stage, msg) => { if (root.Diag) root.Diag.error(code, stage, msg, /^PATH/.test(code) && P.bridge ? { trace: P.bridge.info.trace.slice(-6) } : {}); };

  // ---- 筆圧データの保存（版ごとに不変。版番号はネイティブパス名にあるので、Undo/Redoで一緒に戻る）----
  const STORE = "path_profiles.json", LS = "plt.path.v1";
  async function storeFile(create) { try { const folder = await require("uxp").storage.localFileSystem.getDataFolder(); return create ? await folder.createFile(STORE, { overwrite: true }) : await folder.getEntry(STORE); } catch (e) { return null; } }
  async function loadStore() {
    let text = null; const f = await storeFile(false); if (f) { try { text = await f.read(); } catch (e) { /* 下で localStorage */ } }
    if (!text) { try { text = localStorage.getItem(LS); } catch (e) { /* */ } }
    if (text) { try { const d = JSON.parse(text); Object.assign(P.store.profiles, d.profiles); Object.assign(P.store.calibrations, d.calibrations); Object.assign(P.store.brushSettings, d.brushSettings); } catch (e) { P.storeBroken = true; report("STORE_READ", "store", String(e.message || e)); } }
  }
  let saveTimer = null;
  function saveStore() {
    if (P.storeBroken) return; clearTimeout(saveTimer); saveTimer = setTimeout(async () => {
      const text = JSON.stringify(P.store); let ok = false;
      const f = await storeFile(true); if (f) { try { await f.write(text); ok = true; } catch (e) { /* */ } }
      try { localStorage.setItem(LS, text); ok = true; } catch (e) { /* */ }
      if (!ok) { notice("パスの設定を保存できませんでした。", "error"); report("STORE_WRITE", "store", "save failed"); }
    }, 200);
  }

  // ---- 表示 ----
  function sendOverlay(force) {
    if (P.mode !== "path" || !root.PLTApp || !ed.documentId) return;
    const h = P.hover && ed.active() && ed.active().anchors.find((a) => a.id === P.hover);
    const data = ed.overlay() + (h ? ";d," + h.anchorX.toFixed(2) + "," + h.anchorY.toFixed(2) : ""), colors = root.PLTSettings.colorList((root.UI && root.UI.settings) || root.PLTSettings.DEFAULTS), key = ed.documentId + "|" + data + "|" + colors; if (!force && key === P.overlaySent) return;
    if (root.PLTApp.send({ type: "pathOverlay", documentId: ed.documentId, data, colors })) P.overlaySent = key;
  }
  const refresh = () => { sendOverlay(); render(); };

  // ---- Photoshopとの同期 ----
  function queue(fn) { P.chain = P.chain.then(fn).catch((e) => { report("PATH_CHAIN", "path", String(e && e.message || e)); }); return P.chain; }
  async function reload(keepSelection, noFallback) {   // Photoshopの現在の状態を読み込んでPLT側を合わせる。読み取りに失敗した場合は上書きしない
    const id = docId(); if (!P.bridge || !id) { ed.reset(id, []); P.loadedDoc = id; P.lastHid = null; refresh(); return; }
    const A = ed.active(), sel = A ? A.anchors.findIndex((a) => a.id === ed.selected) : -1, activeId = ed.activeId, editing = ed.editing, none = !A && P.loadedDoc === id;
    const r = await P.bridge.restore(id); if (docId() !== id) return;
    ed.reset(id, r.paths); P.loadedDoc = id; P.lastHid = r.historyId; for (const k of [...P.checked]) if (!r.paths.some((p) => p.pathId === k)) P.checked.delete(k);
    const keep = keepSelection && ed.paths.find((p) => p.pathId === activeId); if (keep) ed.editing = editing;
    if (keep) { ed.activeId = activeId; if (sel >= 0 && keep.anchors.length) ed.selected = keep.anchors[Math.min(sel, keep.anchors.length - 1)].id; }
    else if (ed.paths.length && !(keepSelection && (none || noFallback))) ed.activeId = ed.paths[ed.paths.length - 1].pathId;
    if (r.skipped.length) notice("読み込まなかったPLTパスがあります: " + r.skipped.map((s) => s.why).join("／"), "warn");
    P.error = ""; refresh();
  }
  function load() {
    if (P.loading) return P.chain; P.loading = true; P.loadedDoc = docId(); ed.reset(P.loadedDoc, []); refresh();
    return queue(async () => {
      try { await reload(false); } catch (e) { P.error = String(e && e.message || e); notice("パスを読み込めませんでした: " + P.error, "error"); report(e && e.code || "PATH_LOAD", e && e.stage || "restore", P.error); }
      P.loading = false; refresh();
    });
  }
  // Alt/Ctrlが押されている間はPhotoshopへ書き込まない（実機でAlt操作の直後に PathItems.add が「作業用パス」を作った）。最長10秒
  async function released(withCtrl) { for (let i = 0; i < 200 && (P.mods.alt || (withCtrl && P.mods.ctrl)); i++) await new Promise((r) => setTimeout(r, 50)); }
  const onMods = (m) => { P.mods = { alt: !!m.alt, ctrl: !!m.ctrl }; };
  async function syncRetry(doc, snapshot, active, name) {
    await released(false);   // Ctrlは待たない（Ctrl+Zより後に書き込まれるのを避ける）
    try { return await P.bridge.sync(doc, snapshot, active, name); }
    catch (e) {
      if (!/指定した名前でパスを作れません/.test(String(e && e.message))) throw e;
      P.retried++; await released(true); await new Promise((r) => setTimeout(r, 300));
      return P.bridge.sync(doc, snapshot, active, name);   // 失敗した分は巻き戻し済み。1回だけやり直す
    }
  }
  function commit(name) {   // 現在のPLT状態を1つの履歴としてPhotoshopへ。失敗したらPhotoshop側の状態に戻す
    if (!P.bridge) return P.chain;
    const doc = ed.documentId, snapshot = clone(ed.paths), active = ed.activeId, gen = P.gen; P.pending++;
    return queue(async () => {
      try {
        if (gen !== P.gen) return;
        const r = await syncRetry(doc, snapshot, active, name); P.lastHid = r.historyId; P.error = "";
        if (r.deferred.length) notice("1点だけのパスはPhotoshopに保存できないため、2点目を置くと保存します。", "warn");
        for (const p of ed.paths) { const s = r.state[p.pathId]; if (s && !r.deferred.includes(p.pathId)) { p.nativePathName = s.nativeName; p.seq = s.seq; p.done = s.done; } p.historyStateId = r.historyId; }
      } catch (e) {
        P.gen++; P.error = String(e && e.message || e); report(e && e.code || "PATH_SYNC", e && e.stage || "sync", P.error);
        notice("Photoshopに反映できなかったため、この操作を取り消しました: " + P.error, "error");
        try { await reload(true); } catch (x) { report("PATH_LOAD", "revert", String(x && x.message || x)); }
      } finally { P.pending--; render(); }
    });
  }
  function watch() {   // パスモード中だけ: ドキュメント切替と履歴の変化を検知
    if (P.mode !== "path" || P.loading) return;
    const id = docId(); if (id !== P.loadedDoc) { load(); return; }
    if (!id || !P.bridge || P.pending || P.resyncing || P.busy) return;
    let hid; try { hid = P.bridge.historyId(id); } catch (e) { return; }
    if (hid === P.lastHid) return;
    P.resyncing = true; P.resyncs++; ed.cancel();
    queue(async () => { try { await reload(true); } catch (e) { P.error = String(e && e.message || e); report("PATH_LOAD", "resync", P.error); render(); } finally { P.resyncing = false; } });
  }

  // ---- 線画プレビュー・確定 ----
  const settings = () => (root.UI && root.UI.settings) || root.PLTSettings.DEFAULTS;
  function brush() { const s = settings(), e = root.PLTSettings.toEngine(s); return { width: s.width, taperIn: e.taperIn, taperOut: e.taperOut, aa: e.aa, color: e.color, stamp: s.engine === "imported" ? root.PLTSettings.stampOf(s) : null }; }
  const ensureTip = async (b) => { if (b.stamp && root.BrushUI) await root.BrushUI.ensure(b.stamp.tipId); return b; };
  const isPs = () => settings().engine === "photoshop";
  const freePs = () => P.mode === "freehand" && settings().freeEngine === "photoshop";
  const curEngine = () => (P.mode === "path" ? settings().engine : settings().freeEngine);
  const psActive = () => (P.mode === "path" ? isPs() : freePs());
  const docSize = () => { const d = app().activeDocument; return { docW: Number(d.width), docH: Number(d.height) }; };
  async function showImage(id, rgb, w, h, cssW) {
    const img = $(id); if (!img) return;
    const encode = async () => {
      const data = await P.ps.imaging.createImageDataFromBuffer(rgb, { width: w, height: h, components: 3, colorSpace: "RGB", colorProfile: "sRGB IEC61966-2.1", chunky: true });
      try { return await P.ps.imaging.encodeImageData({ imageData: data, base64: true }); } finally { if (data.dispose) data.dispose(); }
    };
    let jpeg; try { jpeg = await encode(); } catch (e) { jpeg = await P.ps.core.executeAsModal(encode, { commandName: "PLT 線画プレビュー" }); }   // modalが必要な環境向け
    const box = $("pvBox"), avail = box && box.clientWidth; if (avail && cssW > avail - 2) cssW = avail - 2;
    img.src = "data:image/jpeg;base64," + jpeg; img.style.width = cssW + "px"; img.style.height = Math.round(cssW * h / w) + "px";
  }
  // プレビューは出力と同じラスター結果を表示するだけで、ドキュメントには書き込まない
  const pvLimit = () => Math.max(80, Math.min(260, Math.round(((root.innerHeight) || 600) * 0.24)));   // パネルの高さに応じたプレビューの高さ
  async function drawPreview(seq) {
    const A = ed.active(), box = $("pvBox"); if (!A || !box || !P.preview || A.anchors.length < 2) return;
    try {
      const r = await root.PathRaster.renderAsync(Object.assign({ path: clone(A), brush: await ensureTip(brush()) }, docSize())); if (seq !== P.pvSeq) return;
      if (!r.ok) { $("pvNote").textContent = r.message; return; }
      const bg = r.color[0] * 0.3 + r.color[1] * 0.6 + r.color[2] * 0.1 > 190 ? [90, 90, 90] : [255, 255, 255];
      const maxH = pvLimit(), maxW = Math.max(120, Math.min(520, (box.clientWidth || 260) - 2));
      if (P.zoom) {   // 拡大: 選択中の点（なければ始点）の周囲を4倍
        const at = ed.selAnchor() || A.anchors[0], sw = Math.round(maxW / 4), sh = Math.round(maxH / 4);
        await showImage("pvImg", root.PathRaster.viewRGB(r, Math.round(at.anchorX) - (sw >> 1), Math.round(at.anchorY) - (sh >> 1), sw, sh, sw * 4, sh * 4, bg), sw * 4, sh * 4, sw * 4);
      } else {
        const k = Math.min(1, maxW / r.width, maxH / r.height), w = Math.max(1, Math.round(r.width * k)), h = Math.max(1, Math.round(r.height * k));
        await showImage("pvImg", root.PathRaster.viewRGB(r, r.left, r.top, w / k, h / k, w, h, bg), w, h, w);
      }
      $("pvNote").textContent = P.zoom ? "4倍表示（画像をタップで全体）" : "全体表示（画像をタップで拡大）";
    } catch (e) { $("pvNote").textContent = "プレビューを表示できません: " + (e && e.message || e); report("PATH_PREVIEW", "preview", String(e && e.message || e)); }
  }
  function preview() {   // 形状か設定かパネルの大きさが変わったときだけ作り直す
    if (P.mode !== "path") return; const A = ed.active(), on = !!(P.preview && A && A.anchors.length >= 2);
    const box = $("pvBox");
    if (isPs()) {   // Photoshopブラシは自動描画しない（PLTの描画結果は実際と異なるため）。試し描きした画像だけを表示する
      clearTimeout(P.pvTimer); P.pvSeq++; const sig = A ? psSig(ed.documentId, A) : "";
      if (P.pvStale && P.pvStale !== sig) { $("pvNote").textContent = "パス・ブラシ・設定が変わりました。表示は古い試し描きです。"; }
      if (box) box.style.display = on && P.pvStale ? "block" : "none"; P.pvSig = ""; return;
    }
    P.pvStale = false; if (box) box.style.display = on ? "block" : "none"; if (!on) { P.pvSig = ""; return; }
    const sig = JSON.stringify([ed.documentId, A.anchors, A.closed, P.zoom ? ed.selected : "", P.zoom, pvLimit(), box && box.clientWidth, brush()]); if (sig === P.pvSig) return; P.pvSig = sig;
    const seq = ++P.pvSeq; clearTimeout(P.pvTimer); P.pvTimer = setTimeout(() => drawPreview(seq), 120);
  }
  // ---- Photoshopブラシ ----
  async function psPreview() {
    const A = ed.active(); if (P.mode !== "path" || !isPs() || P.busy || P.loading || !A || A.anchors.length < 2 || !P.output) return P.chain;
    const s = settings(), color = s.color, size = s.width, path = clone(A);
    return layerOp("試し描き", async (id) => {
      let restore = null;
      const out = await P.output.previewStroke({ docId: id, color, size, brush: P.brush, item: () => P.bridge.item(id, path.pathId), onColor: (r) => { P.psLog.last = Object.assign({ op: "preview" }, r); }, onSize: (r) => { P.sizeLog = restore = r; } });
      warnRestore(restore);
      const bg = 255, k = Math.min(1, 520 / out.width, pvLimit() / out.height), w = Math.max(1, Math.round(out.width * k)), h = Math.max(1, Math.round(out.height * k)), rgb = new Uint8Array(w * h * 3), c = out.components;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (Math.min(out.height - 1, Math.floor(y / k)) * out.width + Math.min(out.width - 1, Math.floor(x / k))) * c, a = c === 4 ? out.data[i + 3] / 255 : 1;
        for (let n = 0; n < 3; n++) rgb[(y * w + x) * 3 + n] = Math.round(out.data[i + n] * a + bg * (1 - a));
      }
      const box = $("pvBox"); if (box) box.style.display = "block";
      await showImage("pvImg", rgb, w, h, w);
      P.pvStale = psSig(id, path);
      $("pvNote").textContent = "Photoshopブラシの試し描き（白背景・縮小）。散布やテクスチャは確定時に変わる場合があります。";
    });
  }
  const psSig = (id, path) => { const s = settings(); return "ps|" + JSON.stringify([id, path.pathId, root.PathPs.geomSig(path), s.color, s.width]); };
  const warnRestore = (r) => { if (r && !r.restored) notice(r.conflict ? "処理中にブラシサイズが変更されたため、元の値には戻していません。" : "ブラシ設定を元に戻せませんでした。ブラシプリセットを選び直してください。", "error"); };
  async function psRead() {
    if (!P.brush) return; P.psInfo = await P.brush.info(); render();
  }
  // フリーハンド: 入力ONでPhotoshopのブラシにPLTのサイズと色を適用し、入力OFFで元に戻す。描くのはPhotoshop
  const freeRecord = (op, r) => { P.sizeLog = Object.assign({ op }, r); P.freeLog.push(Object.assign({ at: new Date().toISOString(), op }, r)); if (P.freeLog.length > 30) P.freeLog.shift(); };
  const freeSigNow = () => JSON.stringify([settings().color, settings().width]);
  async function psPower(on) {
    if (!P.brush || P.applying) return false;
    P.applying = true; let ok = false;
    try {
      if (on) {
        if (drawing()) { const a = await root.PLTApp.request({ type: "cmd", action: "stop" }, 4000); if (!a.ok) throw new Error("PLTの入力をOFFにできません"); }
        const sig = freeSigNow(), r = await P.brush.on(settings().width, settings().color); P.freeSig = sig; if (r) freeRecord("on", r);
        notice("Photoshopブラシで描けます。「入力OFF」で元の設定に戻します。", "ok");
      } else {
        const r = await P.brush.off();
        if (r) {
          freeRecord("off", r);
          const bad = r.conflict || r.colorConflict ? "Photoshop側で設定が変更されたため、" + [r.conflict && "ブラシ設定", r.colorConflict && "描画色"].filter(Boolean).join("と") + "は元に戻していません。" : !r.restored || !r.colorRestored ? "Photoshopの設定を元に戻せませんでした。ブラシを選び直し、描画色を確認してください。" : "";
          notice(bad || "Photoshopの設定を元に戻しました。", bad ? "warn" : "ok");
        }
      }
      ok = true; P.psInfo = await P.brush.info();
    } catch (e) { freeRecord(on ? "on-failed" : "off-failed", Object.assign({ error: String(e && e.message || e) }, e && e.detail)); notice((on ? "入力をONにできませんでした: " : "入力をOFFにできませんでした: ") + (e && e.message || e), "error"); report(e && e.code || "BRUSH_APPLY", "apply", String(e && e.message || e)); }
    P.applying = false; if (root.UI) root.UI.render(); else render(); return ok;
  }
  // ON中の再適用（PLT側のサイズ/色の変更、Photoshopでのブラシの選び直し）。適用できない値では描かせず、OFFに戻す
  async function reapply(op, fn) {
    if (P.applying) return false; P.applying = true; let fatal = false;
    try { const r = await fn(); if (r) freeRecord(op, r); P.psInfo = await P.brush.info(); }
    catch (e) { freeRecord(op + "-failed", Object.assign({ error: String(e && e.message || e) }, e && e.detail)); fatal = /NOT_APPLIED/.test(e && e.code || ""); if (!fatal) P.freeSig = ""; notice("Photoshopに設定を適用できませんでした: " + (e && e.message || e), "error"); report(e && e.code || "BRUSH_APPLY", "apply", String(e && e.message || e)); }
    P.applying = false; if (fatal) await psPower(false); else render(); return true;
  }
  function tickFree() {
    if (!P.brush) return;
    const brushTool = () => P.brush.toolId() === "paintbrushTool";
    if (P.brush.active() && !freePs()) { if (brushTool()) psPower(false); return; }
    if (!freePs()) return;
    if (drawing() && !P.stopping && root.PLTApp) { P.stopping = true; root.PLTApp.request({ type: "cmd", action: "stop" }, 4000).catch(() => {}).then(() => { P.stopping = false; }); }   // 二重描画の防止
    if (!P.brush.active() || P.applying || !brushTool()) return;
    const sig = freeSigNow(); if (sig !== P.freeSig) { P.freeSig = sig; reapply("update", () => P.brush.update(settings().width, settings().color)); }
  }
  function onBrushSelected() {   // Photoshopでブラシを選び直した
    if (!psActive() && !P.brush.active()) return;
    setTimeout(() => { if (P.brush.active()) reapply("rebase", () => P.brush.rebase(settings().width)); else if (!P.busy) psRead(); }, 150);
  }
  // ---- サイズ精度の測定（診断用） ----
  const SIZES = [1, 1.5, 2, 2.5, 3, 3.5, 5, 10, 10.5, 21.5, 30];
  async function measureSizes() {
    const id = docId(), set = (t) => { const e = $("sizeResult"); if (e) e.textContent = t; };
    if (P.busy || !P.output || !P.bridge) return; if (!id) { notice("ドキュメントを開いてください。", "warn"); return; }
    if (P.brush.active() || drawing()) { notice("入力をOFFにしてから測定してください。", "warn"); return; }
    P.busy = true; set("測定中…");
    try {
      const results = await P.output.measureSizes({ docId: id, sizes: SIZES, color: "#000000", brush: P.brush, makeLine: P.bridge.tempLine, onProgress: (n) => set("測定中… " + n + "px") });
      P.sizeTest = { at: new Date().toISOString(), results };
      set(results.map((r) => r.requested + "px → " + (r.error ? "失敗: " + r.error : "読戻し" + r.brush.readBack + "／実効幅" + r.image.coverage.median + "・全幅" + r.image.full.median + "・不透明" + r.image.opaque.median + (r.brush.restored ? "" : "／復元できず"))).join("\n"));
      notice("サイズ測定が終わりました。「診断レポートを保存」で共有してください。", "ok");
    } catch (e) { set("測定できません: " + (e && e.message || e)); report(e && e.code || "SIZE_TEST", "measure", String(e && e.message || e)); }
    P.busy = false; render();
  }
  function psInfoText() {
    const i = P.psInfo; if (!i) return "";
    const names = { diameter: "直径px", hardness: "硬さ%", angle: "角度", roundness: "真円率%", spacing: "間隔%", opacity: "不透明度%", flow: "流量%", mode: "モード" };
    if (i.toolId && i.toolId !== "paintbrushTool") return "Photoshopでブラシツール（B）を選んでください。";
    return i.brush ? "現在の値: " + Object.keys(i.brush).map((k) => names[k] + " " + i.brush[k]).join("・") : "ブラシの値は取得できませんでした" + (i.error ? "（" + i.error + "）" : "");
  }
  function renderEngine() {
    const path = P.mode === "path", ps = psActive();
    const tipOn = curEngine() === "imported";
    if (W) { W.select($("engPlt"), curEngine() === "plt"); W.select($("engTip"), tipOn); W.select($("engPs"), ps); }
    const show = (id, on) => { const e = $(id); if (e) e.style.display = on ? "block" : "none"; };
    show("tipPanel", tipOn); show("psPanel", ps); show("psPathOnly", ps && path); show("psFreeOnly", ps && !path); show("psHidden", ps);
    const e = $("psInfo"); if (e) e.textContent = psInfoText();
    const note = $("pathBrushNote"); if (note) note.textContent = ps ? "線の設定（サイズ・色）。PLTのAA設定は適用されません（AA: Photoshop標準）。" : "線の設定（サイズ・入り抜き・AA・色）。パスでは筆圧を使用しません。";
    // PLTブラシだけの項目は、Photoshopブラシでは隠す
    const only = ["itAA", "itTaper", "itPressure", "itMin", "itSmooth", "itCurve", "itFollow", "itPressSmooth"].concat(path ? [] : ["itTarget"]);
    for (const id of only.concat(path ? ["itTarget"] : [])) { const el = $(id); if (el) el.style.display = (ps && only.includes(id)) || (tipOn && (id === "itPressure" || id === "itMin")) ? "none" : ""; }
  }
  const isDone = (p) => !!(p.done || p.merged);
  // 確定対象: チェックがあればそれだけ。1つもなければ未確定の全パス
  const targets = () => { const c = ed.paths.filter((p) => P.checked.has(p.pathId)); return c.length ? c : ed.paths.filter((p) => !isDone(p) && p.anchors.length >= 2); };
  const confirmable = () => !P.busy && !P.loading && targets().some((p) => !p.merged && p.anchors.length >= 2);
  // Helperのショートカットは「パスモード・プレビュー表示中・確定できるパスあり」の間だけ有効にする
  function arm(force) {
    if (!root.PLTApp) return; const key = settings().shortcut, armed = P.mode === "path" && P.preview && key !== "off" && confirmable(), sig = armed + "|" + key;
    if (!force && sig === P.scSig) return; if (root.PLTApp.send({ type: "pathShortcut", armed, key })) P.scSig = sig;
  }
  const onShortcutFailed = () => notice("確定ショートカットを登録できません（他のアプリが使用中の可能性）。設定で別のキーを選ぶか、ボタンで確定してください。", "warn");

  // レイヤーを操作する処理の共通部（パス同期の後に直列実行し、終わったら読み直す）
  function layerOp(label, fn) {
    ed.cancel(); P.busy = true; const id = ed.documentId; render();
    return queue(async () => {
      try { await released(true); await fn(id); P.error = ""; }
      catch (e) { P.error = String(e && e.message || e); notice(label + "できませんでした: " + P.error, "error"); report(e && (e.code || e.errorCode) || "PATH_OUTPUT", e && e.stage || "output", P.error); }
      try { await reload(true, true); } catch (e) { report("PATH_LOAD", "after-output", String(e && e.message || e)); }
      P.busy = false; render();
    });
  }
  const mergedMsg = "選択レイヤーに描き込み済みのため実行しません（二重線防止）。Ctrl+Z で前回の確定を戻してから確定してください。";
  // ボタンとショートカットはこの1つの処理を呼ぶ。対象と設定はここで固定する
  function confirmLine() {
    if (P.mode !== "path" || P.busy || P.loading || !P.output) return P.chain;
    const list = clone(targets()), label = (p) => p.name;
    if (!list.length) { notice("確定できる未確定のパスがありません。", "warn"); return; }
    const b = brush(), s = settings(), mode = s.target, del = s.deleteAfter, engine = s.engine, color = s.color, psSize = s.width;   // 開始時点の設定で固定
    return layerOp("線画を確定", async (id) => {
      const size = docSize(), items = [], failed = [];
      let before = null, margin = 64;
      if (engine === "photoshop") { before = await P.brush.info(); margin = Math.max(64, psSize); }
      if (engine !== "photoshop") await ensureTip(b);
      for (const path of list) {
        if (path.merged) { failed.push({ path, message: mergedMsg }); continue; }
        if (path.anchors.length < 2) { failed.push({ path, message: "点が2つ未満です。" }); continue; }
        if (engine === "photoshop") { items.push({ path, label: label(path), margin, item: () => P.bridge.item(id, path.pathId) }); continue; }
        const r = await root.PathRaster.renderAsync(Object.assign({ path, brush: b }, size));
        if (!r.ok) failed.push({ path, message: r.message }); else items.push({ path, label: label(path), crop: root.StrokeCommit.assembleCrop(r) });
      }
      let out = { results: [], historyName: "" }, colorLog = null, sizeLog = null;
      // 選択レイヤーは全出力が生成できた場合だけ統合する（描き込み済みの除外は失敗に数えない）
      if (mode === "selected" && failed.some((f) => f.message !== mergedMsg)) throw new Error("一部の線を生成できないため何も書き込みませんでした: " + failed.map((f) => f.path.name + "（" + f.message + "）").join(" "));
      if (items.length) out = await P.output.confirm({ docId: id, items, mode, engine, color, size: psSize, brush: P.brush, onColor: (r) => { colorLog = r; }, onSize: (r) => { sizeLog = P.sizeLog = r; }, finalize: (p) => P.bridge.finalize(id, Object.assign({}, p, { done: mode === "new", merged: mode === "selected" }), del) });
      for (const r of out.results) { const it = items.find((i) => i.path.pathId === r.pathId); if (r.ok) P.checked.delete(r.pathId); else if (r.message) failed.push({ path: it.path, message: r.message }); }
      const ok = out.results.filter((r) => r.ok).length;
      if (before) {   // ツールとブラシ設定が確定の前後で変わっていないかを記録する
        const after = await P.brush.info(), changed = before.toolId !== after.toolId || JSON.stringify(before.brush) !== JSON.stringify(after.brush);
        P.psLog.last = { op: "confirm", before: { toolId: before.toolId, brush: before.brush }, after: { toolId: after.toolId, brush: after.brush }, color: colorLog, size: sizeLog };
        warnRestore(sizeLog);
        if (changed || (colorLog && !colorLog.colorRestored)) notice("確定の前後でPhotoshopのツール設定か描画色が変わりました。確認してください。", "warn");
      }
      P.last = { op: "confirm", engine, mode, deleteAfter: del, requested: list.length, ok, failed: failed.map((f) => f.message), history: out.historyName };
      if (failed.length) { notice("確定 " + ok + "件／失敗 " + failed.length + "件: " + failed.map((f) => f.path.name + "（" + f.message + "）").join(" "), ok ? "warn" : "error"); for (const f of failed) report("PATH_CONFIRM_ITEM", "output", f.message); }
      else notice(out.targetName ? "「" + out.targetName + "」に" + ok + "件描き込みました。戻す場合は Ctrl+Z です。" : ok + "件の線画を確定しました。", "ok");
    });
  }

  // ---- ペン入力 ----
  function onPen(m) {
    if (P.mode !== "path" || P.loading || P.busy || !ed.documentId || String(m.documentId) !== ed.documentId) return;
    const o = { alt: !!m.alt, ctrl: !!m.ctrl, pxPerDoc: Number(m.pxPerDoc) }, x = Number(m.x), y = Number(m.y);
    onMods(m);
    if (m.phase === "hover" || m.phase === "leave") { const a = m.phase === "hover" && Number.isFinite(x) ? ed.deleteTarget(x, y, o) : null, sig = a ? a.id : ""; if (sig !== P.hover) { P.hover = sig; sendOverlay(); render(); } return; }
    P.hover = "";
    if (m.phase === "cancel") ed.cancel();
    else if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    else if (m.phase === "down") { P.lastMods = { alt: o.alt, ctrl: o.ctrl }; const kind = ed.down(x, y, o); P.lastMods.action = kind; if (ed.blocked) notice("既存パスの編集中です。Ctrl+空白をクリックして編集を終えると、次のクリックで新しいパスになります。", "warn"); }
    else if (m.phase === "move") ed.move(x, y, o);
    else if (m.phase === "up") { const name = ed.up(x, y, o); if (name) commit(name); }
    sendOverlay(); if (m.phase !== "move") render();   // ドラッグ中はOverlayのみ更新。Photoshopへの反映は確定時の1回
  }

  async function setMode(mode) {
    if (mode === P.mode) return;
    if (P.brush && P.brush.active() && !(await psPower(false))) return;   // Photoshopの設定を戻してから切り替える
    if (drawing()) {   // 入力中の切替は、いったん入力をOFFにする（OFFを確認できない場合は切り替えない）
      try { const a = await root.PLTApp.request({ type: "cmd", action: "stop" }, 4000); if (!a.ok) throw new Error(a.reason || a.code); }
      catch (e) { notice("入力をOFFにできないため、モードを切り替えませんでした。", "error"); return; }
      notice("モードを切り替えたため、入力をOFFにしました。「入力ON」で再開してください。", "ok");
    }
    ed.cancel(); P.mode = mode; P.overlaySent = "";
    if (mode === "path") { render(); await load(); } else { if (root.PLTApp) root.PLTApp.send({ type: "pathOverlay", documentId: "", data: "" }); P.hover = ""; render(); arm(); }
    if (root.UI) root.UI.render();
  }
  function act(fn) {   // ボタンによる形状編集
    if (P.loading || P.busy) return; const name = fn(); if (name) commit(name); refresh();
  }
  function history(dir) {
    if (P.loading || P.busy || !P.bridge) return;
    queue(async () => {
      try { if (!(await P.bridge.step(ed.documentId, dir))) notice("直前の履歴はPLTのパス操作ではないため、パネルからは移動しません（Photoshopの Ctrl+Z を使ってください）。", "warn"); }
      catch (e) { notice("履歴を移動できませんでした: " + (e && e.message || e), "error"); report("HISTORY_STEP", "history", String(e && e.message || e)); }
    }).then(watch);
  }
  function toggleCheck(id) { if (P.busy) return; if (P.checked.has(id)) P.checked.delete(id); else P.checked.add(id); render(); }
  function renderList() {
    const box = $("pathList"); if (!box) return;
    const sig = JSON.stringify([ed.activeId, ed.paths.map((p) => [p.pathId, p.name, p.anchors.length, p.closed, p.finished, p.done, p.merged, P.checked.has(p.pathId)])]); if (sig === P.listSig) return; P.listSig = sig;
    box.innerHTML = "";
    const el = (cls, text) => { const e = document.createElement("div"); e.className = cls; e.textContent = text; return e; };
    for (const p of ed.paths) {
      const cur = p.pathId === ed.activeId, row = el("pathrow" + (cur ? " cur" : ""), ""), chk = el("chk", P.checked.has(p.pathId) ? "✓" : "");
      chk.title = "確定対象"; chk.addEventListener("click", (ev) => { if (ev && ev.stopPropagation) ev.stopPropagation(); toggleCheck(p.pathId); });
      row.appendChild(chk);
      row.appendChild(el("nm", p.name + "（" + p.anchors.length + "点・" + (p.closed ? "閉" : p.finished ? "開" : "作成中") + "）" + (cur ? "◀編集中" : "")));
      row.appendChild(el("st" + (isDone(p) ? " done" : ""), p.merged ? "確定済(統合)" : p.done ? "確定済" : "未確定"));
      row.addEventListener("click", () => { if (P.busy || P.loading) return; ed.setActive(p.pathId); refresh(); if (P.bridge) queue(() => P.bridge.select(ed.documentId, p.nativePathName).catch(() => {})); });
      box.appendChild(row);
    }
    if (!ed.paths.length) box.appendChild(el("note", "パスはまだありません"));
  }
  function render() {
    if (W) { W.select($("btnModeFree"), P.mode === "freehand"); W.select($("btnModePath"), P.mode === "path"); }
    const show = (id, on, as) => { const e = $(id); if (e) e.style.display = on ? as || "block" : "none"; };
    const path = P.mode === "path"; show("modePath", path); show("pathTop", path); show("pathBrushNote", path);
    const area = $("brushArea"); if (area) area.className = path ? "pathmode" : "";
    if (!path) { renderEngine(); return; }
    const set = (id, t) => { const e = $(id); if (e) e.textContent = t; };
    const c = P.bridge && P.bridge.info.calibration, A = ed.active(), sel = ed.selAnchor(), free = !P.busy, s = settings();
    set("pathBanner", P.busy ? "処理中…" : P.hover ? "クリックするとこのアンカーを削除します" : !drawing() ? "入力OFF：「入力ON」でペンがアンカー操作になります" : !A ? "クリック=新しいパス" : ed.editing ? "既存パスを編集中（Ctrl+空白で編集終了）" : !A.closed && !A.finished ? "作成中（Ctrl+空白で終了）" : "次の空白クリックで新しいパス");
    set("pathWarn", P.loading ? "パスを読み込んでいます…" : c && !c.unitVerified ? "注意: Photoshopのパス座標の単位を自動確認できませんでした（px扱い）。表示がずれる場合は診断レポートを共有してください。" : "");
    const en = (id, on) => W && W.enable($(id), on && !P.loading && free);
    en("btnAnchorDel", !!sel); en("btnAnchorType", !!sel); en("btnPathDel", !!A);
    const can = (d) => { try { return !!(P.bridge && P.bridge.canStep(ed.documentId, d)); } catch (e) { return false; } };
    show("undoRow", s.showUndo, "flex"); if (s.showUndo) { en("btnPathUndo", can(-1)); en("btnPathRedo", can(1)); } en("btnPathReload", !!docId());
    set("btnAnchorType", sel && (sel.pointType === "smooth") ? "角にする" : sel && (root.PathModel.hasL(sel) || root.PathModel.hasR(sel)) ? "ハンドル削除" : "滑らかにする");
    const nChecked = ed.paths.filter((p) => P.checked.has(p.pathId)).length, t = targets();
    en("btnLineCommit", confirmable());
    set("btnLineCommit", nChecked ? "選択した" + nChecked + "件を確定" : "未確定のパスをすべて確定");
    set("targetCount", ed.paths.length ? "確定対象：" + t.length + "件" : "");
    const chk = $("chkPreview"); if (chk) chk.checked = P.preview;
    const key = s.shortcut === "off" ? "" : s.shortcut.split("+").map((x) => x[0].toUpperCase() + x.slice(1)).join("+");
    set("outInfo", !ed.paths.length ? "" : t.some((p) => p.merged) ? "描き込み済みのパスは確定できません（Ctrl+Z で前回の確定を戻せます）" : "確定対象：" + t.length + "件" + (s.deleteAfter ? "（確定後にパスを削除）" : "（パスは保持）") + (key && P.preview && t.length ? "／" + key + " でも確定" : ""));
    renderEngine(); renderList(); preview(); arm();
  }
  function init(ps) {
    P.ps = ps;
    loadStore().then(() => {
      P.output = root.PathOutput.create({ ps });
      P.brush = root.PSBrush.create({ ps });
      if (ps.action && ps.action.addNotificationListener) Promise.resolve(P.brush.onSelect(onBrushSelected)).catch((e) => report("BRUSH_LISTENER", "listener", String(e && e.message || e)));
      P.bridge = root.PathPs.create({ mods: () => P.mods,  ps, cals: P.store.calibrations, saveCals: (c) => { P.store.calibrations = c; saveStore(); }, log: (t) => { if (root.Diag) root.Diag.event("path", { msg: t }); } });
      if (P.mode === "path") load();
    });
    const on = (id, f) => W.press($(id), f);
    on("btnModeFree", () => setMode("freehand")); on("btnModePath", () => setMode("path"));
    on("btnAnchorDel", () => act(ed.deleteAnchor)); on("btnAnchorType", () => act(ed.toggleType));
    on("btnPathDel", () => act(ed.deletePath)); on("btnPathUndo", () => history(-1)); on("btnPathRedo", () => history(1)); on("btnPathReload", () => load());
    on("btnLineCommit", confirmLine);
    const engine = async (v) => {
      if (P.busy || !root.UI || !root.UI.change) return;
      if (P.mode !== "path" && v !== "photoshop" && P.brush.active() && !(await psPower(false))) return;
      if (P.mode !== "path" && v === "photoshop" && drawing()) { try { await root.PLTApp.request({ type: "cmd", action: "stop" }, 4000); } catch (e) { notice("PLTの入力をOFFにできないため、切り替えませんでした。", "error"); return; } }
      root.UI.change(P.mode === "path" ? { engine: v } : { freeEngine: v }); P.pvSig = ""; P.pvStale = false; render();
      if (v === "photoshop") await psRead();
    };
    on("engPlt", () => engine("plt")); on("engTip", () => engine("imported")); on("engPs", () => engine("photoshop"));
    on("btnPsRead", psRead); on("btnPsPreview", psPreview); on("btnSizeTest", measureSizes);
    const chk = $("chkPreview"); if (chk) chk.addEventListener("change", () => { P.preview = chk.checked; P.pvSig = ""; render(); });
    const img = $("pvImg"); if (img) img.addEventListener("click", () => { P.zoom = !P.zoom; preview(); });
    // Ctrl+Z は横取りしない。Undoの通知(undoEvent)で早めに確認し、Redoを含む履歴の変化は activeHistoryState.id の確認で検知する
    if (ps.action && ps.action.addNotificationListener) Promise.resolve(ps.action.addNotificationListener(["undoEvent"], () => { P.undoEvents++; setTimeout(watch, 30); })).catch((e) => report("UNDO_LISTENER", "listener", String(e && e.message || e)));
    setInterval(watch, 500); setInterval(() => { preview(); arm(); tickFree(); }, 200);
    render();
  }
  P.onHelperState = function (h, prev) {
    if (P.mode !== "path") return;
    if (h && h.state === "drawing" && h.inputMode !== "path" && root.PLTApp) { root.PLTApp.request({ type: "cmd", action: "stop" }, 4000).catch(() => {}); notice("入力モードが一致しないため、入力をOFFにしました。", "error"); }
    if (h && h.state === "drawing" && (!prev || prev.state !== "drawing")) sendOverlay(true);
    render();
  };
  P.redraw = () => { if (P.mode === "path") sendOverlay(true); };
  P.onConnected = () => { P.overlaySent = ""; P.scSig = ""; sendOverlay(true); arm(true); };
  P.onDisconnected = () => { P.mods = { alt: false, ctrl: false }; ed.cancel(); P.overlaySent = ""; };
  P.diag = () => ({ engine: curEngine(), mode: P.mode, documentId: ed.documentId, pathCount: ed.paths.length, anchorCounts: ed.paths.map((p) => p.anchors.length), error: P.error, calibration: P.bridge && P.bridge.info.calibration, historyStateId: P.lastHid, lastOutput: P.last, checkedCount: P.checked.size, lastModifiers: P.lastMods, undoEventCount: P.undoEvents, resyncCount: P.resyncs, pathSync: pathSync(), psBrush: { engine: settings().engine, freeEngine: settings().freeEngine, info: P.psInfo, inputOn: !!(P.brush && P.brush.active()), freehand: P.freeLog, last: P.psLog.last, sizeTest: P.sizeTest }, sync: P.bridge && P.bridge.info.trace });
  // PATH_SYNCの原因と対策の記録（実機の実測値は stats と sync を見る）
  const pathSync = () => ({ cause: "推定。v0.9.4実機ログでは6回成功し、Alt操作の直後の1回だけ add が「作業用パス」を作った", fix: "改名に頼らない版番号方式（_r0001…）。指定名にならない場合は setter → duplicate(name) の順で試し、読み戻して確認。Altを離すまで書き込みを待ち、失敗時は修飾キー解放後に1回再試行", retried: P.retried, stats: P.bridge && Object.assign({}, P.bridge.info.stats) });
  // ブラシ取り込み中は履歴の監視などを止める（一時ドキュメントへの切替に反応させない）
  P.hold = (on) => { if (on && (P.busy || P.applying)) return false; P.busy = !!on; return true; };
  P.brushTools = () => { if (drawing()) throw new Error("入力をOFFにしてから取り込んでください。"); return P.brush && P.bridge ? { brush: P.brush, makeLine: P.bridge.tempLine, makePath: P.bridge.tempPath } : null; };
  Object.assign(P, { init, onPen, setMode, render, load, watch, act, onMods, psPreview, psRead, psPower, psOn: () => !!(P.brush && P.brush.active()), measureSizes, tickFree, freePs, history, preview, confirmLine, arm, onShortcutFailed, toggleCheck, targets });
  root.PathUI = P;
})(typeof window !== "undefined" ? window : globalThis);
