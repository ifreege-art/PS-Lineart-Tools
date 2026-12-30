// パネル共通部品。AAの見本は本番と同じ StrokeEngine でラスタライズし、UXPで確実に表示できる div の画素として拡大表示する（画像・canvas 非依存）。
(function (root) {
  const SIZE = 14, BG = 232;
  const SPEC = { points: [[1.6, 10.4], [12.4, 3.6]], width: 3.6 };   // 全段階で同じ斜線
  const hexRgb = (h) => { const m = /^#?([0-9a-f]{6})$/i.exec(String(h).trim()); if (!m) return null; const n = parseInt(m[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
  const rgbHex = (c) => "#" + c.map((v) => ("0" + Math.min(255, Math.max(0, Math.round(v))).toString(16)).slice(-2)).join("");
  const luma = (c) => (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255;
  const textOn = (hex) => (luma(hexRgb(hex) || [0, 0, 0]) > 0.6 ? "#111" : "#fff");   // アクセント色の上の文字色
  // スライダー定義。curve: 小さい値を細かく調整できる非線形（位置は0..1000）
  const SLIDERS = { setWidth: { min: 0.5, max: 200, step: 0.5, curve: "log" }, smAmount: { min: 0, max: 100, step: 1 }, smFollow: { min: 0, max: 100, step: 1 }, smPress: { min: 0, max: 100, step: 1 },
    tiLen: { min: 0, max: 500, step: 1, curve: "sq" }, toLen: { min: 0, max: 500, step: 1, curve: "sq" }, tiStr: { min: 0, max: 100, step: 1 }, toStr: { min: 0, max: 100, step: 1 },
    minWidth: { min: 0, max: 100, step: 1 }, uiScale: { min: 80, max: 120, step: 10 }, colR: { min: 0, max: 255, step: 1 }, colG: { min: 0, max: 255, step: 1 }, colB: { min: 0, max: 255, step: 1 } };
  const snap = (c, v) => Math.round(Math.min(c.max, Math.max(c.min, Math.round(v / c.step) * c.step)) * 100) / 100;
  const range = (c) => (c.curve ? [0, 1000] : [c.min, c.max]);
  const toPos = (c, v) => (c.curve === "log" ? Math.round(1000 * Math.log(snap(c, v) / c.min) / Math.log(c.max / c.min)) : c.curve === "sq" ? Math.round(1000 * Math.sqrt(snap(c, v) / c.max)) : snap(c, v));
  const fromPos = (c, p) => snap(c, c.curve === "log" ? c.min * Math.pow(c.max / c.min, p / 1000) : c.curve === "sq" ? c.max * (p / 1000) * (p / 1000) : p);
  // 画素の濃さ(0..255のアルファ)を行ごとのランレングス [[長さ, アルファ],…] にする
  function aaRows(level, engine) {
    const rgba = (engine || root.StrokeEngine).renderStrokes(SIZE, SIZE, [{ spec: SPEC, aa: level }]), rows = [];
    for (let y = 0; y < SIZE; y++) { const runs = []; for (let x = 0; x < SIZE; x++) { const a = rgba[(y * SIZE + x) * 4 + 3], last = runs[runs.length - 1]; if (last && last[1] === a) last[0]++; else runs.push([1, a]); } rows.push(runs); }
    return rows;
  }
  function drawSample(box, level, scale, rgb) {
    if (!box || !box.appendChild || !root.StrokeEngine) return;
    const col = rgb || [0, 0, 0], bg = luma(col) > 0.6 ? 48 : BG;   // 明るい描画色は暗い下地で見せる
    box.style.backgroundColor = "rgb(" + bg + "," + bg + "," + bg + ")"; box.innerHTML = ""; box.style.width = SIZE * scale + "px"; box.style.height = SIZE * scale + "px";
    for (const runs of aaRows(level)) {
      const row = document.createElement("div"); row.className = "pxrow"; row.style.height = scale + "px";
      for (const [n, a] of runs) { const c = document.createElement("div"), t = a / 255, v = col.map((x) => Math.round(bg * (1 - t) + x * t)).join(","); c.style.width = n * scale + "px"; c.style.height = scale + "px"; c.style.backgroundColor = "rgb(" + v + ")"; row.appendChild(c); }
      box.appendChild(row);
    }
  }
  // 有効/無効（div部品なので disabled プロパティと見た目のクラスを両方持つ。クリック処理側は disabled を確認する）
  let accent = "#2f6fbf";
  function paint(el) { if (!el.style) return; const on = !!el._sel && !el.disabled; el.style.backgroundColor = on ? accent : ""; el.style.borderColor = on ? accent : ""; el.style.color = on ? textOn(accent) : ""; }
  function enable(el, on) { if (!el) return; el.disabled = !on; if (el.classList) el.classList.toggle("off", !on); if (el._sel !== undefined) paint(el); }
  function select(el, on) { if (!el) return; el._sel = !!on; if (el.classList) el.classList.toggle("sel", !!on); paint(el); }
  const setAccent = (h) => { accent = h; };
  // OFF選択の色: テーマ色と同じ色相で、彩度を落として暗くする（白文字が読める明るさに抑える）
  function offColor(hex) {
    const c = hexRgb(hex) || [47, 111, 191], g = c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114;
    let m = c.map((v) => (v * 0.4 + g * 0.6) * 0.6); const l = m[0] * 0.299 + m[1] * 0.587 + m[2] * 0.114; if (l > 85) m = m.map((v) => v * 85 / l);
    return rgbHex(m.map(Math.round));
  }
  // ON/OFFスイッチの片側。side: "on"|"off"。selected=その側が現在の状態。色はテーマ色から生成（非選択はCSSの暗い背景）
  function toggle(el, side, selected, label) {
    if (!el) return; if (el.classList) { el.classList.toggle("tg-on", selected && side === "on"); el.classList.toggle("tg-off", selected && side === "off"); el.classList.toggle("sel", !!selected); }
    el.textContent = (selected ? (side === "on" ? "✓ " : "■ ") : "") + label;
    if (el.style) { const bg = selected ? (side === "on" ? accent : offColor(accent)) : ""; el.style.backgroundColor = bg; el.style.borderColor = selected ? (side === "on" ? textOn(accent) : "#d8d8d8") : ""; el.style.color = selected ? textOn(bg) : ""; }
  }
  function press(el, fn) { if (el) el.addEventListener("click", () => { if (!el.disabled) fn(); }); }
  // パネル幅 → レイアウト区分
  const widthClass = (w) => (w < 200 ? "w-xxs w-xs w-aa2" : w < 260 ? "w-xs w-aa2" : w < 320 ? "w-m w-aa2" : w < 450 ? "w-m" : "w-l");
  // パネルの幅と高さ → 配置。w=2列 / m=中間（一部2列） / n=1列。shortH=高さが低い（ヘッダーとナビを詰める）
  const layoutMode = (w, h) => ({ lay: w >= 560 || (w >= 420 && h > 0 && w > h * 1.15) ? "w" : w >= 360 ? "m" : "n", shortH: h > 0 && h < 500, twoUp: w >= 840 });
  // 順番を保ったまま2列に分ける位置（左右の高さの差が最小になるところ）
  function splitAt(weights) {
    const total = weights.reduce((a, b) => a + b, 0); let best = weights.length, bestMax = total, acc = 0;
    for (let i = 0; i < weights.length; i++) { acc += weights[i]; const m = Math.max(acc, total - acc); if (m < bestMax) { bestMax = m; best = i + 1; } }
    return best;
  }
  // AA見本の1画素の表示px: カードの内寸に収まる整数倍
  const sampleScale = (cardWidth) => Math.max(1, Math.min(5, Math.floor((cardWidth - 8) / SIZE)));
  const api = { layoutMode, splitAt, hexRgb, rgbHex, textOn, offColor, SLIDERS, snap, range, toPos, fromPos, setAccent, toggle, sampleScale, SIZE, SPEC, aaRows, drawSample, enable, select, press, widthClass };
  if (typeof module !== "undefined" && module.exports) module.exports = api; root.Widgets = api;
})(typeof window !== "undefined" ? window : globalThis);
