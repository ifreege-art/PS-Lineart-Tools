// パス線画のレイヤー出力。状態はドキュメント内のレイヤー名から読むため、PhotoshopのUndo/Redoにそのまま追従する。
//  出力レイヤー: "PLT線画 <名前> [plt:<pathId>]"   作業レイヤー: "PLT作業 <名前> [plt-work:<pathId>@<対象レイヤーID>]"
//  この形式の名前のレイヤーだけを置き換え/削除する。利用者のレイヤーは「選択レイヤーへの確定」で追記する以外は変更しない。
(function (root) {
  const OUT_RE = /\[plt:([0-9a-z]+)\]$/, WORK_RE = /\[plt-work:([0-9a-z]+)@(\d+)\]$/;
  const err = (code, msg, stage) => Object.assign(new Error(msg), { code, stage: stage || "output" });
  function create(o) {
    const ps = o.ps, app = ps.app, LT = () => o.layerTarget || root.LayerTarget, PC = () => o.psCommit || root.PSCommit;
    const list = (c) => { const out = []; if (c) for (let i = 0; i < c.length; i++) out.push(c[i]); return out; };
    const walk = (layers, out) => { for (const l of list(layers)) { out.push(l); if (l.layers) walk(l.layers, out); } return out; };
    const docOf = (docId) => { const d = app.activeDocument; if (!d || String(d.id) !== String(docId)) throw err("DOCUMENT_CHANGED", "対象のドキュメントがアクティブではありません。", "document"); return d; };
    // 読み取り専用: このパスの出力/作業レイヤー
    function status(docId, pathId) {
      const d = app.activeDocument; if (!d || String(d.id) !== String(docId)) return { output: null, work: null, target: null, targetId: null };
      const all = walk(d.layers, []); let output = null, work = null, targetId = null;
      for (const l of all) { const n = String(l.name); let m = OUT_RE.exec(n); if (m && m[1] === pathId) output = output || l; m = WORK_RE.exec(n); if (m && m[1] === pathId && !work) { work = l; targetId = Number(m[2]); } }
      return { output, work, targetId, target: targetId === null ? null : all.find((l) => l.id === targetId) || null };
    }
    async function history(doc, name, fn) {
      return ps.core.executeAsModal(async (ctx) => {
        const h = ctx.hostControl, sus = await h.suspendHistory({ documentID: doc.id, name }); let ok = false;
        try { const r = await fn(); ok = true; return r; } finally { await h.resumeHistory(sus, ok); }
      }, { commandName: name });
    }
    const usable = (l) => { const e = LT().eligibility(l); if (!e.ok || l.visible === false) throw err(e.code || "LAYER_HIDDEN", e.ok ? "レイヤー「" + l.name + "」が非表示です。" : e.reason); };
    async function write(doc, layer, crop) {   // PLT専用レイヤーの中身を丸ごと置き換える
      const img = await ps.imaging.createImageDataFromBuffer(crop.rgba, { width: crop.width, height: crop.height, components: 4, colorSpace: "RGB", colorProfile: "sRGB IEC61966-2.1", chunky: true });
      try { await ps.imaging.putPixels({ documentID: doc.id, layerID: layer.id, imageData: img, targetBounds: { left: crop.left, top: crop.top }, replace: true }); }
      finally { if (img.dispose) img.dispose(); }
      const b = layer.bounds;
      if (b && b.right > b.left && (b.left < crop.left || b.top < crop.top || b.right > crop.left + crop.width || b.bottom > crop.top + crop.height)) throw err("OUTPUT_NOT_REPLACED", "線画を正しく書き込めなかったため取り消しました。", "verify");
    }
    // Photoshopブラシ: パスをそのままストロークする。何も描かれなければ失敗
    async function strokeNew(o2, doc, layer, it) {
      await o2.brush.stroke(doc, layer, it.item(), false);
      const b = layer.bounds;
      if (!b || !(b.right > b.left && b.bottom > b.top)) throw err("STROKE_EMPTY", "ブラシで何も描かれませんでした（ブラシの不透明度・流量・モード、選択範囲を確認してください）。", "verify");
    }
    const inBrush = (o2, fn) => (o2.engine === "photoshop" ? o2.brush.withColor(o2.color, () => o2.brush.withSize(o2.size, fn, o2.onSize), o2.onColor) : fn());
    // 選択レイヤーの対象領域の画素（描かれたかの確認用）
    async function pixels(doc, layer, it) {
      const xs = [], ys = []; for (const a of it.path.anchors) for (const k of ["anchor", "leftHandle", "rightHandle"]) { xs.push(a[k + "X"]); ys.push(a[k + "Y"]); }
      const m = it.margin, sourceBounds = { left: Math.max(0, Math.floor(Math.min(...xs) - m)), top: Math.max(0, Math.floor(Math.min(...ys) - m)), right: Math.min(Number(doc.width), Math.ceil(Math.max(...xs) + m)), bottom: Math.min(Number(doc.height), Math.ceil(Math.max(...ys) + m)) };
      if (!(sourceBounds.right > sourceBounds.left && sourceBounds.bottom > sourceBounds.top)) return "";
      const got = await ps.imaging.getPixels({ documentID: doc.id, layerID: layer.id, sourceBounds, componentSize: 8 }), img = got.imageData;
      try { const d = await img.getData(); let h = 0; for (let i = 0; i < d.length; i++) h = (Math.imul(h, 31) + d[i]) | 0; const r = got.sourceBounds || sourceBounds; return [r.left, r.top, img.width, img.height, h].join(); }
      finally { if (img.dispose) img.dispose(); }
    }
    // 新規レイヤー: 1つの履歴にまとめる。パスごとに「新レイヤー作成→書込→パス後処理→旧レイヤー削除」。書込の失敗はそのパスだけ取り消す
    // o2: {docId, items:[{path,label,crop}], finalize(path)}
    async function confirmNew(o2) {
      const doc = docOf(o2.docId), results = [], anyOld = o2.items.some((it) => status(o2.docId, it.path.pathId).output), historyName = anyOld ? "PLT 線画再確定" : "PLT 線画確定";
      try {
        await history(doc, historyName, () => inBrush(o2, async () => {
          for (const it of o2.items) {
            const st = status(o2.docId, it.path.pathId), old = st.output; let layer = null, fatal = false;
            try {
              if (old) usable(old);
              const name = "PLT線画 " + it.label + " [plt:" + it.path.pathId + "]";
              layer = await doc.createPixelLayer({ name }); layer.name = name;
              if (o2.engine === "photoshop") await strokeNew(o2, doc, layer, it); else await write(doc, layer, it.crop);
              if (old) {   // 利用者が変えた不透明度/描画モード/表示と重なり順を引き継ぐ
                layer.opacity = old.opacity; layer.blendMode = old.blendMode; layer.visible = old.visible;
                try { if (layer.move && ps.constants.ElementPlacement) await layer.move(old, ps.constants.ElementPlacement.PLACEBEFORE); } catch (e) { results.push({ pathId: it.path.pathId, warn: "レイヤーの順序を引き継げませんでした" }); }
              }
              await o2.finalize(it.path);
              fatal = true;   // ここから後の失敗は全体を巻き戻す
              if (st.work) await st.work.delete(); if (old) await old.delete();
              results.push({ pathId: it.path.pathId, ok: true });
            } catch (e) {
              if (fatal) throw e;
              if (layer) await layer.delete();
              results.push({ pathId: it.path.pathId, ok: false, message: String(e && e.message || e), code: e && e.code });
            }
          }
          if (!results.some((r) => r.ok)) throw err("ALL_FAILED", "ALL_FAILED");   // 1件も成功しなければ履歴を残さない
        }));
      } catch (e) { if (e.code !== "ALL_FAILED") throw e; }
      return { historyName, results };
    }
    function merge(items) {   // 各パスの線を順に重ねた1枚（一時領域）
      const x0 = Math.min(...items.map((i) => i.crop.left)), y0 = Math.min(...items.map((i) => i.crop.top)), x1 = Math.max(...items.map((i) => i.crop.left + i.crop.width)), y1 = Math.max(...items.map((i) => i.crop.top + i.crop.height));
      if (items.length === 1) return items[0].crop;
      const w = x1 - x0, h = y1 - y0; if (w * h > 64e6) throw err("TOO_LARGE", "まとめて確定する範囲が大きすぎます。分けて確定してください。");
      const rgba = new Uint8Array(w * h * 4), C = root.Compositing;
      for (const { crop } of items) for (let y = 0; y < crop.height; y++) {
        const d = ((crop.top - y0 + y) * w + crop.left - x0) * 4, src = crop.rgba.subarray(y * crop.width * 4, (y + 1) * crop.width * 4);
        rgba.set(C.srcOver(rgba.subarray(d, d + src.length), src), d);
      }
      return { rgba, width: w, height: h, left: x0, top: y0 };
    }
    // 選択レイヤー: 全パスを一時領域で合成してから一括で追記する（全部成功か、対象は無変更か）。失敗時は結果を作業レイヤーに残す
    async function confirmSelected(o2) {
      const doc = docOf(o2.docId), sel = list(doc.activeLayers), first = o2.items[0], st = status(o2.docId, first.path.pathId);
      if (sel.length !== 1) throw err(sel.length ? "MULTIPLE_LAYERS" : "NO_LAYER_SELECTED", "描き込むレイヤーを1つだけ選択してください。");
      let target = sel[0];
      if (OUT_RE.test(target.name) || WORK_RE.test(target.name)) {
        if (st.work && st.target) target = st.target;
        else throw err("TARGET_IS_PLT", "PLTの出力/作業レイヤーには描き込めません。通常のレイヤーを選択してください。");
      }
      usable(target);
      if (o2.engine === "photoshop") {   // 対象レイヤーへ直接ストローク。1本でも失敗すれば履歴ごと巻き戻す
        await history(doc, "PLT 線画確定", () => inBrush(o2, async () => {
          for (const it of o2.items) {
            const before = await pixels(doc, target, it);
            await o2.brush.stroke(doc, target, it.item(), false);
            if (await pixels(doc, target, it) === before) throw err("STROKE_EMPTY", "ブラシで画素が変化しなかったため、すべて取り消しました（不透明度・流量・モード、選択範囲、同色の上への重ね描きを確認してください）。", "verify");
            const now = status(o2.docId, it.path.pathId); await o2.finalize(it.path); if (now.work) await now.work.delete(); if (now.output) await now.output.delete();
          }
        }));
        return { historyName: "PLT 線画確定", targetName: target.name, results: o2.items.map((it) => ({ pathId: it.path.pathId, ok: true })) };
      }
      const crop = merge(o2.items);
      try {
        await PC().appendToLayer({ docId: o2.docId, layerId: target.id, crop, strategy: "composite", historyName: "PLT 線画確定", skipSelectionCheck: true,
          after: async () => { for (const it of o2.items) { const now = status(o2.docId, it.path.pathId); await o2.finalize(it.path); if (now.work) await now.work.delete(); if (now.output) await now.output.delete(); } } });
      } catch (e) {
        try {
          await history(doc, "PLT 作業データ保持", async () => {
            const name = "PLT作業 " + first.label + " [plt-work:" + first.path.pathId + "@" + target.id + "]";
            const w = st.work || await doc.createPixelLayer({ name }); w.name = name; await write(doc, w, crop);
          });
          e.message += "（描こうとした線は作業レイヤー「PLT作業 …」に残しています）";
        } catch (x) { /* 作業データも残せない場合はパスから作り直せる */ }
        throw e;
      }
      return { historyName: "PLT 線画確定", targetName: target.name, results: o2.items.map((it) => ({ pathId: it.path.pathId, ok: true })) };
    }
    const confirm = (o2) => (o2.mode === "selected" ? confirmSelected(o2) : confirmNew(o2));
    // 実際のブラシで一時レイヤーに描いて画素を読み、履歴ごと取り消す（ドキュメントは変わらない）
    async function previewStroke(o2) {
      const doc = docOf(o2.docId), before = list(doc.activeLayers); let out = null;
      await ps.core.executeAsModal(async (ctx) => {
        const h = ctx.hostControl, sus = await h.suspendHistory({ documentID: doc.id, name: "PLT ブラシ試し描き" });
        try {
          await inBrush(Object.assign({ engine: "photoshop" }, o2), async () => {
            const layer = await doc.createPixelLayer({ name: "PLT 試し描き" });
            await o2.brush.stroke(doc, layer, o2.item(), false);
            const b = layer.bounds; if (!b || !(b.right > b.left && b.bottom > b.top)) throw err("STROKE_EMPTY", "ブラシで何も描かれませんでした。", "verify");
            const got = await ps.imaging.getPixels({ documentID: doc.id, layerID: layer.id, sourceBounds: { left: b.left, top: b.top, right: b.right, bottom: b.bottom }, componentSize: 8 }), img = got.imageData;
            try { const r = got.sourceBounds || b; out = { left: r.left, top: r.top, width: img.width, height: img.height, components: img.components, data: Uint8Array.from(await img.getData()) }; }
            finally { if (img.dispose) img.dispose(); }
          });
        } finally { await h.resumeHistory(sus, false); try { if (before.length) doc.activeLayers = before; } catch (e) { /* 選択は巻き戻しに任せる */ } }
      }, { commandName: "PLT ブラシ試し描き" });
      return out;
    }
    // サイズ精度の測定: 一時レイヤーと一時パスに水平線を描いて画素を測り、履歴ごと取り消す
    // o2: {docId, sizes, color, brush, makeLine(doc, x0, x1, y), onProgress}
    async function measureSizes(o2) {
      const doc = docOf(o2.docId), W = Number(doc.width), H = Number(doc.height), before = list(doc.activeLayers), results = [];
      if (W < 400 || H < 200) throw err("DOC_TOO_SMALL", "400×200px以上のドキュメントで測定してください。");
      const x0 = Math.floor(W / 2) - 150, x1 = x0 + 300, y = Math.floor(H / 2);
      for (const size of o2.sizes) {
        const r = { requested: size }; results.push(r); if (o2.onProgress) o2.onProgress(size);
        try {
          await ps.core.executeAsModal(async (ctx) => {
            const h = ctx.hostControl, sus = await h.suspendHistory({ documentID: doc.id, name: "PLT サイズ測定" });
            try {
              await o2.brush.withColor(o2.color, () => o2.brush.withSize(size, async () => {
                const item = await o2.makeLine(doc, x0, x1, y), layer = await doc.createPixelLayer({ name: "PLT サイズ測定" });
                await o2.brush.stroke(doc, layer, item, false);
                const half = Math.ceil(size) + 40, got = await ps.imaging.getPixels({ documentID: doc.id, layerID: layer.id, sourceBounds: { left: x0 + 75, top: Math.max(0, y - half), right: x1 - 75, bottom: Math.min(H, y + half) }, componentSize: 8 }), img = got.imageData;
                try { r.image = measureColumns(await img.getData(), img.width, img.height, img.components); r.line = { y, length: 300, measured: 150 }; }
                finally { if (img.dispose) img.dispose(); }
              }, (rec) => { r.brush = rec; }), () => {});
            } finally { await h.resumeHistory(sus, false); try { if (before.length) doc.activeLayers = before; } catch (e) { /* 選択は巻き戻しに任せる */ } }
          }, { commandName: "PLT サイズ測定" });
        } catch (e) { r.error = String(e && e.message || e); r.code = e && e.code; if (e && e.code === "BRUSH_TOOL_REQUIRED") break; }
      }
      return results;
    }
    return { status, confirm, previewStroke, measureSizes };
  }
  // 水平線の中央部を列ごとに測る。coverage=アルファの合計/255（半透明の縁を含む実効幅）、full=非透明画素数、opaque=ほぼ不透明(250以上)、edge=半透明
  function measureColumns(data, w, h, comp) {
    if (comp !== 4) throw err("NO_ALPHA", "透明度を読み取れないため測定できません");
    const cols = { coverage: [], full: [], opaque: [], edge: [] }; let peak = 0;
    for (let x = 0; x < w; x++) {
      let sum = 0, full = 0, opaque = 0;
      for (let y = 0; y < h; y++) { const a = data[(y * w + x) * 4 + 3]; if (!a) continue; sum += a; full++; if (a >= 250) opaque++; if (a > peak) peak = a; }
      cols.coverage.push(sum / 255); cols.full.push(full); cols.opaque.push(opaque); cols.edge.push(full - opaque);
    }
    const out = { columns: w, peakAlpha: peak }, r = (v) => Math.round(v * 1000) / 1000;
    for (const k in cols) { const v = cols[k].slice().sort((a, b) => a - b); out[k] = v.length ? { min: r(v[0]), median: r(v[v.length >> 1]), max: r(v[v.length - 1]), mean: r(v.reduce((a, b) => a + b, 0) / v.length) } : null; }
    return out;
  }
  const api = { create, measureColumns, OUT_RE, WORK_RE };
  if (typeof module !== "undefined" && module.exports) module.exports = api; root.PathOutput = api;
})(typeof window !== "undefined" ? window : globalThis);
