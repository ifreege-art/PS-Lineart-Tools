// 純粋ロジック：8bit・非プリマルチプライ(straight) RGBA の source-over 合成と差分計測。Photoshop非依存。
// 数式（as,ad ∈ [0,1]）:  ao = as + ad(1-as)   /   Co = (Cs·as + Cd·ad·(1-as)) / ao   （ao=0 のとき RGBA=0）。各チャンネル四捨五入。
// alpha表現: getPixels/putPixels と createImageDataFromBuffer(chunky RGBA) は straight(非プリマルチプライ)と仮定している。
//   黒線のみの実機S1では色差0（黒は表現に依存しない）。**色付き・半透明の既存内容でのstraight/premultiplied取り扱いは実機未確認**。
// 色空間: 既存ピクセルは colorSpace:"RGB"・レイヤー/ドキュメントのプロファイルで読み、同じ範囲・同じプロファイルで書く（読み戻し比較も同条件）。
// 用途: 選択レイヤーへの追記で「期待される合成結果」を計算し、Photoshopの書き込み結果(読み戻し)と比較する。
(function (root) {
  // pre: 既存ピクセル, src: 追加ストローク（同寸法）。戻り値: 合成後RGBA(Uint8Array)
  function srcOver(pre, src) {
    if (pre.length !== src.length) throw new Error("バッファ寸法が一致しません。");
    const out = new Uint8Array(src.length);
    for (let i = 0; i < src.length; i += 4) {
      const as = src[i + 3] / 255, ad = pre[i + 3] / 255, ao = as + ad * (1 - as);
      if (ao <= 0) { out[i] = out[i + 1] = out[i + 2] = out[i + 3] = 0; continue; }
      for (let c = 0; c < 3; c++) out[i + c] = Math.round((src[i + c] * as + pre[i + c] * ad * (1 - as)) / ao);
      out[i + 3] = Math.round(ao * 255);
    }
    return out;
  }
  // 最大差。RGBは期待アルファが rgbMinAlpha 以上のピクセルのみ比較（低アルファの丸め誤差で色差が拡大するため）
  function diff(expected, got, rgbMinAlpha) {
    const th = rgbMinAlpha === undefined ? 32 : rgbMinAlpha; let maxA = 0, maxC = 0, nA = 0;
    for (let i = 0; i < expected.length; i += 4) {
      const da = Math.abs(expected[i + 3] - got[i + 3]); if (da > maxA) maxA = da; if (da > 0) nA++;
      if (expected[i + 3] >= th) for (let c = 0; c < 3; c++) { const d = Math.abs(expected[i + c] - got[i + c]); if (d > maxC) maxC = d; }
    }
    return { maxAlpha: maxA, maxColor: maxC, alphaDiffPixels: nA };
  }
  function contentBounds(rgba, w, h, left, top) {
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (rgba[(y * w + x) * 4 + 3]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    return x1 < 0 ? null : { left: left + x0, top: top + y0, right: left + x1 + 1, bottom: top + y1 + 1 };
  }
  const api = { srcOver, diff, contentBounds };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.Compositing = api;
})(typeof window !== "undefined" ? window : globalThis);
