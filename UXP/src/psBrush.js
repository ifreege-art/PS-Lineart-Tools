// Photoshopブラシでのストロークと、ブラシ情報の読み取り調査。
//  ストロークは公式DOM(PathItem.strokePath / ToolType.BRUSH)。使うブラシはPhotoshopで選択中のもの。
//  PLTが変えるのは直径と描画色だけ。currentToolOptions 全体を保存し、直径だけを書き換えて書き戻し、読み戻して確認する
//  （Photoshop 24.7.2 の実機で 21.5px の書き込み・読み戻し・復元を確認）。
(function (root) {
  const err = (code, msg, stage) => Object.assign(new Error(msg), { code, stage: stage || "brush" });
  const num = (v) => (typeof v === "number" ? v : v && typeof v._value === "number" ? v._value : null);
  // ツール設定の記述子から、実在する項目だけを取り出す（無い項目は作らない）
  function describeOptions(o) {
    if (!o || typeof o !== "object") return null;
    const b = o.brush || {}, out = {};
    for (const [k, v] of [["diameter", b.diameter], ["hardness", b.hardness], ["angle", b.angle], ["roundness", b.roundness], ["spacing", b.spacing], ["opacity", o.opacity], ["flow", o.flow]]) if (num(v) !== null) out[k] = num(v);
    if (o.mode && o.mode._value) out.mode = String(o.mode._value);
    return Object.keys(out).length ? out : null;
  }
  // 診断用: 値の構造だけを要約する（配列は件数と先頭、長い文字列は省略）
  function shape(v, depth) {
    if (Array.isArray(v)) return { length: v.length, head: v.slice(0, 5).map((x) => shape(x, depth + 1)) };
    if (v && typeof v === "object") { if (depth > 5) return "…"; const o = {}; for (const k of Object.keys(v).slice(0, 30)) o[k] = shape(v[k], depth + 1); return o; }
    return typeof v === "string" ? (/[\\/]/.test(v) ? "(省略:区切り文字を含む文字列)" : v.slice(0, 60)) : v;
  }
  const VOLATILE = ["textClickPoint", "interfaceIconFrameDimmed"];   // 操作のたびに変わる表示用の値は比較しない
  const stable = (v) => (Array.isArray(v) ? "[" + v.map(stable).join() + "]" : v && typeof v === "object" ? "{" + Object.keys(v).filter((k) => !VOLATILE.includes(k)).sort().map((k) => k + ":" + stable(v[k])).join() + "}" : typeof v === "number" ? String(Math.round(v * 100) / 100) : String(v));
  const diff = (a, b) => [...new Set([...Object.keys(a || {}), ...Object.keys(b || {})])].filter((k) => !VOLATILE.includes(k) && stable((a || {})[k]) !== stable((b || {})[k]));
  const copy = (v) => JSON.parse(JSON.stringify(v));
  const BRUSH_TOOL = "paintbrushTool";
  function create(o) {
    const ps = o.ps, app = ps.app;
    const toolId = () => { try { return app.currentTool ? String(app.currentTool.id) : null; } catch (e) { return null; } };
    const appProp = async (name) => { const r = await ps.action.batchPlay([{ _obj: "get", _target: [{ _property: name }, { _ref: "application", _enum: "ordinal", _value: "targetEnum" }] }], {}); return r && r[0] ? r[0][name] : undefined; };
    // 読み取り専用。取得できなければ options は null
    async function info() {
      let options = null, error = "";
      try { options = await appProp("currentToolOptions"); } catch (e) { error = String(e && e.message || e); }
      return { toolId: toolId(), brush: describeOptions(options), raw: options ? shape(options, 0) : null, error };
    }
    const rgbOf = () => { const c = app.foregroundColor.rgb; return [c.red, c.green, c.blue]; };
    const same = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1);
    function solid(rgb) {
      const C = (app && app.SolidColor) || ps.SolidColor || (app.foregroundColor && app.foregroundColor.constructor);
      if (typeof C !== "function") throw err("COLOR_API_UNAVAILABLE", "描画色を設定する機能が利用できません");
      const c = new C(); c.rgb.red = rgb[0]; c.rgb.green = rgb[1]; c.rgb.blue = rgb[2]; return c;
    }
    // modal内で呼ぶ。前景色だけを一時的に変え、終了時に戻す（自分が設定した値のままの場合のみ）
    async function withColor(hex, fn, log) {
      const want = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)), before = rgbOf(), rec = { colorRestored: true };
      app.foregroundColor = solid(want);
      try {
        if (!same(rgbOf(), want)) throw err("COLOR_NOT_APPLIED", "描画色をPhotoshopに設定できませんでした");
        return await fn();
      } finally {
        if (same(rgbOf(), want) && !same(before, want)) { app.foregroundColor = solid(before); rec.colorRestored = same(rgbOf(), before); }
        if (log) log(rec);
      }
    }
    // modal内で呼ぶ: レイヤーを選択して、そのパスをブラシでストロークする
    async function stroke(doc, layer, pathItem, simulate) {
      doc.activeLayers = [layer];
      const sel = doc.activeLayers;
      if (!sel || sel.length !== 1 || sel[0].id !== layer.id) throw err("LAYER_SELECT_FAILED", "描き込むレイヤーを選択できませんでした");
      const tool = ps.constants.ToolType && ps.constants.ToolType.BRUSH;
      if (tool === undefined || !pathItem || typeof pathItem.strokePath !== "function") throw err("STROKE_API_UNAVAILABLE", "パスの境界線を描く機能が利用できません");
      await pathItem.strokePath(tool, !!simulate);
    }
    // ---- ツール設定（ブラシサイズ） ----
    const needBrushTool = () => { if (toolId() !== BRUSH_TOOL) throw err("BRUSH_TOOL_REQUIRED", "Photoshopでブラシツール（B）を選んでください。"); };
    async function options() {
      const v = await appProp("currentToolOptions");
      if (!v || !v.brush || num(v.brush.diameter) === null) throw err("SIZE_UNREADABLE", "ブラシの直径を読み取れません");
      return v;
    }
    async function play(desc) {
      const r = await ps.action.batchPlay([desc], {});
      if (r && r[0] && r[0]._obj === "error") throw err("BRUSH_COMMAND_FAILED", String(r[0].message || r[0].result));
    }
    const writeOptions = (v) => play({ _obj: "set", _target: [{ _ref: BRUSH_TOOL }], to: copy(v) });
    const resized = (v, size) => { const n = copy(v); if (n.brush.diameter && typeof n.brush.diameter === "object") n.brush.diameter._value = size; else n.brush.diameter = size; return n; };
    // modal内: 直径だけを変え、他の設定が変わっていないことを確認する。失敗したら元に戻して例外
    async function applySize(orig, size) {
      const next = resized(orig, size); let why = "", changed = [];
      try { await writeOptions(next); changed = diff(await options(), next); } catch (e) { why = String(e && e.message || e); }
      if (!why && !changed.length) return true;
      let restored = false; try { if (diff(await options(), orig).length) await writeOptions(orig); restored = !diff(await options(), orig).length; } catch (e) { why += " / 復元: " + (e && e.message || e); }
      throw Object.assign(err("SIZE_NOT_APPLIED", "ブラシサイズをPhotoshopに設定できませんでした" + (restored ? "（ブラシ設定は元のままです）。" : "。ブラシ設定が変わった可能性があります。ブラシプリセットを選び直してください。") + "「PLTのサイズを適用」をOFFにするとPhotoshop側のサイズで描けます。"), { detail: { error: why, changed, restored } });
    }
    const differs = (a, b) => Math.abs(a - b) > 0.001;
    // modal内で呼ぶ。サイズを一時的に変え、終了後に元の設定全体へ戻す。size=null は何もしない
    async function withSize(size, fn, log) {
      if (!size) return fn();
      needBrushTool(); const orig = await options(), rec = { requested: size, before: num(orig.brush.diameter), written: null, applied: false, restored: true, conflict: false, brushBefore: copy(orig.brush) };
      const write = differs(rec.before, size);
      if (write) { try { await applySize(orig, size); } catch (e) { rec.restored = !!(e.detail && e.detail.restored); if (log) log(Object.assign(rec, e.detail)); throw e; } rec.written = size; }
      const applied = await options(); rec.applied = true; rec.readBack = num(applied.brush.diameter); rec.brushApplied = copy(applied.brush);
      try { return await fn(); }
      finally {
        try {
          const now = await options(); rec.brushAfterStroke = copy(now.brush);
          if (write) {
            if (differs(num(now.brush.diameter), rec.readBack)) { rec.conflict = true; rec.restored = false; }   // 途中で利用者が変えた値は上書きしない
            else { await writeOptions(orig); const back = await options(); rec.brushRestored = copy(back.brush); rec.changed = diff(back, orig); rec.restored = !rec.changed.length; }
          }
        } catch (e) { rec.restored = false; rec.error = String(e && e.message || e); }
        if (log) log(rec);
      }
    }
    // modal内で呼ぶ: 今ある項目だけを一時的に書き換え、終了後に元の設定全体へ戻す（無い項目は追加しない）。
    // 書き換えられなかった場合は元に戻し、fn(false) で続行する
    async function withOptions(patch, fn, log) {
      needBrushTool(); const orig = await options(), next = copy(orig), rec = { applied: false, keys: [], restored: true };
      for (const k of Object.keys(patch)) if (k in next) {
        if (next[k] && typeof next[k] === "object" && "_value" in next[k]) next[k]._value = patch[k]; else next[k] = patch[k];
        rec.keys.push(k);
      }
      // テクスチャや変化をOFFにすると、Photoshopは関連する項目を返さなくなる。書き換えた項目の値だけを確認する
      try { await writeOptions(next); const got = await options(); rec.changed = rec.keys.filter((k) => stable(got[k]) !== stable(next[k])); rec.applied = !rec.changed.length; } catch (e) { rec.error = String(e && e.message || e); }
      if (!rec.applied) try { if (diff(await options(), orig).length) await writeOptions(orig); } catch (e) { rec.restored = false; }
      try { return await fn(rec.applied); }
      finally {
        try { if (rec.applied) { await writeOptions(orig); rec.restored = !diff(await options(), orig).length; } } catch (e) { rec.restored = false; rec.error = String(e && e.message || e); }
        if (log) log(rec);
      }
    }
    // modal内で呼ぶ。設定を mutate で書き換え、verify で読み戻して確認できた時だけ fn(true)。終了後は元の設定全体へ戻す
    async function withRewrite(mutate, verify, fn, log) {
      needBrushTool(); const orig = await options(), next = copy(orig), rec = { applied: false, restored: true };
      mutate(next);
      try { await writeOptions(next); rec.applied = !!verify(await options()); } catch (e) { rec.error = String(e && e.message || e); }
      if (!rec.applied) try { if (diff(await options(), orig).length) await writeOptions(orig); } catch (e) { rec.restored = false; }
      try { return await fn(rec.applied); }
      finally {
        try { if (rec.applied) await writeOptions(orig); rec.restored = !diff(await options(), orig).length; } catch (e) { rec.restored = false; rec.error = String(e && e.message || e); }
        if (log) log(rec);
      }
    }
    // ---- フリーハンド（Photoshopが直接描く）: 入力ONで適用し、入力OFFで元に戻す ----
    let session = null;
    const hexRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const modal = (name, fn) => ps.core.executeAsModal(fn, { commandName: name });
    function setColor(rgb) { if (!same(rgbOf(), rgb)) app.foregroundColor = solid(rgb); if (!same(rgbOf(), rgb)) throw err("COLOR_NOT_APPLIED", "描画色をPhotoshopに設定できませんでした"); }
    async function setSize(base, size) { if (differs(num(base.brush.diameter), size)) await applySize(base, size); return options(); }
    async function on(size, hex) {
      needBrushTool();
      return modal("PLT ブラシ入力ON", async () => {
        if (session) return null;
        const original = await options(), colorBefore = rgbOf(), colorSet = hexRgb(hex);
        try { setColor(colorSet); const applied = await setSize(original, size); session = { original, applied, colorBefore, colorSet, conflict: false, colorConflict: false }; }
        catch (e) { if (same(rgbOf(), colorSet)) setColor(colorBefore); throw e; }
        return { requested: size, before: num(original.brush.diameter), readBack: num(session.applied.brush.diameter) };
      });
    }
    // 入力ON中にPLT側のサイズ/色を変えた場合
    async function update(size, hex) {
      if (!session || toolId() !== BRUSH_TOOL) return null;
      return modal("PLT ブラシ設定", async () => {
        const cur = await options(); if (diff(cur, session.applied).length) session.conflict = true;   // Photoshop側で変更されていた
        const rgb = hexRgb(hex);
        if (!same(rgb, session.colorSet)) { if (!same(rgbOf(), session.colorSet)) session.colorConflict = true; setColor(rgb); session.colorSet = rgb; }
        session.applied = await setSize(cur, size);
        return { requested: size, readBack: num(session.applied.brush.diameter), conflict: session.conflict };
      });
    }
    // 入力ON中にPhotoshopでブラシを選び直した場合: 選んだブラシを新しい復元先にして、PLTのサイズを適用する
    async function rebase(size) {
      if (!session || toolId() !== BRUSH_TOOL) return null;
      return modal("PLT ブラシ設定", async () => {
        const cur = await options(); if (!diff(cur, session.applied).length) return null;
        const keep = !differs(num(cur.brush.diameter), num(session.applied.brush.diameter));   // サイズを持たないプリセットは、元の直径を引き継ぐ
        session.original = keep ? resized(cur, num(session.original.brush.diameter)) : cur; session.conflict = false;
        session.applied = await setSize(cur, size);
        return { requested: size, before: num(session.original.brush.diameter), readBack: num(session.applied.brush.diameter) };
      });
    }
    async function off() {
      if (!session) return null; needBrushTool();
      return modal("PLT ブラシ入力OFF", async () => {
        const s = session; if (!s) return null;
        const rec = { restored: true, conflict: false, colorRestored: true, colorConflict: false };
        try {
          if (s.colorConflict || !same(rgbOf(), s.colorSet)) rec.colorConflict = !same(rgbOf(), s.colorBefore); else setColor(s.colorBefore);
        } catch (e) { rec.colorRestored = false; }
        try {
          const cur = await options();
          if (diff(cur, s.original).length) {
            const changed = diff(cur, s.applied);
            if (s.conflict || changed.length) { rec.conflict = true; rec.restored = false; rec.changed = changed; }   // 利用者の変更を古い値で上書きしない
            else { await writeOptions(s.original); rec.changed = diff(await options(), s.original); rec.restored = !rec.changed.length; }
          }
        } catch (e) { rec.restored = false; rec.error = String(e && e.message || e); }
        session = null; return rec;
      });
    }
    // Photoshop側でのブラシ選択の通知
    const onSelect = (cb) => ps.action.addNotificationListener(["select"], (ev, d) => { const t = d && d._target && d._target[0]; if (t && t._ref === "brush") cb(); });
    return { info, withColor, withSize, withOptions, withRewrite, on, update, rebase, off, active: () => !!session, stroke, onSelect, toolId };
  }
  const api = { create, describeOptions, shape, diff };
  if (typeof module !== "undefined" && module.exports) module.exports = api; root.PSBrush = api;
})(typeof window !== "undefined" ? window : globalThis);
