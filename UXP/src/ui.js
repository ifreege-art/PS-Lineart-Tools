// 通常画面のUI（描画設定・操作ボタン・状態表示）。UXPパネルが唯一の利用者向け操作画面。
//  ・ボタンは実際のHelper処理に接続: 押す → cmd要求(requestId) → HelperのcmdAck → Helperの状態通知(helperState) を受けてから表示を更新する（押しただけで表示は変えない）
//  ・設定はリビジョン付きでHelperへ送り、settingsAck を受けてから「適用済み」とする。描画モード中でも変更でき、次のストロークから反映（ストロークごとに settingsRev が紐づく）
(function () {
  const $ = (id) => document.getElementById(id), S = window.PLTSettings, M = window.UIModel, W = window.Widgets;
  const UI = { settings: S.sanitize({}), helper: null, busy: false, page: "Draw", scroll: {}, colorOpen: false, drag: null, layoutSig: "", widthSig: "", smpSig: "", noticeAt: 0, settingsSource: "default", ready: false, showPair: false };
  const PAGES = ["Draw", "Detail", "Diag", "Set"], PATH_PALETTE = ["#008cff", "#ffffff", "#000000", "#003c8c", "#ff7800", "#e0202a", "#12a150", "#f2c200", "#d63cc4", "#7a7a7a"], COLORS = ["#000000", "#404040", "#808080", "#ffffff", "#c8102e", "#1f4fd1", "#12813a", "#6b3f1d"], ACCENTS = ["#2f6fbf", "#2e8b57", "#8a4fbf", "#c2571a", "#b03a5b", "#4a7a86"];
  let busyTimer = null, saveTimer = null, noticeTimer = null;
  UI.sync = S.createSync({ get: () => UI.settings, request: (m, t) => window.PLTApp.request(m, t), onChange: () => render(), onApplied: (rev) => { if (window.PLTApp) window.PLTApp.logSetting("Helperに適用 rev=" + rev); } });

  function notice(text, level) {
    UI.noticeAt = Date.now(); const el = $("uiNotice"); if (!el) return;
    el.textContent = text || ""; if (text && (level === "error" || level === "warn")) UI.lastError = { at: new Date().toTimeString().slice(0, 5), text }; el.style.color = level === "error" ? "#f77" : level === "ok" ? "#6c6" : "#ffb000";
    clearTimeout(noticeTimer); if (text) noticeTimer = setTimeout(() => { el.textContent = ""; }, 60000);
  }
  const recentNotice = (ms) => Date.now() - UI.noticeAt < ms && !!($("uiNotice") && $("uiNotice").textContent);
  const status = () => (window.PLTApp ? window.PLTApp.status() : { connected: false });
  function setBusy(on) { UI.busy = on; clearTimeout(busyTimer); if (on) busyTimer = setTimeout(() => { UI.busy = false; render(); }, 6000); render(); }

  function render() {
    const raw = status(), st = Object.assign({}, raw, { targetPref: UI.settings.target }), m = M.derive(st), set = (id, t) => { const e = $(id); if (e) e.textContent = t; };
    const cur = UI.settings; W.setAccent(cur.accent);
    const s = $("uiStatus"); if (s) { s.textContent = m.text; s.className = "status " + m.level; if (s.style) { s.style.backgroundColor = m.level === "active" ? cur.accent : ""; s.style.color = m.level === "active" ? W.textOn(cur.accent) : ""; } } set("uiDetail", m.detail);
    const pf = psFree(), pfOn = pf && window.PathUI.psOn();
    if (pf) {
      m.buttons.start = !pfOn; m.buttons.stop = pfOn;
      if (s) { s.textContent = pfOn ? "入力ON（Photoshopブラシ）" : "入力OFF（Photoshopブラシ）"; s.className = "status " + (pfOn ? "active" : "ok"); s.style.backgroundColor = pfOn ? cur.accent : ""; s.style.color = pfOn ? W.textOn(cur.accent) : ""; }
      set("uiDetail", pfOn ? "PLTのサイズと色を適用中です。「入力OFF」で元の設定に戻します。" : "「入力ON」でPLTのサイズと色を適用します。OFFのままでもPhotoshopの設定で描けます。");
    }
    set("uiState", "Helper状態: " + (st.helper ? st.helper.state + " / " + st.helper.phase + (st.helper.viewFresh === false && st.helper.viewWhy ? " / " + st.helper.viewWhy : "") : "-")); set("uiRoute", "ペン先の判定: " + ((st.helper && st.helper.route) || "-") + "　／　直近のペン押下: " + ((st.helper && st.helper.penRoute) || "-")); set("uiConn", m.lines.conn); set("uiDoc", m.lines.doc); set("uiCal", m.lines.cal); set("uiMode", m.lines.mode); set("uiTarget", m.lines.target);
    const sy = UI.sync; set("uiSync", !st.connected ? "設定: Helperに接続すると適用されます" : sy.error ? "設定: Helperに適用できません（" + sy.error + "）" : sy.pending || sy.appliedRev !== sy.rev ? "設定: Helperに適用中…" : "設定: Helperに適用済み (rev " + sy.appliedRev + ")");
    const en = (id, on) => W.enable($(id), on && !UI.busy);
    en("btnCalib", m.buttons.calib); en("btnAccept", m.buttons.accept); W.enable($("btnCancel"), m.buttons.cancel); en("btnStart", m.buttons.start); en("btnStop", m.buttons.stop);
    const cb = $("btnCalib"); if (cb) cb.textContent = (st.helper && st.helper.calValid) ? "位置合わせ（ずれる場合のみ）" : "校正する";
    const cr = $("calibRow"); if (cr) cr.style.display = (st.connected && st.helper && (!st.helper.calValid || st.helper.phase === "calib" || st.helper.phase === "review")) ? "flex" : "none";   // 校正は必要なときだけ通常画面に出す
    const hs = st.helper ? st.helper.state : "disconnected", modeBusy = hs === "drawing" || hs === "starting" || hs === "stopping";
    const eff = sy.appliedSettings() || UI.settings;   // 強調表示は「Helperに適用済み」の値（押しただけで確定表示にしない）
    const hsOn = pf ? pfOn : hs === "drawing" || hs === "starting";   // ON/OFF は色と文字の両方で示す（Helperの実状態）
    W.toggle($("btnStart"), "on", hsOn, "入力ON"); W.toggle($("btnStop"), "off", !hsOn && (pf || st.connected), "入力OFF");
    const tog = (id, on, label) => { const e = $(id); if (!e) return; W.select(e, on); if (label !== undefined) e.textContent = (on ? "● " : "") + label; };
    tog("aaNone", eff.aa === "aa0"); tog("aaWeak", eff.aa === "aa1"); tog("aaMid", eff.aa === "aa2"); tog("aaStrong", eff.aa === "aa3");
    W.toggle($("prOn"), "on", eff.pressure, "ON"); W.toggle($("prOff"), "off", !eff.pressure, "OFF"); W.toggle($("smOn"), "on", eff.smooth.enabled, "ON"); W.toggle($("smOff"), "off", !eff.smooth.enabled, "OFF");
    const gm = eff.pressureGamma || 1; tog("curSoft", gm < 0.9); tog("curStd", gm >= 0.9 && gm <= 1.1); tog("curHard", gm > 1.1);
    if (window.BrushUI && window.BrushUI.sync) window.BrushUI.sync(cur);
    tog("tgtSel", UI.settings.target === "selected"); tog("tgtNew", UI.settings.target === "new");
    // 使えない項目はグレー＋理由
    const reason = (id, text) => { const e = $(id); if (e) { e.textContent = text; e.style.display = text ? "block" : "none"; } };
    const usable = (ids, on) => ids.forEach((i) => W.enable($(i), on));
    const smOk = cur.smooth.enabled, prOk = cur.pressure || cur.freeEngine === "imported";
    usable(["sl_smAmount", "smAmount", "sl_smFollow", "smFollow"], smOk); reason("whyAmount", smOk ? "" : "手振れ補正がOFF"); reason("whyFollow", smOk ? "" : "手振れ補正がOFF");
    usable(["sl_smPress", "smPress"], smOk && prOk); reason("whyPress", !prOk ? "筆圧がOFF" : !smOk ? "手振れ補正がOFF" : "");
    usable(["curSoft", "curStd", "curHard"], prOk); usable(["sl_minWidth", "minWidth"], prOk); reason("whyMin", prOk ? "" : "筆圧がOFF"); reason("whyCurve", prOk ? "" : "筆圧がOFF");
    usable(["sl_tiStr", "tiStr"], cur.taperIn.len > 0); usable(["sl_toStr", "toStr"], cur.taperOut.len > 0); reason("whyTaper", cur.taperIn.len > 0 && cur.taperOut.len > 0 ? "" : "強さは長さが0より大きいとき有効");
    usable(["tgtSel", "tgtNew"], !modeBusy); reason("whyTarget", modeBusy ? "入力をOFFにすると変更できます" : "");
    for (const n of PAGES) { const pg = $("page" + n); if (pg) pg.style.display = UI.page === n ? "block" : "none"; W.select($("nav" + n), UI.page === n); }
    tog("denNormal", cur.density === "normal"); tog("denCompact", cur.density === "compact");
    appClass(); renderSupport(st, m);
    const sw = $("swatch"); if (sw) sw.style.backgroundColor = cur.color; const cb2 = $("colorBox"); if (cb2) cb2.style.display = UI.colorOpen ? "block" : "none";
    COLORS.forEach((c, i) => { const e = $("col" + i); if (e) { e.style.backgroundColor = c; if (e.classList) e.classList.toggle("sel", c === cur.color); } });
    ACCENTS.forEach((c, i) => { const e = $("acc" + i); if (e) { e.style.backgroundColor = c; if (e.classList) e.classList.toggle("sel", c === cur.accent); } });
    const dev = $("devTools"); if (dev) dev.style.display = cur.dev ? "block" : "none";
    if ($("delOn")) { W.select($("delOn"), cur.deleteAfter); W.select($("delOff"), !cur.deleteAfter); }
    { const su = $("chkShowUndo"); if (su) su.checked = !!cur.showUndo; for (const [i, key] of S.SHORTCUTS.entries()) if ($("sc" + i)) W.select($("sc" + i), cur.shortcut === key); }
    if (window.PathUI) window.PathUI.render(); layout(); fit();
    for (const k in S.PATH_COLORS) { const e = $("pc_" + k); if (e) { e.style.backgroundColor = cur.pathColors[k]; if (e.classList) e.classList.toggle("sel", UI.colorTarget === k); } }
    PATH_PALETTE.forEach((c, i) => { const e = $("pcp" + i); if (e) e.style.backgroundColor = c; });
    set("uiTool", "Photoshopのツール: " + ((window.PLTApp && window.PLTApp.toolId && window.PLTApp.toolId()) || "-"));
    const pb = $("pairBox"); if (pb) pb.style.display = (!st.hasToken || st.linkState === "authFailed" || UI.showPair) ? "block" : "none";
  }

  // 項目の配置: 利用者の順番で並べ、表示を外した項目は詳細へ「移動」する（同じ設定の部品を複製しない）。横長では順番を保って2列に分ける
  const ELS = { brush: "itBrush", size: "itSize", color: "itColor", aa: "itAA", pressure: "itPressure", curve: "itCurve", minWidth: "itMin", taperIn: "itTaperIn", taperOut: "itTaperOut", smooth: "itSmooth", target: "itTarget", follow: "itFollow", pressSmooth: "itPressSmooth" };
  const WEIGHT = { brush: 2, size: 1, color: 1, aa: 4, taperIn: 2, taperOut: 2, smooth: 2 }, FULL = ["brush", "size", "color", "aa"];
  const shown = (k) => !(k in UI.settings.main) || UI.settings.main[k];
  function layout() {
    const s = UI.settings, path = !!(window.PathUI && PathUI.mode === "path"), imported = (path ? s.engine : s.freeEngine) === "imported", lay = UI.lay || "n";
    const sig = JSON.stringify([s.main, s.order, lay, path, imported]); if (sig === UI.layoutSig) return; UI.layoutSig = sig;
    const left = $("colLeft"), right = $("colRight"), adv = $("advItems"), list = $("orderList"); if (!left || !adv || !left.appendChild) return;
    const vis = s.order.filter(shown), off = (k) => (path && ["pressure", "curve", "minWidth", "smooth", "follow", "pressSmooth"].includes(k)) || (imported && (k === "pressure" || k === "minWidth"));
    const cut = lay === "w" ? W.splitAt(vis.map((k) => (off(k) ? 0 : k === "brush" && imported ? 8 : WEIGHT[k] || 1))) : vis.length;
    vis.forEach((k, i) => { const e = $(ELS[k]); if (!e) return; (i < cut ? left : right).appendChild(e); if (e.classList) e.classList.toggle("half", lay === "m" && !FULL.includes(k)); });
    for (const k of s.order) { const e = $(ELS[k]); if (e && !shown(k)) { adv.appendChild(e); if (e.classList) e.classList.toggle("half", false); } const row = $("ord_" + k); if (row && list && list.appendChild) list.appendChild(row); }
  }
  function move(k, d) {
    const o = UI.settings.order.slice(), i = o.indexOf(k), j = i + d; if (i < 0 || j < 0 || j >= o.length) return;
    o[i] = o[j]; o[j] = k; change({ order: o });
  }
  function fit() {   // パネルの幅と高さで配置を決め、AA見本をカード内寸に合わせて描き直す
    const sc = $("scroller"), ap = $("app"); if (!sc) return; const w = sc.clientWidth || window.innerWidth || 0, h = window.innerHeight || (ap && ap.clientHeight) || 0; if (!w) return;
    const m = W.layoutMode(w, h), colW = m.lay === "w" ? w / 2 - 6 : w; UI.lay = m.lay; UI.shortH = m.shortH; UI.twoUp = m.twoUp;
    appClass(); layout();
    const aa2 = colW < 320, cls = W.widthClass(colW * 100 / Math.max(92, UI.settings.uiScale)).replace(" w-aa2", "") + (aa2 ? " w-aa2" : ""); if (cls !== UI.widthSig) { UI.widthSig = cls; sc.className = cls; }
    const cols = aa2 ? 2 : 4, card = $("aaWeak"), measured = card && card.clientWidth;
    const scale = W.sampleScale(measured || Math.min(colW - 16, 380 * UI.settings.uiScale / 100) / cols - 4), sig = scale + UI.settings.color;
    if (sig === UI.smpSig) return; UI.smpSig = sig;
    for (const [id, lv] of [["aaNone", "aa0"], ["aaWeak", "aa1"], ["aaMid", "aa2"], ["aaStrong", "aa3"]]) W.drawSample($(id + "Smp"), lv, scale, W.hexRgb(UI.settings.color));
  }
  function appClass() {
    const ap = $("app"), c = UI.settings; if (!ap) return;
    const cls = "z" + c.uiScale + (c.density === "compact" ? " compact" : "") + " lay-" + (UI.lay || "n") + (UI.shortH ? " short-h" : "") + (UI.twoUp ? " two-up" : "");
    if (ap.className !== cls) ap.className = cls;
  }
  // サポート画面: 接続状態・版番号・位置合わせ・直近のエラー
  function renderSupport(st, m) {
    const set = (id, t) => { const e = $(id); if (e) e.textContent = t; }, h = st.helper;
    const bad = st.linkState === "authFailed" || (st.connected && (!st.uiControl || st.helperVersion !== M.REQUIRED_HELPER));
    const conn = bad ? "エラー" : st.connected ? "接続中" : st.hasToken && st.linkState !== "idle" ? "再接続中" : "未接続";
    const e = $("mConn"); if (e) { e.textContent = (conn === "接続中" ? "● " : conn === "再接続中" ? "… " : "× ") + conn; e.className = "status " + (conn === "接続中" ? "ok" : conn === "エラー" ? "error" : "warn"); }
    set("mVer", "パネル v" + M.REQUIRED_HELPER + " ／ Helper " + (st.helperVersion ? "v" + st.helperVersion : "-") + (st.connected ? (bad ? "（版が合いません）" : "（互換）") : ""));
    set("mReconnect", st.linkState === "authFailed" ? "接続コードが違います。「接続コードを入力し直す」を使ってください。" : bad ? "版が合いません。Photoshopを閉じてZIP内の「インストール.bat」を実行し、起動し直してください。" : st.connected ? "" : "再接続しても接続できないときは、PLTHelper.exe を起動するか、Windowsに再ログインしてください。");
    set("mCal", m.lines.cal);
    set("mAbout", "PS Lineart Tools Beta v" + M.REQUIRED_HELPER + "\nHelper " + (st.helperVersion ? "v" + st.helperVersion : "未接続"));
    set("mError", UI.lastError ? UI.lastError.at + "  " + UI.lastError.text : h && h.state === "error" && h.errCode ? M.advice(h.errCode) : "エラーはありません。");
    W.enable($("btnAlign"), m.buttons.calib && !UI.busy); W.enable($("btnAlignAccept"), m.buttons.accept && !UI.busy); W.enable($("btnAlignCancel"), m.buttons.cancel); W.enable($("btnReconnect"), !!st.hasToken);
  }
  function showPage(n) {   // ページごとのスクロール位置を保持し、最後に使ったタブを保存する
    const sc = $("scroller"); if (sc) UI.scroll[UI.page] = sc.scrollTop || 0; UI.page = n; if (UI.settings.page !== n) change({ page: n }); else render(); if (sc) { sc.scrollTop = UI.scroll[n] || 0; setTimeout(() => { sc.scrollTop = UI.scroll[n] || 0; }, 0); }
  }

  // 数値欄とスライダーで扱う値（定義は Widgets.SLIDERS）。同じ設定は settings の1か所だけで持つ
  const part = (key, sub) => ({ get: () => UI.settings[key][sub], patch: (v) => ({ [key]: Object.assign({}, UI.settings[key], { [sub]: v }) }) });
  const channel = (i) => ({ get: () => W.hexRgb(UI.settings.color)[i], patch: (v) => { const c = W.hexRgb(UI.settings.color); c[i] = v; return { color: W.rgbHex(c) }; } });
  const VALUES = { setWidth: { get: () => UI.settings.width, patch: (v) => ({ width: v }) }, smAmount: part("smooth", "amount"), smFollow: part("smooth", "follow"), smPress: part("smooth", "pressure"),
    tiLen: part("taperIn", "len"), tiStr: part("taperIn", "strength"), toLen: part("taperOut", "len"), toStr: part("taperOut", "strength"),
    minWidth: { get: () => UI.settings.minWidth, patch: (v) => ({ minWidth: v }) },
    uiScale: { get: () => UI.settings.uiScale, patch: (v) => ({ uiScale: v }) }, colR: channel(0), colG: channel(1), colB: channel(2) };
  function applyControls() {
    if (window.BrushUI && BrushUI.state) BrushUI.state.shown = "";   // 質感の表示は自動値なので取り込みブラシ側で描き直す
    const c = UI.settings, v = (id, t) => { const e = $(id); if (e && document.activeElement !== e) e.value = t; };
    for (const id in VALUES) { const def = W.SLIDERS[id], x = VALUES[id].get(); v(id, String(x)); const sl = $("sl_" + id); if (sl && !(UI.drag && UI.drag.id === id)) sl.value = W.toPos(def, x); }
    v("colHex", c.color); v("accHex", c.accent); for (const k in S.PATH_COLORS) v("pch_" + k, c.pathColors[k]);
    for (const k in c.main) { const e = $("show_" + k); if (e) e.checked = c.main[k]; }
    const cs = $("chkSelected"); if (cs) cs.checked = c.target === "selected"; const cd = $("chkDev"); if (cd) cd.checked = c.dev;
  }
  // 描画に効くキー。変わったら新しいrevを作る（ストロークはrevの設定で描くため、取り込みブラシの項目も含める）
  const HELPER_KEYS = ["width", "pressure", "pressureGamma", "aa", "taperIn", "taperOut", "smooth", "color", "freeEngine", "tipId", "tipMax", "tipMin", "minWidth"];
  function commit(before) {   // 確定: 保存 → 変化があればHelperへ送信(リビジョン付き)
    clearTimeout(saveTimer); saveTimer = setTimeout(() => { S.save(UI.settings).catch(() => {}); }, 300);
    if (HELPER_KEYS.some((k) => JSON.stringify(before[k]) !== JSON.stringify(UI.settings[k]))) UI.sync.push(false);
    if (JSON.stringify(before.pathColors) !== JSON.stringify(UI.settings.pathColors) && window.PathUI && window.PathUI.redraw) window.PathUI.redraw();
    if (before.target !== UI.settings.target && window.PLTApp) window.PLTApp.logSetting("target=" + UI.settings.target);
  }
  function change(patch) {   // 設定の更新: 検証 → 画面反映 → 保存 → Helperへ送信
    const before = UI.settings; UI.settings = S.sanitize(Object.assign({}, before, patch)); applyControls(); commit(before); render();
  }
  // スライダー操作中(input)は数値表示だけ更新し、離した時(change)に確定して1回だけ送る。changeが来ない場合は0.6秒後に確定
  function slide(id, final) {
    const sl = $("sl_" + id); if (!sl || sl.disabled) return; const def = W.SLIDERS[id], value = W.fromPos(def, Number(sl.value));
    if (!UI.drag && Number(sl.value) === W.toPos(def, VALUES[id].get())) return;   // つまみが動いていない（プログラムからの値設定）は無視
    if (!UI.drag || UI.drag.id !== id) { if (UI.drag) finish(); if (final && value === VALUES[id].get()) return; UI.drag = { id, before: UI.settings, timer: null }; }
    clearTimeout(UI.drag.timer); UI.drag.value = value;
    if (id !== "uiScale") UI.settings = S.sanitize(Object.assign({}, UI.settings, VALUES[id].patch(value)));   // UIサイズは操作中に画面が動かないよう確定時に適用
    const n = $(id); if (n) n.value = String(value); const sw = $("swatch"); if (sw) sw.style.backgroundColor = UI.settings.color;
    if (final) finish(); else UI.drag.timer = setTimeout(finish, 600);
  }
  function finish() {
    const d = UI.drag; if (!d) return; clearTimeout(d.timer); UI.drag = null;
    if (d.id === "uiScale") UI.settings = S.sanitize(Object.assign({}, UI.settings, { uiScale: d.value }));
    applyControls(); commit(d.before); render();
  }
  const numField = (id, apply) => { const e = $(id); if (!e) return; e.addEventListener("change", () => { const n = Number(String(e.value).trim()); if (isFinite(n) && String(e.value).trim() !== "") apply(n); else { e.value = ""; applyControls(); } render(); }); };
  const smooth = (p) => Object.assign({}, UI.settings.smooth, p);

  const psFree = () => !!(window.PathUI && window.PathUI.freePs && window.PathUI.freePs());
  async function command(action) {
    if (psFree() && (action === "startDraw" || action === "stop")) { await window.PathUI.psPower(action === "startDraw"); render(); return; }   // Photoshopが直接描く（Helperは使わない）
    if (UI.busy && action !== "cancelCalib") return; const st = status();
    if (!st.connected) { notice(M.advice("NOT_CONNECTED"), "error"); return; }
    const pathMode = !!(window.PathUI && window.PathUI.mode === "path");
    if (action === "startDraw" && pathMode && !st.pathSupported) { notice("このHelperはパスモードに対応していません。ZIP内の「インストール.bat」を実行してください。", "error"); return; }
    if (action === "startDraw" || action === "startCalib") {
      if (!st.docOpen) { notice("Photoshopでドキュメントを開いてから操作してください。", "warn"); return; }
      if (action === "startDraw") {
        if ((pathMode ? UI.settings.engine : UI.settings.freeEngine) === "imported" && !UI.settings.tipId) { notice("取り込みブラシが選ばれていません。ブラシ一覧から選んでください。", "warn"); return; }
        if (!(st.helper && st.helper.calValid)) { notice("先に座標の校正を行ってください。", "warn"); return; }
        if (!pathMode && UI.settings.target === "selected" && window.LayerTarget) {   // 開始前に描画先を確認し、使えない理由をその場で表示（Helperへは送らない）
          const r = LayerTarget.inspectSelected(); if (!r.ok) { notice(M.advice(r.code), "warn"); return; }
        }
        if (!UI.sync.isSynced()) UI.sync.push(true);   // 最新設定がHelperに適用済みであることを確認してから開始
      }
    }
    notice("", "ok"); setBusy(true);
    try {
      if (action === "startDraw") { for (let i = 0; i < 20 && !UI.sync.isSynced(); i++) { await new Promise((r) => setTimeout(r, 100)); if (UI.sync.error) break; } if (!UI.sync.isSynced()) throw Object.assign(new Error("設定をHelperに適用できませんでした"), { code: "SETTINGS_NOT_APPLIED" }); }
      const ack = await window.PLTApp.request(action === "startDraw" ? { type: "cmd", action, inputMode: pathMode ? "path" : "freehand" } : { type: "cmd", action }, 4000);
      if (!ack.ok) { setBusy(false); notice(M.advice(ack.code) !== M.ADVICE_DEFAULT ? M.advice(ack.code) : (ack.reason || "操作できませんでした。"), "warn"); return; }
      // 受理。表示の更新はHelperの状態通知(helperState)で行う。通知が来ない場合のみ、状態を再取得する
      setTimeout(async () => { if (UI.busy) { try { await window.PLTApp.request({ type: "cmd", action: "getState" }, 3000); } catch (e) { /* 下のタイマーで解除 */ } } }, 1200);
    } catch (e) {
      setBusy(false); notice(e && e.code === "TIMEOUT" ? M.advice("TIMEOUT") : e && e.code === "SETTINGS_NOT_APPLIED" ? "設定をHelperに適用できませんでした。接続を確認してやり直してください。" : (M.advice(e && e.code) !== M.ADVICE_DEFAULT ? M.advice(e.code) : "操作できませんでした。接続を確認してください。"), "error");
    }
  }

  function friendlyStop(reason) {
    const r = String(reason || ""); if (!r || /描画先が無効|UXP接続|IPC|終了|再開始|校正を確定|パネルの停止|校正の消去/.test(r)) return null;
    if (/Escape/.test(r)) return "Escapeキーで描画モードを停止しました。"; if (/緊急停止/.test(r)) return "緊急停止で描画モードを停止しました。";
    if (/前面/.test(r)) return "Photoshopが前面でなくなったため、描画モードを停止しました。"; if (/10分|120秒/.test(r)) return "しばらくペン入力がなかったため、描画モードを停止しました。";
    if (/ウィンドウ|移動/.test(r)) return "Photoshopのウィンドウが動いたため、描画モードを停止しました。再校正してください。"; if (/ドキュメント/.test(r)) return "ドキュメントが切り替わったため、描画モードを停止しました。";
    if (/モニター/.test(r)) return "モニター構成が変わったため、描画モードを停止しました。"; return "描画モードを停止しました。";
  }
  UI.onHelperState = function (m) {   // Helperの実状態を受信 → 表示更新。遷移に応じて案内
    const prev = UI.helper; UI.helper = m; UI.busy = false; clearTimeout(busyTimer); if (window.PathUI) window.PathUI.onHelperState(m, prev);
    if (prev) {
      if ((m.rejected || 0) > (prev.rejected || 0)) notice(m.inputMode === "path" ? "画面の位置を更新中だったため、直前のペン操作は反映していません。少し待ってからもう一度操作してください。" : "画面の位置を更新中だったため、直前の線は描いていません。少し待ってからもう一度描いてください。", "warn");
      const was = prev.state === "drawing" || prev.state === "starting", is = m.state === "drawing" || m.state === "starting";
      if (was && !is && !recentNotice(5000)) { if (prev.state === "starting" && m.state !== "drawing") notice(M.advice(m.errCode) !== M.ADVICE_DEFAULT ? M.advice(m.errCode) : "描画モードを開始できませんでした。描画先のレイヤーを確認してください。", "warn"); else { const t = friendlyStop(m.stopReason); if (t) notice(t, "ok"); } }
      if (prev.calValid && !m.calValid && m.calKind === "none" && m.phase === "idle" && !recentNotice(5000)) notice("座標の再校正が必要です。「校正する」を押してください。" + (m.calWhy ? "（" + m.calWhy + "）" : ""), "warn");
      if (prev.phase === "review" && m.phase === "idle" && m.calValid && !recentNotice(3000)) notice(m.autoView ? "校正を保存しました。以後はズーム・パンしても再校正は不要です。" : "校正しました。" + (m.calWhy ? m.calWhy + "。" : ""), m.autoView ? "ok" : "warn");
    }
    render();
  };
  UI.onConnected = function (hasCmd) { UI.showPair = false; if (hasCmd) { UI.sync.push(true); if (framesOn()) sendFrames(); } notice(hasCmd ? "Helperに接続しました。" : "Helperに接続しましたが、古いHelperのためパネルから操作できません。", hasCmd ? "ok" : "error"); render(); };
  const framesOn = () => !!($("chkFrames") && $("chkFrames").checked);
  async function sendFrames() { try { await window.PLTApp.request({ type: "cmd", action: framesOn() ? "framesOn" : "framesOff" }, 3000); } catch (e) { notice(M.advice("TIMEOUT"), "error"); } }
  UI.notice = notice; UI.render = render; UI.advice = M.advice;

  function bind() {
    const on = (id, f) => W.press($(id), f);
    on("btnCancel", () => command("cancelCalib")); on("btnCalib", () => command("startCalib"));
    on("btnRecover", async () => { UI.busy = false; try { await window.PLTApp.request({ type: "cmd", action: "recover" }, 4000); notice("入力を止めて復旧しました。必要なら「入力ON」を押してください。", "ok"); } catch (e) { notice(M.advice("TIMEOUT"), "error"); } render(); });
    on("btnAccept", () => command("acceptCalib")); on("btnDiag", () => change({ diag: !UI.settings.diag })); const fr = $("chkFrames"); if (fr) fr.addEventListener("change", sendFrames);
    on("curSoft", () => change({ pressureGamma: 0.6 })); on("curStd", () => change({ pressureGamma: 1 })); on("curHard", () => change({ pressureGamma: 1.6 })); on("btnStart", () => command("startDraw")); on("btnStop", () => command("stop"));
    on("prOn", () => change({ pressure: true })); on("prOff", () => change({ pressure: false }));
    for (const [id, v] of [["aaNone", "aa0"], ["aaWeak", "aa1"], ["aaMid", "aa2"], ["aaStrong", "aa3"]]) on(id, () => change({ aa: v }));
    on("smOn", () => change({ smooth: smooth({ enabled: true }) })); on("smOff", () => change({ smooth: smooth({ enabled: false }) }));
    for (const id in VALUES) {
      const def = W.SLIDERS[id], sl = $("sl_" + id);
      if (sl) { const [lo, hi] = W.range(def); sl.min = lo; sl.max = hi; if (sl.setAttribute) { sl.setAttribute("min", lo); sl.setAttribute("max", hi); } sl.addEventListener("input", () => slide(id, false)); sl.addEventListener("change", () => slide(id, true)); }
      numField(id, (n) => change(VALUES[id].patch(W.snap(def, n))));
    }
    on("swatch", () => { UI.colorOpen = !UI.colorOpen; render(); });
    COLORS.forEach((c, i) => on("col" + i, () => change({ color: c }))); ACCENTS.forEach((c, i) => on("acc" + i, () => change({ accent: c })));
    for (const [id, key] of [["colHex", "color"], ["accHex", "accent"]]) { const e = $(id); if (e) e.addEventListener("change", () => { const c = W.hexRgb(e.value); if (c) change({ [key]: W.rgbHex(c) }); else { notice("色は #RRGGBB の形式で入力してください。", "warn"); e.value = UI.settings[key]; } }); }
    on("denNormal", () => change({ density: "normal" })); on("denCompact", () => change({ density: "compact" }));
    for (const n of PAGES) on("nav" + n, () => showPage(n));
    const su = $("chkShowUndo"); if (su) su.addEventListener("change", () => change({ showUndo: su.checked }));
    on("delOn", () => change({ deleteAfter: true })); on("delOff", () => change({ deleteAfter: false }));
    for (const [i, key] of S.SHORTCUTS.entries()) on("sc" + i, () => change({ shortcut: key }));
    on("btnOrder", () => showPage("Set")); on("btnOrderReset", () => change({ order: S.ITEMS.slice(), main: Object.assign({}, S.MAIN_DEFAULTS) }));
    for (const k of S.ITEMS) { on("up_" + k, () => move(k, -1)); on("dn_" + k, () => move(k, 1)); }
    for (const k in S.PATH_COLORS) {
      on("pc_" + k, () => { UI.colorTarget = k; render(); });
      const e = $("pch_" + k); if (e) e.addEventListener("change", () => { const c = W.hexRgb(e.value); if (c) change({ pathColors: Object.assign({}, UI.settings.pathColors, { [k]: W.rgbHex(c) }) }); else { notice("色は #RRGGBB の形式で入力してください。", "warn"); e.value = UI.settings.pathColors[k]; } });
    }
    PATH_PALETTE.forEach((c, i) => on("pcp" + i, () => { if (!UI.colorTarget) { notice("先に、変える項目の色の四角を押してください。", "warn"); return; } change({ pathColors: Object.assign({}, UI.settings.pathColors, { [UI.colorTarget]: c }) }); }));
    on("btnColorReset", () => change({ pathColors: Object.assign({}, S.PATH_COLORS) }));
    on("btnAlign", () => command("startCalib")); on("btnAlignAccept", () => command("acceptCalib")); on("btnAlignCancel", () => command("cancelCalib"));
    on("btnReconnect", () => { if (!(window.PLTApp && window.PLTApp.reconnect && window.PLTApp.reconnect())) notice("接続コードがないため再接続できません。", "warn"); else notice("再接続しています…", "ok"); });
    for (const k in S.MAIN_DEFAULTS) { const e = $("show_" + k); if (e) e.addEventListener("change", () => change({ main: Object.assign({}, UI.settings.main, { [k]: e.checked }) })); }
    try { window.addEventListener("resize", fit); } catch (e) { /* 1秒ごとの render でも追従 */ }
    on("tgtSel", () => change({ target: "selected" })); on("tgtNew", () => change({ target: "new" }));
    on("btnAdv", () => change({ advanced: !UI.settings.advanced }));
    on("btnReset", () => { const c = UI.settings, k = { deleteAfter: c.deleteAfter, showUndo: c.showUndo, shortcut: c.shortcut, accent: c.accent, uiScale: c.uiScale, density: c.density, main: c.main, order: c.order, pathColors: c.pathColors, page: c.page, dev: c.dev, target: UI.settings.target, tipId: c.tipId }; change(Object.assign({}, S.DEFAULTS, k)); });
    on("btnClearCal", async () => { try { const ack = await window.PLTApp.request({ type: "cmd", action: "clearCalib" }, 4000); notice(ack.ok ? "保存した校正を消去しました。「校正する」から校正してください。" : (ack.reason || "消去できませんでした。"), ack.ok ? "ok" : "warn"); } catch (e) { notice(M.advice(e && e.code), "error"); } });
    on("btnRepair", () => { UI.showPair = true; render(); });
    const cd = $("chkDev"); if (cd) cd.addEventListener("change", () => change({ dev: cd.checked }));
  }
  UI.engineSettings = () => S.toEngine(UI.settings);   // 設定リビジョンが不明なときのフォールバック（現在値）
  UI.useSelected = () => UI.settings.target === "selected";
  UI.change = change;

  bind(); applyControls(); render();
  S.load().then((r) => { UI.settings = r.settings; UI.settingsSource = r.source; UI.page = r.settings.page; applyControls(); render(); if (r.settings.psNotice) { notice("Photoshop直接描画は通常の画面から外しました。PLT標準ブラシか取り込みブラシを使います（保存済みのブラシは消していません）。", "warn"); change({ psNotice: false }); } UI.ready = true; UI.sync.push(false); if (window.Diag) Diag.event("settings-loaded", { source: r.source, settings: r.settings }); }).catch(() => { UI.ready = true; });
  setInterval(render, 1000); setInterval(fit, 250);   // ドキュメントの有無などPhotoshop側の変化を反映
  window.UI = UI;
})();
