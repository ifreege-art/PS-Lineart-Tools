// AA比較テスト: 同じ座標列を なし/弱/中/強 で描く。比較PNG(tools/aa_report.js)と実機の「AA比較テストを描く」で同じ内容を使う。
(function (root) {
  const LEVELS = [["aa0", "なし"], ["aa1", "弱"], ["aa2", "中"], ["aa3", "強"]], COL = 420, ROW = 600;
  const taper = (len) => (len ? { length: len, minRatio: 0, curve: 1 } : null);
  // a(x,y, 出ハンドルの相対dx,dy) は入りハンドルが反対向きの滑らかな点
  const a = (x, y, dx, dy) => ({ anchorX: x, anchorY: y, leftHandleX: x - (dx || 0), leftHandleY: y - (dy || 0), rightHandleX: x + (dx || 0), rightHandleY: y + (dy || 0), pointType: dx || dy ? "smooth" : "corner" });
  const S = (name, width, anchors, opt) => Object.assign({ name, width, anchors }, opt || {});
  const ITEMS = [
    S("1px 斜線", 1, [a(15, 40), a(195, 12)]), S("2px 斜線", 2, [a(15, 65), a(195, 37)]), S("3px 斜線", 3, [a(15, 90), a(195, 62)]),
    S("3px 緩い曲線", 3, [a(215, 40, 50, -35), a(405, 45, 55, 30)]), S("3px 急な曲線", 3, [a(225, 100), a(270, 62, 30, 0), a(315, 100)]), S("5px 曲線", 5, [a(320, 95, 20, -55), a(405, 90, 15, 45)]),
    S("10px 太線", 10, [a(20, 140, 60, -30), a(200, 130, 60, 30)]), S("入り抜き 4px", 4, [a(225, 140, 50, -25), a(405, 130, 50, 25)], { taperIn: 70, taperOut: 70 }),
    S("顔の輪郭", 3, [a(60, 190, -20, 45), a(75, 320, 30, 40), a(150, 385, 45, 0), a(215, 300, 12, -55)], { taperIn: 30, taperOut: 30 }),
    S("髪 細1", 1, [a(90, 175, -35, 30), a(35, 330, -5, 60)], { taperIn: 30, taperOut: 80 }), S("髪 細2", 1.5, [a(120, 170, -40, 35), a(60, 345, 10, 55)], { taperIn: 30, taperOut: 90 }),
    S("髪 細3", 2, [a(165, 170, 40, 40), a(235, 340, -5, 60)], { taperIn: 30, taperOut: 90 }), S("髪 太", 6, [a(130, 165, 80, -5), a(270, 260, 20, 70), a(245, 385, -30, 40)], { taperIn: 60, taperOut: 120 }),
    S("衣服の輪郭", 3, [a(40, 470), a(110, 410, 45, -5), a(170, 440, 20, 30), a(245, 430, 40, -35), a(390, 520, 20, 50)]), S("衣服のしわ", 2, [a(150, 450, 5, 35), a(120, 540, -30, 30)], { taperOut: 60 }),
    S("小さな曲線", 2, [a(300, 200, 18, -18), a(330, 210, 0, 18), a(312, 224, -14, 0), a(306, 212, 6, -8)]), S("急な方向転換", 3, [a(290, 260), a(390, 245), a(330, 300), a(400, 330)]),
    S("交差1", 2, [a(285, 360), a(405, 420)]), S("交差2", 2, [a(285, 420), a(405, 360)]), S("交差3", 1, [a(280, 392), a(410, 384)]),
    S("細い入り抜き 2px", 2, [a(250, 470, 50, -20), a(405, 465, 40, 20)], { taperIn: 60, taperOut: 60 }), S("太さ変化 5px", 5, [a(210, 560, 60, -30), a(405, 550, 60, 30)], { pressure: [[0, 0.25], [0.5, 1], [1, 0.35]] }),
    S("水平に近い 3px", 3, [a(20, 565), a(195, 556)]),
  ];
  const shift = (it, dx, dy) => it.anchors.map((p) => Object.assign({}, p, { anchorX: p.anchorX + dx, anchorY: p.anchorY + dy, leftHandleX: p.leftHandleX + dx, leftHandleY: p.leftHandleY + dy, rightHandleX: p.rightHandleX + dx, rightHandleY: p.rightHandleY + dy }));
  // 1項目を mode("free"|"path") で描き、タイル(アルファ)を返す。free は同じ曲線上の座標列を手描き入力として再生する
  function drawItem(it, aa, mode, dx, dy, docW, docH) {
    const path = { closed: false, anchors: shift(it, dx, dy) };
    if (mode === "path") {
      const r = root.PathRaster.render({ path, docW, docH, brush: { width: it.width, taperIn: taper(it.taperIn), taperOut: taper(it.taperOut), aa, color: [0, 0, 0] } });
      if (!r.ok) throw new Error(it.name + ": " + r.message); return r.tiles;
    }
    const s = root.PathRaster.samplePath(path), pr = (u) => (it.pressure ? root.WidthProfile.interpKeys(it.pressure, u) : 1);
    const r = root.StrokeCommit.renderTiled({ samples: s.pts.map((p, i) => [p.x, p.y, pr(p.s / s.length), i * 4, 0, 0]), baseWidthPx: it.width, documentWidth: docW, documentHeight: docH, pressureValid: true }, { aa, taperIn: taper(it.taperIn), taperOut: taper(it.taperOut) });
    if (!r.ok) { if (r.errorCode === "EMPTY_RENDER") return []; throw new Error(it.name + ": " + r.message); } return r.tiles;
  }
  function composite(alpha, W, H, tiles) {   // アルファの重ね合わせ
    for (const t of tiles) for (let y = 0; y < t.height; y++) for (let x = 0; x < t.width; x++) { const v = t.rgba[(y * t.width + x) * 4 + 3]; if (!v) continue; const X = t.left + x, Y = t.top + y; if (X < 0 || Y < 0 || X >= W || Y >= H) continue; const i = Y * W + X; alpha[i] = Math.round(255 - (255 - alpha[i]) * (255 - v) / 255); }
  }
  // 実機用: 新しいドキュメントに、列=なし/弱/中/強、上段=フリーハンド、下段=パス。AAごとに1レイヤー
  async function run(o) {
    const ps = o.ps, app = ps.app, W = COL * 4, H = ROW * 2, results = [];
    await ps.core.executeAsModal(async () => {
      const doc = await app.createDocument({ name: "PLT_AA_TEST", width: W, height: H, resolution: 350, mode: "RGBColorMode", fill: "white" });
      for (let c = 0; c < LEVELS.length; c++) {
        const [aa, label] = LEVELS[c], alpha = new Uint8Array(W * H), rec = { aa, label };
        let t = Date.now();
        for (const [row, mode] of [[0, "free"], [1, "path"]]) for (const it of ITEMS) composite(alpha, W, H, drawItem(it, aa, mode, c * COL, row * ROW, W, H));
        rec.renderAndCompositeMs = Date.now() - t;
        const rgba = new Uint8Array(COL * H * 4); for (let y = 0; y < H; y++) for (let x = 0; x < COL; x++) rgba[(y * COL + x) * 4 + 3] = alpha[y * W + c * COL + x];
        let partial = 0; for (let i = 3; i < rgba.length; i += 4) if (rgba[i] > 0 && rgba[i] < 255) partial++; rec.partialPixels = partial;
        t = Date.now();
        const layer = await doc.createPixelLayer({ name: "AA " + label + "（左から" + (c + 1) + "列目）" });
        const img = await ps.imaging.createImageDataFromBuffer(rgba, { width: COL, height: H, components: 4, colorSpace: "RGB", colorProfile: "sRGB IEC61966-2.1", chunky: true });
        try { await ps.imaging.putPixels({ documentID: doc.id, layerID: layer.id, imageData: img, targetBounds: { left: c * COL, top: 0 }, replace: true }); } finally { if (img.dispose) img.dispose(); }
        rec.outputMs = Date.now() - t; results.push(rec);
      }
    }, { commandName: "PLT AA比較テスト" });
    return { at: new Date().toISOString(), size: [W, H], layout: "列=なし/弱/中/強、上段=フリーハンド、下段=パス", results };
  }
  const state = { last: null };
  function init(ps) {
    const el = document.getElementById("btnAaTest"), out = document.getElementById("aaTestResult"); if (!el) return;
    let busy = false;
    root.Widgets.press(el, async () => {
      if (busy) return; const hold = (on) => (root.PathUI && root.PathUI.hold ? root.PathUI.hold(on) : true);
      if (!hold(true)) { out.textContent = "他の処理中です。"; return; }
      busy = true; out.textContent = "描いています…";
      try {
        state.last = await run({ ps });
        out.textContent = "新しいドキュメント PLT_AA_TEST に描きました。100%表示で左から なし・弱・中・強（上段=フリーハンド、下段=パス）。\n" + state.last.results.map((r) => r.label + ": 描画 " + r.renderAndCompositeMs + "ms／書込 " + r.outputMs + "ms／中間調 " + r.partialPixels + "px").join("\n");
      } catch (e) { state.last = { error: String(e && e.message || e) }; out.textContent = "失敗: " + state.last.error; if (root.Diag) root.Diag.error("AA_TEST", "aa-demo", state.last.error, {}); }
      finally { busy = false; hold(false); }
    });
  }
  const api = { LEVELS, ITEMS, COL, ROW, drawItem, composite, run, init, diag: () => state.last };
  if (typeof module !== "undefined" && module.exports) module.exports = api; root.AaDemo = api;
})(typeof window !== "undefined" ? window : globalThis);
