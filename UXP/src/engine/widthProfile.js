// 純粋ロジック：線幅 w(s) = 基準幅 × 筆圧カーブ(筆圧(s)) × 入りテーパー(s) × 抜きテーパー(s)
// 筆圧カーブとテーパー（入り／抜き）はそれぞれ独立したパラメータ。Photoshop非依存。
(function (root) {
  const clamp01 = (v) => Math.min(1, Math.max(0, v));
  const smoothstep = (t) => t * t * (3 - 2 * t);

  // keys: [[u, value], ...]（uは0..1の正規化弧長、昇順）。区間はsmoothstep補間。
  function interpKeys(keys, u) {
    if (!keys || keys.length === 0) return 1;
    if (u <= keys[0][0]) return keys[0][1];
    if (u >= keys[keys.length - 1][0]) return keys[keys.length - 1][1];
    for (let i = 0; i < keys.length - 1; i++) {
      const [u0, v0] = keys[i], [u1, v1] = keys[i + 1];
      if (u >= u0 && u <= u1) return v0 + (v1 - v0) * smoothstep((u - u0) / (u1 - u0 || 1));
    }
    return keys[keys.length - 1][1];
  }

  // 筆圧→幅係数。min: 筆圧0の時の係数、gamma: 曲がり具合（1=線形）
  function pressureFactor(curve, p) {
    const c = curve || {}, min = c.min === undefined ? 0 : c.min, gamma = c.gamma === undefined ? 1 : c.gamma;
    return min + (1 - min) * Math.pow(clamp01(p), gamma);
  }

  // dist: その端からの距離[px]。cfg: {length, minRatio(端の幅比, 0=点), curve(>1で細い部分が長い)}
  function taperFactor(cfg, d) {
    if (!cfg || !(cfg.length > 0) || d >= cfg.length) return 1;
    const minRatio = cfg.minRatio === undefined ? 0 : cfg.minRatio, curve = cfg.curve === undefined ? 1 : cfg.curve;
    return minRatio + (1 - minRatio) * Math.pow(Math.max(0, d) / cfg.length, curve);
  }

  // spec: {width, pressure:[[u,p],...]|undefined, pressureCurve, taperIn, taperOut}
  function makeWidthFn(spec, totalLength) {
    if (!Number.isFinite(spec.width) || spec.width < 0) throw new Error("線幅は0以上の数値で指定してください。");
    return function (s) {
      const u = totalLength > 0 ? s / totalLength : 0;
      const p = spec.pressure ? interpKeys(spec.pressure, u) : 1;
      return Math.max(0, spec.width * pressureFactor(spec.pressureCurve, p) * taperFactor(spec.taperIn, s) * taperFactor(spec.taperOut, totalLength - s));
    };
  }

  const api = { interpKeys, pressureFactor, taperFactor, makeWidthFn };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.WidthProfile = api;
})(typeof window !== "undefined" ? window : globalThis);
