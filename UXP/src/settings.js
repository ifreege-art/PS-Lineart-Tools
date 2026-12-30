// 利用者設定（純粋ロジック＋保存）。UIの値を検証・正規化し、エンジン(StrokeCommit)設定とHelper設定へ変換する。
// 保存先: localStorage（UXPのドキュメント化されたAPI）を主、プラグインのデータフォルダ内 settings.json を副（getDataFolder）。どちらも失敗しても動作は継続し、既定値で起動する。
// ※ 実機(Photoshop 2023/UXP)での保存・復元は未確認。
(function (root) {
  const KEY = "plt.settings.v2";
  const LIMITS = { widthMin: 0.5, widthMax: 200, taperLenMax: 500 };   // 線幅: エンジンは0〜500を受理、Helperは0.05〜200。UIはHelperの範囲に合わせ0.5〜200px
  const DEFAULTS = { freeEngine: "plt", engine: "plt", deleteAfter: true, showUndo: false, shortcut: "ctrl+alt+enter", color: "#000000", accent: "#2f6fbf", uiScale: 100, density: "normal", tipId: "", tipMax: 100, tipMin: 0, minWidth: 0, v: 3, width: 3.5, smooth: { enabled: true, amount: 40, follow: 60, pressure: 30 }, pressure: true, pressureGamma: 1, aa: "aa1", target: "selected", taperIn: { len: 0, strength: 100 }, taperOut: { len: 0, strength: 100 }, advanced: false, diag: false, dev: false };   // main は sanitize で補う
  // メイン画面に出す任意項目（サイズ・AA・入力ON/OFFは常に表示）
  const MAIN_DEFAULTS = { color: true, pressure: true, smooth: true, target: true, curve: true, taperIn: true, taperOut: true, minWidth: true, follow: false, pressSmooth: false };
  const sanitizeMain = (o) => { if (o && typeof o.taper === "boolean") o = Object.assign({ taperIn: o.taper, taperOut: o.taper }, o); const r = {}; for (const k in MAIN_DEFAULTS) r[k] = o && typeof o[k] === "boolean" ? o[k] : MAIN_DEFAULTS[k]; return r; };
  const hex = (v, d) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : d);
  const ENGINES = ["plt", "imported", "photoshop"];   // PLT標準 / 取り込みブラシ / Photoshop直接描画
  const engineOf = (v) => (ENGINES.includes(v) ? v : "plt");
  const bounded = (v, lo, hi, d) => { const x = num(v); return isFinite(x) ? r2(clamp(x, lo, hi)) : d; };
  const SHORTCUTS = ["ctrl+alt+enter", "ctrl+shift+enter", "alt+shift+enter", "off"];
  const AA = ["aa0", "aa1", "aa2", "aa3"];   // なし/弱/中/強
  // 旧値の移行: v0.11.0の std/smooth/max と、それ以前の none/weak/mid/strong（新IDは旧値と重ならないので二重移行しない）
  const AA_OLD = { none: "aa0", std: "aa1", smooth: "aa1", max: "aa2", weak: "aa1", mid: "aa1", strong: "aa1" };
  const num = (v) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const r2 = (v) => Math.round(v * 100) / 100;
  function sanitizeSmooth(t, d) { const o = t && typeof t === "object" ? t : {}, n = (v, def) => { const x = num(v); return isFinite(x) ? Math.round(clamp(x, 0, 100)) : def; }; return { enabled: typeof o.enabled === "boolean" ? o.enabled : d.enabled, amount: n(o.amount, d.amount), follow: n(o.follow, d.follow), pressure: n(o.pressure, d.pressure) }; }
  function sanitizeTaper(t, d) { const o = t && typeof t === "object" ? t : {}; const len = num(o.len), st = num(o.strength); return { len: isFinite(len) ? r2(clamp(len, 0, LIMITS.taperLenMax)) : d.len, strength: isFinite(st) ? Math.round(clamp(st, 0, 100)) : d.strength }; }
  // 任意の入力→常に有効な設定オブジェクト（不正値は既定値）
  // 描画ページの項目順（縦長・横長で共通）。増えた項目は既定の位置の後ろに補う
  const ITEMS = ["brush", "size", "color", "aa", "pressure", "curve", "minWidth", "taperIn", "taperOut", "smooth", "target", "follow", "pressSmooth"];
  function sanitizeOrder(o) {
    const out = [];
    for (const k of Array.isArray(o) ? o : []) if (ITEMS.includes(k) && !out.includes(k)) out.push(k);
    ITEMS.forEach((k, i) => { if (!out.includes(k)) out.splice(i ? out.indexOf(ITEMS[i - 1]) + 1 : 0, 0, k); });
    return out;
  }
  // パスの表示色（Helperが描くPLTのパス・アンカー・ハンドル）。並びは path_overlay.h の col[] と同じ
  const PATH_COLORS = { line: "#008cff", anchorFill: "#ffffff", anchorStroke: "#003c8c", selFill: "#ff7800", selStroke: "#003c8c", handleLine: "#008cff", handleTip: "#ffffff" };
  const sanitizeColors = (o) => { const r = {}; for (const k in PATH_COLORS) r[k] = hex(o && o[k], PATH_COLORS[k]); return r; };
  const colorList = (s) => Object.keys(PATH_COLORS).map((k) => sanitizeColors(s && s.pathColors)[k].slice(1)).join(",");
  const PAGES = ["Draw", "Detail", "Diag", "Set"];
  // 通常の画面から外した Photoshop直接描画 が保存されていた場合の移行。取り込みブラシが選ばれていれば取り込み、なければPLT標準。
  // 取り込み済みがあるのに未選択の場合は、ブラシ一覧の読込後に brushUi が選ぶ（psMigrate）。ブラシの保存データは変更しない
  function migrate(o) {
    if (!o || typeof o !== "object" || (o.engine !== "photoshop" && o.freeEngine !== "photoshop")) return o;
    const r = Object.assign({}, o), to = typeof o.tipId === "string" && o.tipId ? "imported" : "plt";
    for (const k of ["engine", "freeEngine"]) if (r[k] === "photoshop") { r[k] = to; if (to === "plt") r.psMigrate = true; }
    r.psNotice = true; return r;
  }
  function sanitize(o) {
    const s = o && typeof o === "object" ? o : {}, d = DEFAULTS, w = num(s.width);
    return { v: 8, order: sanitizeOrder(s.order), pathColors: sanitizeColors(s.pathColors), page: PAGES.includes(s.page) ? s.page : "Draw", psMigrate: s.psMigrate === true, psNotice: s.psNotice === true, minWidth: Math.round(bounded(s.minWidth, 0, 100, 0)), freeEngine: engineOf(s.freeEngine), engine: engineOf(s.engine), tipId: typeof s.tipId === "string" && /^pltb-[0-9a-z-]+$/.test(s.tipId) ? s.tipId : "", tipMax: Math.round(bounded(s.tipMax, 10, 200, 100)), tipMin: bounded(s.tipMin, 0, 100, 0), deleteAfter: typeof s.deleteAfter === "boolean" ? s.deleteAfter : d.deleteAfter, showUndo: typeof s.showUndo === "boolean" ? s.showUndo : d.showUndo, shortcut: SHORTCUTS.includes(s.shortcut) ? s.shortcut : d.shortcut, smooth: sanitizeSmooth(s.smooth, d.smooth), width: isFinite(w) ? r2(clamp(w, LIMITS.widthMin, LIMITS.widthMax)) : d.width, pressure: typeof s.pressure === "boolean" ? s.pressure : d.pressure, pressureGamma: isFinite(num(s.pressureGamma)) ? r2(clamp(num(s.pressureGamma), 0.3, 3)) : d.pressureGamma,
      aa: AA.includes(s.aa) ? s.aa : AA_OLD.hasOwnProperty(s.aa) ? AA_OLD[s.aa] : d.aa, target: s.target === "new" || s.target === "selected" ? s.target : d.target,
      taperIn: sanitizeTaper(s.taperIn, d.taperIn), taperOut: sanitizeTaper(s.taperOut, d.taperOut), advanced: typeof s.advanced === "boolean" ? s.advanced : d.advanced, dev: typeof s.dev === "boolean" ? s.dev : d.dev, diag: typeof s.diag === "boolean" ? s.diag : d.diag, main: sanitizeMain(s.v >= 7 ? s.main : Object.assign({}, s.main, { curve: true, taper: true, taperIn: true, taperOut: true, minWidth: true })),
      color: hex(s.color, d.color), accent: hex(s.accent, d.accent), uiScale: isFinite(num(s.uiScale)) ? Math.round(clamp(num(s.uiScale), 80, 120) / 10) * 10 : d.uiScale, density: s.density === "compact" ? "compact" : "normal" };
  }
  const stampOf = (s) => ({ tipId: s.tipId });   // ブラシ固有の値は取り込んだアセット側が持つ
  // エンジン設定（StrokeCommit.render/renderTiled の settings）。入り/抜きは長さ0=なし。強さ100%=端が点、0%=テーパーなし(minRatio=1-強さ)
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(String(h || "#000000").slice(i, i + 2), 16));
  function toEngine(s) {
    const tp = (t) => (t.len > 0 ? { length: t.len, minRatio: 1 - t.strength / 100, curve: 1 } : null);
    const e = { aa: s.aa, color: rgb(s.color), pressureCurve: { min: 0, gamma: s.pressureGamma || 1 }, taperIn: tp(s.taperIn), taperOut: tp(s.taperOut) };
    if (s.freeEngine !== "imported" && s.minWidth > 0) e.pressureCurve.min = s.minWidth / 100;   // PLT標準の最小径（取り込みブラシはPhotoshopの設定を使う）
    if (s.freeEngine === "imported") { e.stamp = stampOf(s); e.pressureCurve.min = (s.tipMin || 0) / 100; if (s.tipMax !== undefined && s.tipMax !== 100) e.pressureCurve.max = s.tipMax / 100; }   // フリーハンドが取り込みブラシのときだけ
    return e;
  }
  // Helperへ送る設定（フラットJSON。Helperが検証して適用し、settingsAckで返す）
  const toHelper = (s) => ({ colorR: rgb(s.color)[0], colorG: rgb(s.color)[1], colorB: rgb(s.color)[2], baseWidthPx: s.width, pressureEnabled: s.freeEngine === "imported" || s.pressure, pressureGamma: s.pressureGamma, smoothEnabled: s.smooth.enabled, smoothAmount: s.smooth.amount, smoothFollow: s.smooth.follow, pressureSmooth: s.smooth.pressure, aa: s.aa, taperInLen: s.taperIn.len, taperInStrength: s.taperIn.strength, taperOutLen: s.taperOut.len, taperOutStrength: s.taperOut.strength });
  const stepWidth = (cur, delta) => sanitize({ width: Math.round((cur + delta) * 2) / 2 }).width;   // 0.5刻みで増減
  // 保存・読込
  function backend() { try { return typeof localStorage !== "undefined" ? localStorage : null; } catch (e) { return null; } }
  async function dataFile(create, name) { name = name || "settings.json"; try { const fs = require("uxp").storage.localFileSystem, folder = await fs.getDataFolder(); return create ? await folder.createFile(name, { overwrite: true }) : await folder.getEntry(name); } catch (e) { return null; } }
  async function load(opts) {
    const ls = (opts && opts.storage) || backend(); let raw = null, src = "default";
    try { if (ls) { raw = ls.getItem(KEY); if (raw) src = "localStorage"; } } catch (e) { raw = null; }
    if (!raw && !(opts && opts.noFile)) { try { const f = await dataFile(false); if (f) { raw = await f.read(); if (raw) src = "file"; } } catch (e) { raw = null; } }
    let parsed = null; try { parsed = raw ? JSON.parse(raw) : null; } catch (e) { parsed = null; src = "default(壊れた設定を破棄)"; }
    const s = sanitize(migrate(parsed)); return { settings: s, source: src };
  }
  async function save(s, opts) {
    const text = JSON.stringify(sanitize(s)); let ok = false; const ls = (opts && opts.storage) || backend();
    try { if (ls) { ls.setItem(KEY, text); ok = true; } } catch (e) { /* 副保存へ */ }
    if (!(opts && opts.noFile)) { try { const f = await dataFile(true); if (f) { await f.write(text); ok = true; } } catch (e) { /* 無視 */ } }
    return ok;
  }
  // ---- 接続コード(token)の保存（初回ペアリング後は毎回の入力不要）。診断レポートには含めない ----
  const TKEY = "plt.pair.v1";
  async function loadToken(opts) {
    const ls = (opts && opts.storage) || backend(); try { const r = ls && ls.getItem(TKEY); if (r) { const t = JSON.parse(r).token; if (typeof t === "string" && t.length >= 8) return t; } } catch (e) { /* 副保存へ */ }
    if (!(opts && opts.noFile)) { try { const f = await dataFile(false, "pair.json"); if (f) { const t = JSON.parse(await f.read()).token; if (typeof t === "string" && t.length >= 8) return t; } } catch (e) { /* なし */ } }
    return "";
  }
  async function saveToken(t, opts) {
    const text = JSON.stringify({ token: String(t || "") }), ls = (opts && opts.storage) || backend(); let ok = false;
    try { if (ls) { ls.setItem(TKEY, text); ok = true; } } catch (e) { /* */ }
    if (!(opts && opts.noFile)) { try { const f = await dataFile(true, "pair.json"); if (f) { await f.write(text); ok = true; } } catch (e) { /* */ } }
    return ok;
  }
  // ---- 設定のHelperとの同期（リビジョン付き）。送信→settingsAck を受けてから「適用済み」とする。ストロークはHelperが紐づけたrevの設定でラスタライズする ----
  function createSync(o) {
    const S = { rev: 0, appliedRev: 0, pending: false, error: "", sent: new Map(), engine: new Map() };
    let dirty = false, inflight = false, timer = null; const T = o.timers || { setTimeout: setTimeout.bind(globalThis), clearTimeout: clearTimeout.bind(globalThis) };
    async function run() {
      if (inflight) { dirty = true; return; } inflight = true; dirty = false; let tries = 0;
      for (;;) {
        const snap = sanitize(o.get()), rev = ++S.rev; S.sent.set(rev, snap); S.engine.set(rev, toEngine(snap)); for (const k of [...S.engine.keys()]) if (k < rev - 64) { S.engine.delete(k); S.sent.delete(k); }
        S.pending = true; if (o.onChange) o.onChange();
        try { const ack = await o.request(Object.assign({ type: "settings", rev }, toHelper(snap)), 3000); if (ack.ok) { S.appliedRev = rev; S.error = ""; S.pending = dirty; if (o.onApplied) o.onApplied(rev, snap); } else { S.error = ack.reason || ack.code || "拒否されました"; S.pending = false; } break; }
        catch (e) { S.error = e && e.message || String(e); if (e && e.code === "NOT_CONNECTED") { S.pending = true; break; } if (++tries >= 3) { S.pending = false; break; } }
      }
      inflight = false; if (o.onChange) o.onChange(); if (dirty) run();
    }
    S.push = (immediate) => { S.pending = true; T.clearTimeout(timer); timer = T.setTimeout(run, immediate ? 0 : 120); };
    S.engineFor = (rev) => S.engine.get(rev) || null;
    S.appliedSettings = () => S.sent.get(S.appliedRev) || null;
    S.isSynced = () => !S.pending && S.appliedRev === S.rev && !S.error;
    return S;
  }
  const api = { ITEMS, PATH_COLORS, colorList, migrate, createSync, loadToken, saveToken, KEY, LIMITS, DEFAULTS, MAIN_DEFAULTS, AA, SHORTCUTS, sanitize, toEngine, stampOf, toHelper, stepWidth, load, save };
  if (typeof module !== "undefined" && module.exports) module.exports = api; root.PLTSettings = api;
})(typeof window !== "undefined" ? window : globalThis);
