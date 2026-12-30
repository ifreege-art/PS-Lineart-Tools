// ビュー情報（batchPlay get viewTransform / zoom）の解析。形式はPhotoshop 24.7.2で実機未確認のため、配列/オブジェクトを柔軟に探索する純粋ロジック。
(function (root) {
  const numOf = (x) => (typeof x === "number" ? x : x && typeof x === "object" && typeof x._value === "number" ? x._value : NaN);
  function findMatrix(o, depth, keyOk) {
    if (o == null || depth > 5) return null;
    if (Array.isArray(o)) { if (keyOk && o.length === 6) { const v = o.map(numOf); if (v.every(Number.isFinite)) return v; } for (const e of o) { const f = findMatrix(e, depth + 1, keyOk); if (f) return f; } return null; }
    if (typeof o === "object") { for (const k of Object.keys(o)) { const f = findMatrix(o[k], depth + 1, keyOk || /viewTransform/i.test(k)); if (f) return f; } }
    return null;
  }
  function findNumberByKey(o, re, depth) { if (o == null || depth > 4 || typeof o !== "object") return NaN; for (const k of Object.keys(o)) { if (re.test(k)) { const n = numOf(o[k]); if (Number.isFinite(n)) return n; if (o[k] && typeof o[k] === "object") { const f = findNumberByKey(o[k], /./, depth + 1); if (Number.isFinite(f)) return f; } } else if (o[k] && typeof o[k] === "object") { const f = findNumberByKey(o[k], re, depth + 1); if (Number.isFinite(f)) return f; } } return NaN; }
  function shapeOf(o, depth) { if (o == null) return String(o); if (Array.isArray(o)) return "[" + o.length + (o.length && depth < 3 ? ":" + shapeOf(o[0], depth + 1) : "") + "]"; if (typeof o === "object") return "{" + Object.keys(o).slice(0, 8).map((k) => k + (depth < 3 ? "=" + shapeOf(o[k], depth + 1) : "")).join(",") + "}"; return typeof o; }
  const matInv = (m) => { const det = m.a * m.d - m.b * m.c; if (!isFinite(det) || Math.abs(det) < 1e-12) return null; const a = m.d / det, b = -m.b / det, c = -m.c / det, d = m.a / det; return { a, b, c, d, e: -(a * m.e + c * m.f), f: -(b * m.e + d * m.f) }; };
  const api = { numOf, findMatrix, findNumberByKey, shapeOf, matInv };
  if (typeof module !== "undefined" && module.exports) module.exports = api; root.ViewParse = api;
})(typeof window !== "undefined" ? window : globalThis);
