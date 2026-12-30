// 描画先レイヤー（選択中のピクセルレイヤー）の取得と適合性検査。読み取りのみ。Photoshopのレイヤーは変更しない。
// 使用プロパティは公式Layerリファレンス記載のもの: kind, isBackgroundLayer, allLocked, pixelsLocked, positionLocked, transparentPixelsLocked, opacity, blendMode, name, id, bounds
//   https://developer.adobe.com/photoshop/uxp/2022/ps_reference/classes/layer/  /  Document.activeLayers (同 document)
(function () {
  const ps = require("photoshop"), app = ps.app;
  const kindOf = (l) => { try { return String(l.kind); } catch (e) { return "?"; } };
  const isPixelKind = (l) => { const k = kindOf(l); const C = ps.constants && ps.constants.LayerKind; return (C && C.PIXEL !== undefined && l.kind === C.PIXEL) || k.toLowerCase() === "pixel"; };
  const get = (l, p) => { try { return l[p]; } catch (e) { return undefined; } };

  function describe(l) {
    return { layerId: l.id, layerName: l.name, kind: kindOf(l), opacity: get(l, "opacity"), blendMode: String(get(l, "blendMode")), allLocked: get(l, "allLocked"), pixelsLocked: get(l, "pixelsLocked"), positionLocked: get(l, "positionLocked"), transparentPixelsLocked: get(l, "transparentPixelsLocked"), isBackground: get(l, "isBackgroundLayer"), clipping: get(l, "isClippingMask") };
  }
  function eligibility(l) {
    const d = describe(l);
    if (!isPixelKind(l)) return { ok: false, code: "LAYER_NOT_PIXEL", reason: "選択レイヤー「" + l.name + "」は通常のピクセルレイヤーではありません（種類: " + d.kind + "）。ピクセルレイヤーを選択してください。", info: d };
    if (d.isBackground) return { ok: false, code: "LAYER_IS_BACKGROUND", reason: "背景レイヤーには描画できません。通常のピクセルレイヤーを選択してください。", info: d };
    const locks = ["allLocked", "pixelsLocked", "transparentPixelsLocked", "positionLocked"].filter((k) => d[k] === true);
    if (locks.length) return { ok: false, code: "LAYER_LOCKED", reason: "選択レイヤー「" + l.name + "」はロックされています（" + locks.join(", ") + "）。ロックを解除してください。", info: d };
    return { ok: true, info: d };
  }
  // 選択レイヤーが1つだけであることを要求
  function inspectSelected() {
    const doc = app.activeDocument; if (!doc) return { ok: false, code: "NO_DOCUMENT", reason: "ドキュメントが開かれていません。" };
    let sel; try { sel = doc.activeLayers; } catch (e) { return { ok: false, code: "SELECTION_UNAVAILABLE", reason: "選択レイヤーを取得できません: " + (e && e.message || e) }; }
    if (!sel || sel.length === 0) return { ok: false, code: "NO_LAYER_SELECTED", reason: "レイヤーが選択されていません。" };
    if (sel.length > 1) return { ok: false, code: "MULTIPLE_LAYERS", reason: "複数のレイヤーが選択されています。1つのピクセルレイヤーだけを選択してください。" };
    const e = eligibility(sel[0]); e.docId = String(doc.id); e.layer = sel[0]; return e;
  }
  function findLayer(layers, id) {
    for (const l of layers) { if (l.id === id) return l; let kids; try { kids = l.layers; } catch (e) { kids = null; } if (kids && kids.length) { const f = findLayer(kids, id); if (f) return f; } }
    return null;
  }
  // 各ストローク前の再検査: 同じドキュメント・同じ選択レイヤー・存在・適合
  function recheck(target, skipSelection) {
    const doc = app.activeDocument; if (!doc) return { ok: false, code: "NO_DOCUMENT", reason: "ドキュメントがありません。" };
    if (String(doc.id) !== String(target.docId)) return { ok: false, code: "TARGET_LAYER_CHANGED", reason: "描画先のドキュメントが変わりました。" };
    const layer = findLayer(doc.layers, target.layerId); if (!layer) return { ok: false, code: "TARGET_LAYER_CHANGED", reason: "描画先レイヤー(id " + target.layerId + ")が見つかりません（削除された可能性）。" };
    let sel; try { sel = doc.activeLayers; } catch (e) { sel = null; }
    if (!skipSelection && (!sel || sel.length !== 1 || sel[0].id !== target.layerId)) return { ok: false, code: "TARGET_LAYER_CHANGED", reason: "選択レイヤーが描画開始時から変わりました。再選択して再開してください。" };
    const e = eligibility(layer); e.layer = layer; return e;
  }
  window.LayerTarget = { inspectSelected, recheck, findLayer, eligibility, describe };
})();
