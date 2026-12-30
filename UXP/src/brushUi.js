// 取り込みブラシの管理画面（描画ページの「取り込み」）: 一覧・選択・削除・取り込み直し・筆先と線のプレビュー。
//  描画は StampRaster が行う。ここは保存データを読み込んで StampRaster に登録するところまで。
(function (root) {
  const B = { ps: null, store: null, importer: null, brushes: [], broken: 0, busy: false, confirm: "", last: null, shown: "", listed: false, thumbs: new Map(), thumbImgs: new Map(), thumbChain: Promise.resolve(), records: new Map(), loading: new Map(), ready: null };
  const $ = (id) => document.getElementById(id);
  const set = (id, t) => { const e = $(id); if (e) e.textContent = t; if (id === "biStatus") set("biManageStatus", t); };
  const report = (code, msg) => { if (root.Diag) root.Diag.error(code, "brush-import", msg, {}); };
  const settings = () => (root.UI && root.UI.settings) || root.PLTSettings.DEFAULTS;
  const change = (patch) => { if (root.UI && root.UI.change) root.UI.change(patch); };

  // 描画の直前に呼ぶ。読み込み済みなら何もしない
  async function ensure(id) {
    if (!id) throw Object.assign(new Error("取り込みブラシが選ばれていません。"), { errorCode: "BRUSH_ASSET", code: "BRUSH_ASSET" });
    if (root.StampRaster.has(id) && B.records.has(id)) return;
    if (!B.loading.has(id)) B.loading.set(id, (async () => {
      try {
        const { record, alpha, grain, grainError, second, bank } = await B.store.load(id);
        if (grainError) report("BRUSH_GRAIN", "テクスチャのデータを読めません: " + grainError);
        if (root.BrushTip.hash(alpha) !== record.contentHash) throw new Error("筆先データが壊れています（内容が一致しません）");
        B.records.set(id, record);
        root.StampRaster.register(id, { alpha, width: record.tip.width, height: record.tip.height, offsetX: record.tip.offsetX, offsetY: record.tip.offsetY }, { captureSize: record.captureSize, grain, tip2: second, bank, render: record.render || legacyRender(record) });
      } catch (e) { report("BRUSH_ASSET", String(e && e.message || e)); throw Object.assign(new Error("取り込みブラシを読み込めません: " + (e && e.message || e)), { errorCode: "BRUSH_ASSET", code: "BRUSH_ASSET" }); }
      finally { B.loading.delete(id); }
    })());
    return B.loading.get(id);
  }
  // 以前の形式のブラシ: 保存されている間隔・流量・不透明度だけを使う
  const legacyRender = (r) => ({ spacing: r.spacing > 0 ? r.spacing : 25, flow: r.settings && r.settings.flow !== undefined ? r.settings.flow / 100 : 1, opacity: r.settings && r.settings.opacity !== undefined ? r.settings.opacity / 100 : 1 });
  // 管理画面: 名前・取り込み元・互換性（表示だけ。ここで値は変えられない）
  function manage(r) {
    const c = root.BrushImport.compatOf(r), state = root.BrushImport.textureStateOf(r), list = (t, l) => t + ": " + (l.length ? l.join("、") : "なし");
    return [r.name, "取り込み元: Photoshop（元の直径 " + r.originalSize + "px、" + r.capturedAt.slice(0, 10) + "）", "互換性: " + c.level, list("対応", c.supported), list("近似", c.approximate), list("未対応", c.unsupported),
      "テクスチャ: " + root.BrushImport.TEXTURE[state]].concat((r.warnings || []).map((w) => "注意: " + w)).join("\n");
  }
  const summary = (r) => { const c = root.BrushImport.compatOf(r); return "互換性: " + c.level + (c.approximate.length ? "（近似: " + c.approximate.join("、") + "）" : "") + (c.unsupported.length ? " ／未対応: " + c.unsupported.join("、") : ""); };
  function describe(r) {
    const t = r.tip, R = r.render || legacyRender(r), x = r.sourceTexture;
    const lines = ["取り込み元: Photoshop（元の直径 " + r.originalSize + "px、" + r.capturedAt.slice(0, 10) + "）", "筆先 " + t.width + "×" + t.height + "px", "固定値: 間隔 " + R.spacing + "%・流量 " + Math.round((R.flow === undefined ? 1 : R.flow) * 100) + "%・不透明度 " + Math.round((R.opacity === undefined ? 1 : R.opacity) * 100) + "%" + (x ? "・テクスチャ " + (x.name || "") + " " + x.scale + "%" : "")];
    if (r.profileVersion !== 2 && r.profileVersion !== 3) return lines.concat(["以前の形式です。「取り込み直す」を実行してください。"]).join("\n");
    if (r.features) { lines.push("機能ごとの状態:"); for (const f of r.features) lines.push("  " + f.name + ": " + root.BrushImport.STATUS[f.status] + (f.note ? "（" + f.note + "）" : "")); if (r.samples && r.samples.count) lines.push("複数サンプル: " + r.samples.count + "回押して、異なる画像 " + r.samples.distinct + "種"); }
    else lines.push("再現する: " + r.supported.join("、"), "未対応: " + (r.notReproduced.length ? r.notReproduced.join("、") : "なし") + "（取り込み直すと新しい方式になります）");
    const m = r.fit && r.fit.measured;
    if (m) lines.push("テクスチャの掛かり方: " + (m.used ? "Photoshopの実測値を使用（誤差 " + m.error + "／255）" : "実測値は使えず、近似式を使用（" + m.reason + "）"));
    else if (x) lines.push("テクスチャの掛かり方: 近似式（実測には取り込み直しが必要です）");
    return lines.concat(r.warnings.map((w) => "注意: " + w)).join("\n");
  }
  async function jpegOf(data, w, h) {
    const encode = async () => {
      const d = await B.ps.imaging.createImageDataFromBuffer(data, { width: w, height: h, components: 3, colorSpace: "RGB", colorProfile: "sRGB IEC61966-2.1", chunky: true });
      try { return await B.ps.imaging.encodeImageData({ imageData: d, base64: true }); } finally { if (d.dispose) d.dispose(); }
    };
    try { return await encode(); } catch (e) { return await B.ps.core.executeAsModal(encode, { commandName: "PLT 筆先プレビュー" }); }
  }
  async function image(id, data, w, h, cssW) {
    const img = $(id); if (!img) return;
    img.src = "data:image/jpeg;base64," + await jpegOf(data, w, h); img.style.width = cssW + "px"; img.style.height = Math.round(cssW * h / w) + "px"; img.style.display = "block";
  }
  // 一覧用の筆先サムネイル（白地に黒。1個ずつ順に作る）
  const THUMB = 44;
  async function thumbnail(r) {
    const loaded = await B.store.load(r.id), t = r.tip, q = Math.min(1, (THUMB - 4) / Math.max(t.width, t.height)), one = new Float32Array(THUMB * THUMB);
    root.BrushTip.stamp(one, THUMB, THUMB, root.BrushTip.mips({ alpha: loaded.alpha, width: t.width, height: t.height }), THUMB / 2, THUMB / 2, q);
    const rgb = new Uint8Array(THUMB * THUMB * 3); for (let i = 0; i < one.length; i++) rgb.fill(Math.round(255 * (1 - Math.min(1, one[i]))), i * 3, i * 3 + 3);
    return "data:image/jpeg;base64," + await jpegOf(rgb, THUMB, THUMB);
  }
  function wantThumb(r) {
    if (B.thumbs.has(r.id)) return;
    B.thumbs.set(r.id, "");
    B.thumbChain = B.thumbChain.then(async () => {
      const src = await thumbnail(r); B.thumbs.set(r.id, src);
      const img = B.thumbImgs.get(r.id); if (img) img.src = src;
    }).catch((e) => report("BRUSH_THUMB", String(e && e.message || e)));
  }
  const show = (on) => { for (const id of ["biTipImg", "biStrokeImg"]) { const e = $(id); if (e) e.style.display = on ? "block" : "none"; } };
  // 選択中ブラシの筆先と、現在の設定(サイズ・色・AA・間隔・角度・入り抜き)で描いた見本線。実際の描画と同じエンジンを使う
  async function preview() {
    const s = settings(), id = s.tipId;
    if (!id) { show(false); set("biSelected", B.brushes.length ? "ブラシを選んでください。" : "取り込んだブラシはありません。"); set("biInfo", ""); set("biCompat", ""); set("biDiagInfo", ""); return; }
    try { await ensure(id); } catch (e) { show(false); set("biSelected", e.message); return; }
    const r = B.records.get(id), t = r.tip;
    set("biSelected", "選択中: " + r.name);
    set("biInfo", manage(r)); set("biCompat", summary(r)); set("biDiagInfo", describe(r));
    const size = Math.min(40, Math.max(6, s.width)), k = 1, W = 240, H = Math.ceil(size * 2) + 30, line = []; let len = 0;
    for (let i = 0; i <= 200; i++) { const u = i / 200, x = 15 + size / 2 + (W - 30 - size) * u, y = H / 2 + Math.sin(u * Math.PI * 2) * (H - size - 10) / 3; if (i) len += Math.hypot(x - line[i - 1].x, y - line[i - 1].y); line.push({ x, y, s: len }); }
    const e = root.PLTSettings.toEngine(Object.assign({}, s, { width: size }));
    const out = root.StampRaster.render({ line, length: len, widthAt: root.WidthProfile.makeWidthFn({ width: size, taperIn: e.taperIn || undefined, taperOut: e.taperOut || undefined }, len), cfg: root.PLTSettings.stampOf(s), aa: s.aa, color: e.color, docW: W, docH: H });
    const color = e.color, bg = color[0] * 0.3 + color[1] * 0.6 + color[2] * 0.1 > 190 ? 70 : 255, rgb = new Uint8Array(W * H * 3).fill(bg);
    if (out.ok) for (const tl of out.tiles) for (let y = 0; y < tl.height; y++) for (let x = 0; x < tl.width; x++) { const a = tl.rgba[(y * tl.width + x) * 4 + 3] / 255; for (let c = 0; c < 3; c++) rgb[((tl.top + y) * W + tl.left + x) * 3 + c] = Math.round(bg + (color[c] - bg) * a); }
    const q = Math.min(1, 160 / Math.max(t.width, t.height)) * k, tw = Math.max(1, Math.round(t.width * q)) + 8, th = Math.max(1, Math.round(t.height * q)) + 8, one = new Float32Array(tw * th), loaded = await B.store.load(id);
    root.BrushTip.stamp(one, tw, th, root.BrushTip.mips({ alpha: loaded.alpha, width: t.width, height: t.height }), tw / 2, th / 2, q);
    const tipRgb = new Uint8Array(tw * th * 3); for (let i = 0; i < one.length; i++) tipRgb.fill(Math.round(255 * (1 - one[i])), i * 3, i * 3 + 3);
    await image("biTipImg", tipRgb, tw, th, tw); await image("biStrokeImg", rgb, W, H, W);
  }
  function renderList() {
    const box = $("biList"); if (!box) return; box.innerHTML = ""; B.thumbImgs.clear();
    const el = (cls, text) => { const e = document.createElement("div"); e.className = cls; if (text !== undefined) e.textContent = text; return e; };
    for (const r of B.brushes) {
      const sel = settings().tipId === r.id, card = el("bcard" + (sel ? " sel" : "")), img = document.createElement("img"), tx = el("tx"), c = root.BrushImport.compatOf(r);
      img.className = "th"; const src = B.thumbs.get(r.id); if (src) img.src = src; B.thumbImgs.set(r.id, img); wantThumb(r);
      tx.appendChild(el("nm", (sel ? "● " : "") + r.name));
      // どのブラシでも対応する項目は一覧に出さない（全項目は「詳細」のブラシ管理）
      const notable = c.supported.filter((n) => !["間隔", "サイズ", "描画色", "AA（4段階）", "実筆圧と筆圧カーブ", "入り抜き", "スムージング", "保存と再読み込み"].includes(n));
      for (const [label, list] of [["対応", notable], ["近似", c.approximate], ["未対応", c.unsupported]]) if (list.length) tx.appendChild(el("cp", label + "：" + list.join("・")));
      card.appendChild(img); card.appendChild(tx);
      if (sel) {   // 削除は選択中のブラシだけ。2回押して実行する
        const del = el("btn del", B.confirm === "del:" + r.id ? "本当に削除" : "削除");
        del.addEventListener("click", (ev) => { if (ev && ev.stopPropagation) ev.stopPropagation(); return remove().then(renderList); }); card.appendChild(del);
      }
      card.addEventListener("click", () => { if (settings().tipId !== r.id) B.confirm = ""; change({ tipId: r.id }); }); box.appendChild(card);
    }
    if (!B.brushes.length) box.appendChild(el("note", "取り込んだブラシはありません。"));
  }
  // Photoshop直接描画の設定から移行した場合と、ブラシが1つも無い場合の行き先
  function migrateSelection(s) {
    if (!B.listed) return false;
    if (s.psMigrate) {
      const newest = B.brushes.slice().sort((a, b) => String(b.capturedAt).localeCompare(String(a.capturedAt)))[0];
      change(newest ? { engine: "imported", freeEngine: "imported", tipId: newest.id, psMigrate: false } : { psMigrate: false }); return true;
    }
    if (!B.brushes.length && !B.broken && s.tipId) { change({ engine: "plt", freeEngine: "plt", tipId: "" }); return true; }
    return false;
  }
  // UI.render から毎回呼ばれる。取り込みブラシ表示中で、関係する値が変わったときだけ作り直す
  function sync(s) {
    if (!B.store || migrateSelection(s)) return;
    const path = !!(root.PathUI && root.PathUI.mode === "path"), on = (path ? s.engine : s.freeEngine) === "imported";
    const det = $("tipDetail"); if (det) det.style.display = on ? "block" : "none";
    if (!on) return;
    // 筆圧による太さは取り込んだブラシの設定に合わせる（筆圧で太さが変わらないブラシは一定）
    const r = B.brushes.find((x) => x.id === s.tipId), m = r && r.render ? r.render.sizePressureMin : undefined;
    if (m !== undefined) {
      const min = m === null ? 100 : Math.round(m * 100), patch = {};
      if (s.tipMin !== min || s.tipMax !== 100) Object.assign(patch, { tipMin: min, tipMax: 100 });
      if (Object.keys(patch).length) { change(patch); return; }
    }
    const sig = JSON.stringify([B.brushes.map((r) => r.id), s.tipId, B.confirm, s.width, s.color, s.aa, s.taperIn, s.taperOut, B.records.has(s.tipId)]);
    if (sig === B.shown) return; B.shown = sig; renderList(); clearTimeout(B.timer); B.timer = setTimeout(() => preview().catch((e) => report("BRUSH_PREVIEW", String(e && e.message || e))), 150);
  }
  async function refresh() { const l = await B.store.list(); B.listed = true; B.brushes = l.brushes; B.broken = l.broken.length; if (B.broken) set("biStatus", "読み込めないブラシデータが" + B.broken + "件あります（他のブラシは使えます）。"); B.shown = ""; renderList(); sync(settings()); }
  async function guard(fn) {
    if (B.busy) return; B.busy = true;
    const hold = (on) => { if (root.PathUI && root.PathUI.hold) return root.PathUI.hold(on); return true; };
    try { if (!hold(true)) { set("biStatus", "他の処理中です。終わってから実行してください。"); return; } try { await fn(); } finally { hold(false); } }
    finally { B.busy = false; }
  }
  // replace: 取り込み直しで置き換える対象（新しい保存に成功してから消す）
  const doImport = (replace) => guard(async () => {
    const wait = "取り込みが終わるまでPhotoshopを操作しないでください。";
    set("biStatus", "取り込み中… " + wait);
    try {
      const h = root.PathUI && root.PathUI.brushTools && root.PathUI.brushTools(); if (!h) throw new Error("準備中です。数秒後にもう一度押してください。");
      const res = await B.importer.capture({ brush: h.brush, makeLine: h.makeLine, captureSize: 256, progress: (t) => set("biStatus", "取り込み中… " + t + "\n" + wait) });
      const old = replace && B.brushes.find((x) => x.id === replace), name = ($("biName") && $("biName").value || "").trim() || (old ? old.name : "");
      const rec = root.BrushImport.record(res, name);
      const same = B.brushes.filter((x) => x.contentHash === rec.contentHash && x.id !== replace).length;
      await B.store.save(rec, res.shot.alpha, res.grain ? res.grain.alpha : null, { second: res.second, bank: res.bank });
      if (old) { await B.store.remove(old.id); B.records.delete(old.id); root.StampRaster.unregister(old.id); }
      B.last = { ok: true, at: rec.capturedAt, state: res.state, deterministic: res.deterministic, tip: { width: rec.tip.width, height: rec.tip.height }, stats: res.stats, settings: res.settings, profile: res.profile, supported: res.supported, unsupported: res.unsupported, render: res.render, fit: res.fit, texture: rec.sourceTexture, clean: res.clean, optionLog: res.optionLog, textureError: res.textureError, refError: res.refError, warnings: res.warnings, features: res.features, samples: res.samples, dualFit: res.dualFit, secondError: res.secondError };
      await refresh(); change({ tipId: rec.id });
      set("biStatus", (old ? "取り込み直しました。" : "取り込みました。") + (same ? "同じ内容の筆先が" + same + "件あります。" : "") + (res.state.ok ? "Photoshopの状態は元のままです。" : "警告: Photoshopの状態が変わりました（" + res.state.failed.join("、") + "）。"));
    } catch (e) {
      const d = e && e.detail; B.last = { ok: false, error: String(e && e.message || e), code: e && e.code, detail: d || null };
      set("biStatus", "取り込めませんでした: " + (e && e.message || e) + (d && d.state && !d.state.ok ? "\n警告: 次の状態が戻っていません: " + d.state.failed.join("、") : "")); report(e && e.code || "BRUSH_IMPORT", String(e && e.message || e));
    }
  });
  // 取り返せない操作は2回押しで実行
  function twice(key, msg) { if (B.confirm === key) { B.confirm = ""; return true; } B.confirm = key; set("biStatus", msg); return false; }
  const reimport = () => { const id = settings().tipId; if (!id) return; if (twice("re:" + id, "Photoshopの現在のブラシで置き換えます。もう一度押してください。")) return doImport(id); };
  const remove = () => guard(async () => {
    const id = settings().tipId; if (!id || !twice("del:" + id, "削除するには、もう一度「削除」を押してください。")) return;
    await B.store.remove(id); B.records.delete(id); root.StampRaster.unregister(id); B.thumbs.delete(id); change({ tipId: "" }); set("biStatus", "削除しました。"); await refresh();
  });
  async function exportPng() {
    const id = settings().tipId; if (!id) return;
    try {
      const uxp = require("uxp").storage, got = await B.store.load(id), file = await uxp.localFileSystem.getFileForSaving("plt_tip_" + got.record.contentHash + ".png", { types: ["png"] }); if (!file) return;
      const t = got.record.tip, png = root.PngEncoder.encodePNG(root.BrushTip.toRGBA(got.alpha), t.width, t.height);
      await file.write(png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength), { format: uxp.formats.binary }); set("biStatus", "PNGを保存しました。");
    } catch (e) { set("biStatus", "PNGを保存できませんでした: " + (e && e.message || e)); }
  }
  // Photoshopの元ブラシとPLTの画素を同じ条件で取り出し、ZIP 1個に保存する（一時ドキュメントのみ使用）
  const exportPixels = () => guard(async () => {
    const id = settings().tipId, out = (t) => set("biCompareStatus", t); if (!id) return out("取り込みブラシを選んでください。");
    try {
      await ensure(id);
      const h = root.PathUI && root.PathUI.brushTools && root.PathUI.brushTools(); if (!h || !h.makePath) throw new Error("準備中です。数秒後にもう一度押してください。");
      const uxp = require("uxp").storage, file = await uxp.localFileSystem.getFileForSaving("plt_pixel_compare.zip", { types: ["zip"] }); if (!file) return;
      out("描いています…（1分ほどかかります。Photoshopを操作しないでください）");
      const got = await B.store.load(id);
      const res = await root.BrushProbe.run({ ps: B.ps, importer: B.importer, brush: h.brush, makePath: h.makePath, settings: settings(), record: got.record, alpha: got.alpha, grain: got.grain, second: got.second, bank: got.bank, progress: (n, all) => out("描いています… " + n + "/" + all) });
      const zip = root.PngEncoder.zip(res.files);
      await file.write(zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength), { format: uxp.formats.binary });
      B.compare = res.summary;
      out("保存しました（plt_pixel_compare.zip）。このZIPを送ってください。" + (res.summary.state.ok ? "" : "\n警告: Photoshopの状態が戻っていません: " + res.summary.state.failed.join("、")));
    } catch (e) { B.compare = { error: String(e && e.message || e) }; out("失敗: " + B.compare.error); report("BRUSH_PROBE", B.compare.error); }
  });
  function init(ps, deps) {
    const u = deps || { fs: require("uxp").storage.localFileSystem, binary: require("uxp").storage.formats.binary };
    B.ps = ps; B.store = root.BrushStore.create({ fs: u.fs, binary: u.binary }); B.importer = root.BrushImport.create({ ps });
    const press = (id, f) => root.Widgets.press($(id), f);
    press("btnPixelExport", exportPixels);
    press("btnBrushImport", () => doImport("")); press("btnBrushReimport", reimport); press("btnBrushDelete", remove); press("btnBrushPng", exportPng);
    B.ready = refresh().catch((e) => { set("biStatus", "保存済みブラシを読めません: " + (e && e.message || e)); report("BRUSH_LIST", String(e && e.message || e)); });
    return B.ready;
  }
  root.BrushUI = { init, ensure, sync, state: B, diag: () => ({ engine: root.StampRaster && root.StampRaster.ENGINE, count: B.brushes.length, broken: B.broken, selected: B.records.get(settings().tipId) ? { tip: B.records.get(settings().tipId).tip, stats: B.records.get(settings().tipId).stats } : null, lastImport: B.last, render: B.records.get(settings().tipId) ? B.records.get(settings().tipId).render || null : null, fit: B.records.get(settings().tipId) ? B.records.get(settings().tipId).fit || null : null, compare: B.compare || null }) };
  if (typeof module !== "undefined" && module.exports) module.exports = root.BrushUI;
})(typeof window !== "undefined" ? window : globalThis);
