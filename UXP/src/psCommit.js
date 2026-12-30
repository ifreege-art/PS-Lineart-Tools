// Photoshop API連携層：クロップ済みRGBAを、新規ピクセルレイヤーへ1つのHistory stateとして書き込む。
// 既存レイヤーは変更しない。失敗時は suspendHistory のロールバック(commit=false)で今回作成した分だけを巻き戻す。
// 実機(24.7.2)で成功済みの createPixelLayer / createImageDataFromBuffer / putPixels / getPixels(modal内) を再利用。
// suspendHistory/resumeHistory の使用は公式: https://developer.adobe.com/photoshop/uxp/2022/ps_reference/media/executeasmodal/ （24.7.2での動作は実機未確認）
(function () {
  const ps = require("photoshop"), app = ps.app;
  // directBad: replace:false 直書きが期待source-overと一致しなかった事実の記憶。S1実機で不一致を確認済みのため、Photoshopのバージョンごとに永続化し、
  // 新しいセッションでも最初から自前合成のみを使う（毎回「直書き→不一致→補正」の二重書き込みを避ける）。Photoshopのバージョンが変わると再検証する。
  const DB_KEY = "plt.directBad.v1:" + (() => { try { return String(app.version); } catch (e) { return "?"; } })();
  const store = (() => { try { return typeof localStorage !== "undefined" ? localStorage : null; } catch (e) { return null; } })();
  const state = { directBad: false, persisted: false };
  try { if (store && store.getItem(DB_KEY) === "1") { state.directBad = true; state.persisted = true; } } catch (e) { /* 保存領域が使えない場合はセッション内のみ */ }
  state.remember = () => { state.directBad = true; try { if (store) { store.setItem(DB_KEY, "1"); state.persisted = true; } } catch (e) { /* 無視 */ } };
  // 履歴状態の要約（DOM: Document.historyStates の length / 各 name）。公式: https://developer.adobe.com/photoshop/uxp/2022/ps_reference/classes/historystates/
  function historySnapshot(doc, tailN) {
    try { const hs = doc.historyStates, n = hs.length, names = []; for (let i = Math.max(0, n - (tailN || 12)); i < n; i++) { try { names.push(hs[i].name); } catch (e) { names.push("?"); } } return { length: n, tail: names }; }
    catch (e) { return { error: String(e && e.message || e) }; }
  }
  // 書き込み前に不透明だった画素が、書き込み後に薄くなっていないか（source-overでは起こらないはず）
  function lowered(pre, got) { let n = 0, max = 0; for (let i = 3; i < pre.length; i += 4) { const d = pre[i] - got[i]; if (d > 2) { n++; if (d > max) max = d; } } return { pixels: n, max }; }
  const err = (code, stage, message) => Object.assign(new Error(message), { errorCode: code, stage });

  // opts: {docId, layerName, crop:{rgba,width,height,left,top}, verify, historyName}
  async function commitStroke(opts) {
    const { crop } = opts, out = { timings: {} }; const T = () => Date.now();
    const tTotal = T();
    await ps.core.executeAsModal(async (ctx) => {
      const doc = app.activeDocument;
      if (!doc) throw err("NO_DOCUMENT", "recheck", "アクティブドキュメントがありません。");
      if (String(doc.id) !== String(opts.docId)) throw err("DOC_MISMATCH", "recheck", "書き込み直前にアクティブドキュメントが変わりました。");
      const before = JSON.stringify({ w: doc.width, h: doc.height, res: doc.resolution });
      const layersBefore = doc.layers.length;
      let sus; try { sus = await ctx.hostControl.suspendHistory({ documentID: doc.id, name: opts.historyName }); }
      catch (e) { throw err("SUSPEND_FAILED", "suspendHistory", "suspendHistory失敗（1ストローク=1 Historyにできないため中止）: " + (e && e.message || e)); }
      let resumed = false, img = null;
      try {
        let t = T(); const layer = await doc.createPixelLayer({ name: opts.layerName }); out.timings.createLayerMs = T() - t;
        out.layerId = layer.id; out.layerName = layer.name;
        img = await ps.imaging.createImageDataFromBuffer(crop.rgba, { width: crop.width, height: crop.height, components: 4, colorSpace: "RGB", colorProfile: "sRGB IEC61966-2.1", chunky: true });
        t = T();
        try { await ps.imaging.putPixels({ layerID: layer.id, imageData: img, targetBounds: { left: crop.left, top: crop.top }, replace: true }); }
        catch (e) { throw err("PUT_PIXELS_FAILED", "putPixels", String(e && e.message || e)); }
        out.timings.putPixelsMs = T() - t;
        try { const b = layer.bounds; out.layerBounds = b ? { left: b.left, top: b.top, right: b.right, bottom: b.bottom } : null; } catch (e) { out.layerBounds = null; }
        if (opts.verify) {
          t = T();
          const res = await ps.imaging.getPixels({ layerID: layer.id, sourceBounds: { left: crop.left, top: crop.top, right: crop.left + crop.width, bottom: crop.top + crop.height }, colorSpace: "RGB" });
          const r = res.imageData;
          try {
            const data = await r.getData({ chunky: true });
            if (r.components !== 4) throw err("READBACK_NO_ALPHA", "readback", "読み戻しにアルファがありません(components=" + r.components + ")");
            const sb = res.sourceBounds || { left: crop.left, top: crop.top };   // 返却領域はピクセルを含む範囲にトリムされ得る → sourceBoundsで位置合わせ
            let m = 0;
            for (let y = 0; y < crop.height; y++) for (let x = 0; x < crop.width; x++) {
              const rx = crop.left + x - sb.left, ry = crop.top + y - sb.top;
              const got = rx >= 0 && ry >= 0 && rx < r.width && ry < r.height ? data[(ry * r.width + rx) * 4 + 3] : 0;
              const d = Math.abs(got - crop.rgba[(y * crop.width + x) * 4 + 3]); if (d > m) m = d;
            }
            out.readbackMaxAlphaDiff = m; out.timings.readbackMs = T() - t;
            if (m > 1) throw err("READBACK_MISMATCH", "readback", "読み戻しと生成データが一致しません（最大差 " + m + "）");
          } finally { if (r.dispose) r.dispose(); }
        }
        const after = JSON.stringify({ w: doc.width, h: doc.height, res: doc.resolution });
        if (before !== after) throw err("DOC_CHANGED", "verify", "ドキュメント寸法/解像度が変化: " + before + " → " + after);
        out.layersAdded = doc.layers.length - layersBefore;
        if (out.layersAdded !== 1) throw err("LAYER_COUNT", "verify", "追加レイヤー数が1ではありません: " + out.layersAdded);
        resumed = true; await ctx.hostControl.resumeHistory(sus, true);
      } catch (e) {
        if (!resumed) { resumed = true; try { await ctx.hostControl.resumeHistory(sus, false); out.rolledBack = true; } catch (e2) { out.rollbackError = String(e2 && e2.message || e2); } }
        throw e;
      } finally { if (img && img.dispose) img.dispose(); }
    }, { commandName: opts.historyName });
    out.timings.modalTotalMs = T() - tTotal;
    return out;
  }

  // ---- 選択レイヤーへの追記（replace:true は既存ピクセルを破棄するため使用しない）----
  // 領域[crop]の既存ピクセルを straight RGBA(Uint8Array, crop寸法) で読む。返却はピクセルを含む範囲にトリムされ得るので sourceBounds で位置合わせ。
  const P = () => (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now());   // 高分解能タイマー（性能計測用。処理には影響しない）
  async function readRegion(layerId, crop, req) {
    const tR0 = P(), ms = {};
    const res = await ps.imaging.getPixels({ layerID: layerId, sourceBounds: req || { left: crop.left, top: crop.top, right: crop.left + crop.width, bottom: crop.top + crop.height }, colorSpace: "RGB" });
    ms.getPixels = P() - tR0; const r = res.imageData, out = new Uint8Array(crop.width * crop.height * 4);
    try {
      const tG = P(); const data = await r.getData({ chunky: true }); ms.getData = P() - tG; const tCv = P();
      const comps = r.components, sb = res.sourceBounds || { left: crop.left, top: crop.top };
      if (comps !== 3 && comps !== 4) throw err("READ_BAD_COMPONENTS", "readRegion", "想定外のcomponents=" + comps);
      for (let y = 0; y < r.height; y++) for (let x = 0; x < r.width; x++) {
        const cx = sb.left + x - crop.left, cy = sb.top + y - crop.top; if (cx < 0 || cy < 0 || cx >= crop.width || cy >= crop.height) continue;
        const si = (y * r.width + x) * comps, di = (cy * crop.width + cx) * 4; out[di] = data[si]; out[di + 1] = data[si + 1]; out[di + 2] = data[si + 2]; out[di + 3] = comps === 4 ? data[si + 3] : 255;
      }
      ms.convert = P() - tCv; ms.total = P() - tR0; ms.pixels = r.width * r.height;
      return { rgba: out, profile: r.colorProfile || "", hasAlpha: comps === 4, sourceBounds: sb, ms };
    } finally { if (r.dispose) r.dispose(); }
  }
  async function putRegion(layerId, rgba, crop, profile, replace) {
    const tP0 = P(), ms = {};
    const img = await ps.imaging.createImageDataFromBuffer(rgba, { width: crop.width, height: crop.height, components: 4, colorSpace: "RGB", colorProfile: profile || "sRGB IEC61966-2.1", chunky: true });
    ms.createImage = P() - tP0; const tP1 = P();
    try { await ps.imaging.putPixels({ layerID: layerId, imageData: img, targetBounds: { left: crop.left, top: crop.top }, replace: replace }); ms.putPixels = P() - tP1; ms.total = P() - tP0; return ms; }
    finally { if (img.dispose) img.dispose(); }
  }

  // opts: {docId, layerId, crop, strategy:"auto"|"direct"|"composite", historyName, tol:{alpha,color}, expectLayer(optional fn for recheck)}
  //  direct   : ストロークRGBAを replace:false で書く（Photoshop側の合成に任せる）→ 期待値と比較
  //  composite: 既存を読み出して source-over を自前計算し、結果を replace:false で書く → 期待値と比較
  //  auto     : direct → 期待値と不一致なら composite方式で補正 → 再比較。最終的に一致しなければロールバック。
  // どの経路でも「書き込み後の読み戻しが期待値(自前source-over)と一致」することを成功条件にする。
  async function appendToLayer(opts) {
    const { crop } = opts, tol = Object.assign({ alpha: 0, color: 0 }, opts.tol || {}), out = { timings: {}, replace: false, writeState: "none", strategyRequested: opts.strategy || "auto" }, preRef = {}, T = () => Date.now(), tAll = T(), perf = (out.perf = {}), tCall = P();   // 既定の許容差は0（最終結果は期待値と完全一致が必要） const T = () => Date.now(), tAll = T();
    try { await ps.core.executeAsModal(async (ctx) => {
      perf.modalEnterMs = P() - tCall; const tCb = P(); try {
      const doc = app.activeDocument;
      if (!doc) throw err("NO_DOCUMENT", "recheck", "アクティブドキュメントがありません。");
      if (String(doc.id) !== String(opts.docId)) throw err("TARGET_LAYER_CHANGED", "recheck", "書き込み直前にドキュメントが変わりました。");
      const chk = LayerTarget.recheck({ docId: opts.docId, layerId: opts.layerId }, !!opts.skipSelectionCheck);
      if (!chk.ok) throw err(chk.code, "recheck", chk.reason);
      perf.recheckMs = P() - tCb;   // コールバック開始からの累計（doc取得+recheck）
      const layer = chk.layer, before = JSON.stringify({ w: doc.width, h: doc.height, res: doc.resolution }), layersBefore = JSON.stringify(doc.layers.map((l) => l.id));
      const props0 = JSON.stringify({ name: layer.name, opacity: layer.opacity, blend: String(layer.blendMode), vis: layer.visible });
      out.layerId = layer.id; out.layerName = layer.name; out.targetMode = "selected-layer";
      let bb0 = null; try { const b = layer.bounds; bb0 = b ? { left: b.left, top: b.top, right: b.right, bottom: b.bottom } : null; } catch (e) { /* 取得不可は無視 */ }
      out.layerBoundsBefore = bb0;
      const tSu = P(); let sus; try { sus = await ctx.hostControl.suspendHistory({ documentID: doc.id, name: opts.historyName }); perf.suspendMs = P() - tSu; }
      catch (e) { throw err("SUSPEND_FAILED", "suspendHistory", "suspendHistory失敗（1ストローク=1 Historyにできないため中止）: " + (e && e.message || e)); }
      out.suspensionType = typeof sus; out.suspendName = opts.historyName;
      if (opts.useFinalName !== false) { try { sus.finalName = opts.historyName; out.finalNameSet = true; } catch (e) { out.finalNameSet = false; } }   // 公式: suspensionIDのfinalNameで履歴名を更新できる
      let resumed = false;
      try {
        let t = T(); const emptyBefore = !bb0 || bb0.right - bb0.left <= 0 || bb0.bottom - bb0.top <= 0;
        const cover = (() => { try { const b = layer.boundsNoEffects; return b ? { left: b.left, top: b.top, right: b.right, bottom: b.bottom } : null; } catch (e) { return null; } })();
        out.layerBoundsNoEffects = cover;
        // 追記領域がレイヤーの実ピクセル範囲(boundsNoEffects)と交差しない場合、その領域は定義上「ピクセル無し=透明」。
        // （実ピクセルの無い領域への getPixels は例外/空になり得るため読まない。推測ではなくレイヤー範囲に基づく判定。範囲が取得できない場合は従来どおり読み、失敗は中止する）
        const noOverlap = !!cover && (cover.right <= crop.left || cover.left >= crop.left + crop.width || cover.bottom <= crop.top || cover.top >= crop.top + crop.height);
        let pre;
        if (emptyBefore || noOverlap) { pre = { rgba: new Uint8Array(crop.width * crop.height * 4), profile: "", hasAlpha: true, emptyLayerRead: true, skipReason: emptyBefore ? "empty-layer" : "no-overlap-with-layer-pixels" }; }
        else {
          try { pre = await readRegion(layer.id, crop); }
          catch (e1) {
            // 追記領域に実ピクセルが無い場合などに getPixels が失敗し得る → レイヤー全体の実ピクセル範囲(cover)で読み直し、追記領域を切り出す。
            // 読み直しも失敗したら中止（透明と推測しない）。返却は「実ピクセルを含む範囲」にトリムされる（Phase 1実機観測）ため、返却外=ピクセル無し。
            if (!cover) throw (e1 && e1.errorCode ? e1 : err("READ_BEFORE_FAILED", "readBefore", String(e1 && e1.message || e1)));
            try { pre = await readRegion(layer.id, crop, { left: Math.max(0, cover.left), top: Math.max(0, cover.top), right: Math.min(doc.width, cover.right), bottom: Math.min(doc.height, cover.bottom) }); out.preReadRetry = "full-layer-bounds"; }
            catch (e2) { throw err("READ_BEFORE_FAILED", "readBefore", "既存ピクセルを取得できません: " + String(e1 && e1.message || e1) + " / 再試行: " + String(e2 && e2.message || e2)); }
          }
        }
        out.preSkipReason = pre.skipReason || null;
        perf.readBefore = pre.ms || { skipped: pre.skipReason || true }; perf.cropW = crop.width; perf.cropH = crop.height; perf.cropPx = crop.width * crop.height; perf.docPx = doc.width * doc.height; perf.layerPxBefore = cover ? Math.max(0, cover.right - cover.left) * Math.max(0, cover.bottom - cover.top) : null;
        out.timings.readBeforeMs = T() - t; out.profile = pre.profile; out.preEmptyLayer = !!pre.emptyLayerRead;
        preRef.rgba = pre.rgba; preRef.empty = !!(emptyBefore || pre.emptyLayerRead);
        const tCmp = P(); const expected = Compositing.srcOver(pre.rgba, crop.rgba); perf.compositeMs = P() - tCmp;
        const check = async (label) => { const t2 = T(); const got = await readRegion(layer.id, crop); perf["readback_" + label] = got.ms; out.existingLowered = lowered(pre.rgba, got.rgba); const tD = P(); const d = Compositing.diff(expected, got.rgba); perf["diff_" + label + "Ms"] = P() - tD; out.timings["readback_" + label + "Ms"] = T() - t2; return d; };
        const okD = (d) => d.maxAlpha <= tol.alpha && d.maxColor <= tol.color;
        let strat = opts.strategy || "auto"; let d = null;
        if (strat === "auto" && state.directBad) { strat = "composite"; out.directSkipped = true; }   // 既に直書きが不一致と判明している場合は直書きを再試行しない
        if (strat !== "composite") {
          t = T(); out.writeState = "written"; try { perf.putDirect = await putRegion(layer.id, crop.rgba, crop, pre.profile, false); } catch (e) { throw err("PUT_PIXELS_FAILED", "putPixels(direct)", String(e && e.message || e)); }
          out.timings.putDirectMs = T() - t; d = await check("direct"); out.directDiff = d; out.directMatchesSourceOver = okD(d); out.writePath = "direct";
        }
        if ((strat === "composite") || (strat === "auto" && !okD(d))) {
          t = T(); out.writeState = "written"; try { perf.putComposite = await putRegion(layer.id, expected, crop, pre.profile, false); } catch (e) { throw err("PUT_PIXELS_FAILED", "putPixels(composite)", String(e && e.message || e)); }
          out.timings.putCompositeMs = T() - t; d = await check("composite"); out.compositeDiff = d; out.writePath = "composite"; out.compositeCorrectionUsed = true;   // 実際に採用した経路
          if (out.directMatchesSourceOver === false) state.remember();
        }
        out.readbackMaxAlphaDiff = d.maxAlpha; out.readbackMaxColorDiff = d.maxColor; const tVf = P();
        if (!okD(d)) throw err("COMPOSITE_MISMATCH", "verify", "書き込み結果が期待する合成(source-over)と一致しません（最大アルファ差 " + d.maxAlpha + " / 色差 " + d.maxColor + " / 経路 " + out.writePath + "）");
        try { const b = layer.bounds; out.layerBoundsAfter = b ? { left: b.left, top: b.top, right: b.right, bottom: b.bottom } : null; } catch (e) { out.layerBoundsAfter = null; }
        { const b0 = bb0, b1 = out.layerBoundsAfter; if (b0 && b0.right > b0.left && b0.bottom > b0.top && b1 && (b1.left > b0.left || b1.top > b0.top || b1.right < b0.right || b1.bottom < b0.bottom)) throw err("LAYER_BOUNDS_SHRANK", "verify", "追記後にレイヤー範囲が縮小しました（既存ピクセルが失われた可能性）: " + JSON.stringify(b0) + " → " + JSON.stringify(b1)); }
        const after = JSON.stringify({ w: doc.width, h: doc.height, res: doc.resolution });
        if (before !== after) throw err("DOC_CHANGED", "verify", "ドキュメント寸法/解像度が変化: " + before + " → " + after);
        if (JSON.stringify(doc.layers.map((l) => l.id)) !== layersBefore) throw err("LAYER_STRUCTURE_CHANGED", "verify", "最上位のレイヤー構成が変化しました（追記では変化しないはず）");
        const props1 = JSON.stringify({ name: layer.name, opacity: layer.opacity, blend: String(layer.blendMode), vis: layer.visible });
        if (props0 !== props1) throw err("LAYER_PROPS_CHANGED", "verify", "レイヤーの名前/不透明度/描画モード/表示が変化: " + props0 + " → " + props1);
        perf.verifyMs = P() - tVf; if (opts.after) await opts.after(); const tRs = P(); await ctx.hostControl.resumeHistory(sus, true); perf.resumeMs = P() - tRs; resumed = true; out.writeState = "committed";
      } catch (e) {
        if (!resumed) { resumed = true; try { await ctx.hostControl.resumeHistory(sus, false); out.rolledBack = true; if (out.writeState === "written") out.writeState = "rolled-back"; } catch (e2) { out.rollbackError = String(e2 && e2.message || e2); out.writeState = out.writeState === "none" ? "none" : "rollback-failed"; } }
        e.detail = out; throw e;
      }
      } finally { perf.callbackMs = P() - tCb; }
    }, { commandName: opts.historyName });
    perf.modalWallMs = P() - tCall; perf.modalOverheadMs = perf.modalWallMs - perf.callbackMs;   // enter+exit等、コールバック外の時間
    } catch (e) {
      // 失敗時の整合性: 書き込みが行われていた場合は、ロールバック後の内容が書き込み前(pre)と一致するか別modalで読み戻して確認する（rolledBack=trueはAPI呼び出しの成功でしかないため）
      out.errorCode = e && e.errorCode; if (out.writeState === "none") { out.restoredMatchesPre = null; out.restoreNote = "書き込み前に失敗（ピクセル未変更）"; }
      else if (preRef.rgba) {
        try { const got = await ps.core.executeAsModal(async () => readRegion(opts.layerId, crop), { commandName: "PLT restore check" }); const d = Compositing.diff(preRef.rgba, got.rgba, 0); out.restoreCheck = d; out.restoredMatchesPre = d.maxAlpha === 0 && d.maxColor === 0; }
        catch (e3) { if (preRef.empty) { out.restoredMatchesPre = true; out.restoreNote = "書き込み前は空。ロールバック後も読み取り不可（=空のまま）"; } else { out.restoredMatchesPre = null; out.restoreCheckError = String(e3 && e3.message || e3); } }
      } else { out.restoredMatchesPre = null; out.restoreNote = "書き込み前の内容を保持できていない"; }
      out.partialWrite = out.writeState !== "none" && out.restoredMatchesPre !== true;   // 部分書き込みの疑い（復旧不能 or 未検証）
      e.detail = out; e.writeState = out.writeState; e.restoredMatchesPre = out.restoredMatchesPre; e.partialWrite = out.partialWrite; throw e;
    }
    out.timings.modalTotalMs = T() - tAll;
    { const tH = P(); try { out.historyAfter = historySnapshot(app.activeDocument); } catch (e) { /* 診断のみ */ } perf.historySnapshotMs = P() - tH; }
    perf.appendTotalMs = P() - tCall;
    return out;
  }

  // ---- 大きな外接矩形向け: タイル単位の追記（Phase 4B）----
  // ストロークが実際に触れるタイルだけを 読込→自前source-over→書込→読戻し検証 する（1ストローク=1 modal=1 suspend=1 History は従来と同じ）。
  //  ・経路は composite のみ（S1実機でdirectは期待合成と不一致と確認済みのため、directの試行は行わない）
  //  ・検証は書き込んだタイルごとに「期待値との完全一致（alpha/color差0）」を要求する（検証の強さは従来と同じ。触れていない領域は書き込まないので変化しない）
  //  ・先に全タイルの既存ピクセルを読み(書き込み前)、読めないタイルがあれば何も書かずに TILE_READ_FAILED で戻る → 呼び出し側が従来経路へフォールバック
  //  ・失敗時は従来同様ロールバックし、書き込みがあった場合は各タイルを読み戻して書き込み前と一致するか確認する
  async function appendTiled(opts) {
    const tiles = opts.tiles, tol = Object.assign({ alpha: 0, color: 0 }, opts.tol || {});
    const out = { timings: {}, replace: false, writeState: "none", strategyRequested: "composite(tiled)", tiled: true, tileCount: tiles.length, writePath: "composite", compositeCorrectionUsed: true, directMatchesSourceOver: null, directSkipped: true }, perf = (out.perf = {}), preRef = { tiles: [] }, tCall = P();
    const sum = (arr) => arr.reduce((a, b) => a + b, 0), acc = { rd: [], rdGet: [], rdData: [], rdConv: [], put: [], rb: [], diff: [], cmp: [] };
    try { await ps.core.executeAsModal(async (ctx) => {
      perf.modalEnterMs = P() - tCall; const tCb = P(); try {
        const doc = app.activeDocument;
        if (!doc) throw err("NO_DOCUMENT", "recheck", "アクティブドキュメントがありません。");
        if (String(doc.id) !== String(opts.docId)) throw err("TARGET_LAYER_CHANGED", "recheck", "書き込み直前にドキュメントが変わりました。");
        const chk = LayerTarget.recheck({ docId: opts.docId, layerId: opts.layerId }, !!opts.skipSelectionCheck);
        if (!chk.ok) throw err(chk.code, "recheck", chk.reason);
        perf.recheckMs = P() - tCb;
        const layer = chk.layer, before = JSON.stringify({ w: doc.width, h: doc.height, res: doc.resolution }), layersBefore = JSON.stringify(doc.layers.map((l) => l.id));
        const props0 = JSON.stringify({ name: layer.name, opacity: layer.opacity, blend: String(layer.blendMode), vis: layer.visible });
        out.layerId = layer.id; out.layerName = layer.name; out.targetMode = "selected-layer";
        let bb0 = null; try { const b = layer.bounds; bb0 = b ? { left: b.left, top: b.top, right: b.right, bottom: b.bottom } : null; } catch (e) { /* 取得不可は無視 */ }
        out.layerBoundsBefore = bb0;
        const tSu = P(); let sus; try { sus = await ctx.hostControl.suspendHistory({ documentID: doc.id, name: opts.historyName }); perf.suspendMs = P() - tSu; }
        catch (e) { throw err("SUSPEND_FAILED", "suspendHistory", "suspendHistory失敗: " + (e && e.message || e)); }
        out.suspendName = opts.historyName; if (opts.useFinalName !== false) { try { sus.finalName = opts.historyName; out.finalNameSet = true; } catch (e) { out.finalNameSet = false; } }
        let resumed = false;
        try {
          const emptyBefore = !bb0 || bb0.right - bb0.left <= 0 || bb0.bottom - bb0.top <= 0;
          const cover = (() => { try { const b = layer.boundsNoEffects; return b ? { left: b.left, top: b.top, right: b.right, bottom: b.bottom } : null; } catch (e) { return null; } })();
          out.layerBoundsNoEffects = cover;
          // 1) 書き込み前に全タイルの既存ピクセルを読む（従来経路と同じ規則: 空レイヤー/レイヤー実ピクセル範囲と交差しないタイルは透明、それ以外は読めなければ中止。推測で透明にしない）
          const pres = []; const tRd = P();
          for (const t of tiles) {
            const noOverlap = !!cover && (cover.right <= t.left || cover.left >= t.left + t.width || cover.bottom <= t.top || cover.top >= t.top + t.height);
            let pre;
            if (emptyBefore || noOverlap) pre = { rgba: new Uint8Array(t.width * t.height * 4), profile: "", emptyLayerRead: true, skipReason: emptyBefore ? "empty-layer" : "no-overlap-with-layer-pixels" };
            else { try { pre = await readRegion(layer.id, t); acc.rdGet.push(pre.ms.getPixels); acc.rdData.push(pre.ms.getData); acc.rdConv.push(pre.ms.convert); }
              catch (e) { throw err("TILE_READ_FAILED", "readBefore", "タイルの既存ピクセルを取得できません: " + String(e && e.message || e)); } }
            pres.push(pre); preRef.tiles.push({ crop: t, rgba: pre.rgba, empty: !!pre.emptyLayerRead });
          }
          acc.rd.push(P() - tRd); out.profile = (pres.find((x) => x.profile) || {}).profile || "";
          // 2) タイルごとに 合成→書込→読戻し→完全一致確認
          let maxA = 0, maxC = 0;
          for (let i = 0; i < tiles.length; i++) {
            const t = tiles[i], pre = pres[i]; const tC = P(); const expected = Compositing.srcOver(pre.rgba, t.rgba); acc.cmp.push(P() - tC);
            out.writeState = "written"; try { const pm = await putRegion(layer.id, expected, t, pre.profile, false); acc.put.push(pm.total); } catch (e) { throw err("PUT_PIXELS_FAILED", "putPixels(composite)", String(e && e.message || e)); }
            const tR = P(); const got = await readRegion(layer.id, t); acc.rb.push(P() - tR); { const lw = lowered(pre.rgba, got.rgba), e0 = out.existingLowered || { pixels: 0, max: 0 }; out.existingLowered = { pixels: e0.pixels + lw.pixels, max: Math.max(e0.max, lw.max) }; } const tD = P(); const d = Compositing.diff(expected, got.rgba); acc.diff.push(P() - tD);
            maxA = Math.max(maxA, d.maxAlpha); maxC = Math.max(maxC, d.maxColor);
            if (d.maxAlpha > tol.alpha || d.maxColor > tol.color) throw err("COMPOSITE_MISMATCH", "verify", "タイル" + (i + 1) + "/" + tiles.length + "の書き込み結果が期待する合成と一致しません（最大アルファ差 " + d.maxAlpha + " / 色差 " + d.maxColor + "）");
          }
          out.readbackMaxAlphaDiff = maxA; out.readbackMaxColorDiff = maxC; out.compositeDiff = { maxAlpha: maxA, maxColor: maxC };
          perf.readBefore = { total: sum(acc.rd), getPixels: sum(acc.rdGet), getData: sum(acc.rdData), convert: sum(acc.rdConv), tiles: tiles.length };
          perf.compositeMs = sum(acc.cmp); perf.putComposite = { total: sum(acc.put) }; perf.readback_composite = { total: sum(acc.rb) }; perf.diff_compositeMs = sum(acc.diff);
          perf.cropPx = sum(tiles.map((t) => t.width * t.height)); perf.cropW = opts.cropW; perf.cropH = opts.cropH; perf.fullCropPx = opts.cropW * opts.cropH; perf.docPx = doc.width * doc.height; perf.tiles = tiles.length;
          perf.layerPxBefore = cover ? Math.max(0, cover.right - cover.left) * Math.max(0, cover.bottom - cover.top) : null;
          const tVf = P();
          try { const b = layer.bounds; out.layerBoundsAfter = b ? { left: b.left, top: b.top, right: b.right, bottom: b.bottom } : null; } catch (e) { out.layerBoundsAfter = null; }
          { const b0 = bb0, b1 = out.layerBoundsAfter; if (b0 && b0.right > b0.left && b0.bottom > b0.top && b1 && (b1.left > b0.left || b1.top > b0.top || b1.right < b0.right || b1.bottom < b0.bottom)) throw err("LAYER_BOUNDS_SHRANK", "verify", "追記後にレイヤー範囲が縮小しました（既存ピクセルが失われた可能性）: " + JSON.stringify(b0) + " → " + JSON.stringify(b1)); }
          if (before !== JSON.stringify({ w: doc.width, h: doc.height, res: doc.resolution })) throw err("DOC_CHANGED", "verify", "ドキュメント寸法/解像度が変化しました");
          if (JSON.stringify(doc.layers.map((l) => l.id)) !== layersBefore) throw err("LAYER_STRUCTURE_CHANGED", "verify", "最上位のレイヤー構成が変化しました");
          if (props0 !== JSON.stringify({ name: layer.name, opacity: layer.opacity, blend: String(layer.blendMode), vis: layer.visible })) throw err("LAYER_PROPS_CHANGED", "verify", "レイヤーの名前/不透明度/描画モード/表示が変化しました");
          perf.verifyMs = P() - tVf; const tRs = P(); await ctx.hostControl.resumeHistory(sus, true); perf.resumeMs = P() - tRs; resumed = true; out.writeState = "committed";
        } catch (e) {
          if (!resumed) { resumed = true; try { await ctx.hostControl.resumeHistory(sus, false); out.rolledBack = true; if (out.writeState === "written") out.writeState = "rolled-back"; } catch (e2) { out.rollbackError = String(e2 && e2.message || e2); out.writeState = out.writeState === "none" ? "none" : "rollback-failed"; } }
          e.detail = out; throw e;
        }
      } finally { perf.callbackMs = P() - tCb; }
    }, { commandName: opts.historyName });
    perf.modalWallMs = P() - tCall; perf.modalOverheadMs = perf.modalWallMs - perf.callbackMs;
    } catch (e) {
      out.errorCode = e && e.errorCode;
      if (out.writeState === "none") { out.restoredMatchesPre = null; out.restoreNote = "書き込み前に失敗（ピクセル未変更）"; }
      else {   // ロールバック後の各タイルが書き込み前と一致するか確認
        let ok = true, unk = false; const rc = [];
        for (const t of preRef.tiles) { try { const got = await ps.core.executeAsModal(async () => readRegion(opts.layerId, t.crop), { commandName: "PLT restore check" }); const d = Compositing.diff(t.rgba, got.rgba, 0); rc.push(d); if (d.maxAlpha !== 0 || d.maxColor !== 0) ok = false; } catch (e3) { if (!t.empty) unk = true; } }
        out.restoreCheck = { tiles: rc.length, maxAlpha: Math.max(0, ...rc.map((d) => d.maxAlpha)), maxColor: Math.max(0, ...rc.map((d) => d.maxColor)) }; out.restoredMatchesPre = unk ? null : ok;
      }
      out.partialWrite = out.writeState !== "none" && out.restoredMatchesPre !== true;
      e.detail = out; e.writeState = out.writeState; e.restoredMatchesPre = out.restoredMatchesPre; e.partialWrite = out.partialWrite; throw e;
    }
    { const tH = P(); try { out.historyAfter = historySnapshot(app.activeDocument); } catch (e) { /* 診断のみ */ } perf.historySnapshotMs = P() - tH; }
    perf.appendTotalMs = P() - tCall; out.timings = { readBeforeMs: Math.round(perf.readBefore.total), putCompositeMs: Math.round(perf.putComposite.total), modalTotalMs: Math.round(perf.modalWallMs) };
    return out;
  }

  // 同一レイヤーへ複数ストロークを「個別の確定」として直列に実行する（1ストローク=1 executeAsModal=1 suspendHistory）。Undo検証PoC用。
  async function appendSequence(o) {
    const doc = app.activeDocument, units = [], hBefore = historySnapshot(doc);
    for (let i = 0; i < o.crops.length; i++) {
      const name = o.names[i]; const u = { index: i + 1, strokeId: o.strokeIds ? o.strokeIds[i] : i + 1, targetLayerId: o.layerId, historyName: name, executeAsModalCalls: 1, suspendHistoryCalls: 1 };
      u.historyBefore = historySnapshot(app.activeDocument);
      try { const r = await appendToLayer({ docId: o.docId, layerId: o.layerId, crop: o.crops[i], strategy: o.strategy, historyName: name, useFinalName: o.useFinalName, skipSelectionCheck: o.skipSelectionCheck }); u.ok = true; u.appliedTrue = true; u.layerId = r.layerId; u.preSkipReason = r.preSkipReason; u.writePath = r.writePath; u.directMatchesSourceOver = r.directMatchesSourceOver; u.maxA = r.readbackMaxAlphaDiff; u.maxC = r.readbackMaxColorDiff; u.historyAfter = r.historyAfter; u.finalNameSet = r.finalNameSet; u.suspensionType = r.suspensionType; }
      catch (e) { u.ok = false; u.errorCode = e.errorCode; u.stage = e.stage; u.message = String(e && e.message || e); u.rolledBack = !!(e.detail && e.detail.rolledBack); units.push(u); break; }
      units.push(u); if (o.gapMs) await new Promise((res) => setTimeout(res, o.gapMs));   // 直列: 前のストロークの確定が終わってから次へ
    }
    return { units, historyBefore: hBefore, historyEnd: historySnapshot(app.activeDocument) };
  }
  window.PSCommit = { commitStroke, appendToLayer, appendTiled, appendSequence, readRegion, putRegion, historySnapshot, state };
})();
