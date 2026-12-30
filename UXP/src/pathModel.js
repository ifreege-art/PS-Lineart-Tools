// パス線画のデータモデルと編集操作（Photoshop/UXP/DOM非依存）。PLT側の正本。座標はすべてドキュメントpx。
//  anchor: {id, anchorX, anchorY, leftHandleX, leftHandleY, rightHandleX, rightHandleY, pointType: "corner"|"smooth"}
//   leftHandle = 手前の区間側（入り）、rightHandle = 次の区間側（出）。ハンドルがアンカーと同じ位置なら「ハンドルなし」。
//  path: {pathId, documentId, name, closed, finished, anchors, createdAt, updatedAt}。segments は anchors/closed から導出する。
//  筆圧プロファイル・ブラシ設定・ラスター出力結果は、後で pathId をキーにした別データとして追加する（形状データには持たせない）。
(function (root) {
  const HIT_PX = 10, DEL_PX = 6, DRAG_PX = 4;   // 画面px基準の当たり判定/ドラッグ開始距離
  const dist = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);
  const lerp = (a, b, t) => a + (b - a) * t;
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const hasL = (a) => dist(a.anchorX, a.anchorY, a.leftHandleX, a.leftHandleY) > 1e-6;
  const hasR = (a) => dist(a.anchorX, a.anchorY, a.rightHandleX, a.rightHandleY) > 1e-6;
  function segments(path) {   // [{a, b, p:[x0,y0,x1,y1,x2,y2,x3,y3]}]
    const n = path.anchors.length, out = [], count = path.closed && n > 1 ? n : n - 1;
    for (let i = 0; i < count; i++) {
      const a = path.anchors[i], b = path.anchors[(i + 1) % n];
      out.push({ a: i, b: (i + 1) % n, p: [a.anchorX, a.anchorY, a.rightHandleX, a.rightHandleY, b.leftHandleX, b.leftHandleY, b.anchorX, b.anchorY] });
    }
    return out;
  }
  function bezier(p, t) {
    const u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
    return [a * p[0] + b * p[2] + c * p[4] + d * p[6], a * p[1] + b * p[3] + c * p[5] + d * p[7]];
  }
  const isLine = (p) => dist(p[0], p[1], p[2], p[3]) < 1e-6 && dist(p[4], p[5], p[6], p[7]) < 1e-6;
  function nearestOnSegment(p, x, y) {   // {t, d}
    if (isLine(p)) {
      const dx = p[6] - p[0], dy = p[7] - p[1], l2 = dx * dx + dy * dy, t = l2 > 0 ? Math.min(1, Math.max(0, ((x - p[0]) * dx + (y - p[1]) * dy) / l2)) : 0;
      return { t, d: dist(x, y, p[0] + dx * t, p[1] + dy * t) };
    }
    const at = (t) => { const q = bezier(p, t); return dist(x, y, q[0], q[1]); };
    let best = 0, bd = at(0); for (let i = 1; i <= 100; i++) { const d = at(i / 100); if (d < bd) { bd = d; best = i / 100; } }
    for (let step = 0.005; step > 0.00005; step /= 2) for (const t of [best - step, best + step]) if (t >= 0 && t <= 1) { const d = at(t); if (d < bd) { bd = d; best = t; } }
    return { t: best, d: bd };
  }

  function createEditor(o) {
    o = o || {};
    const now = o.now || (() => new Date().toISOString());
    const uuid = o.uuid || (() => Date.now().toString(36) + Math.floor(Math.random() * 1e9).toString(36));
    const E = { documentId: null, paths: [], activeId: null, selected: null, selectedHandle: null, gesture: null, editing: false, blocked: false };   // editing: 一覧などで既存パスを選んで編集中（空白クリックで新規を作らない）
    const active = () => E.paths.find((p) => p.pathId === E.activeId) || null;
    const selAnchor = () => { const p = active(); return p ? p.anchors.find((a) => a.id === E.selected) || null : null; };
    const snap = () => clone({ paths: E.paths, activeId: E.activeId, selected: E.selected });
    const restore = (s) => { E.paths = clone(s.paths); E.activeId = s.activeId; E.selected = s.selected; E.selectedHandle = null; };
    const touch = (p) => { p.updatedAt = now(); };
    const changed = (before) => JSON.stringify(before.paths) !== JSON.stringify(E.paths);   // 選択の移動だけでは履歴を作らない
    const mkAnchor = (x, y) => ({ id: uuid(), anchorX: x, anchorY: y, leftHandleX: x, leftHandleY: y, rightHandleX: x, rightHandleY: y, pointType: "corner" });
    function nextName() { let n = 0; for (const p of E.paths) { const m = /^パス (\d+)$/.exec(p.name); if (m) n = Math.max(n, Number(m[1])); } return "パス " + (n + 1); }
    function createPath(x, y) {
      const a = mkAnchor(x, y), t = now(), p = { pathId: uuid(), documentId: E.documentId, name: nextName(), closed: false, finished: false, anchors: [a], createdAt: t, updatedAt: t };
      E.paths.push(p); E.activeId = p.pathId; E.selected = a.id; return a;
    }
    function reset(documentId, paths) { E.documentId = documentId; E.paths = paths || []; E.activeId = null; E.selected = null; E.selectedHandle = null; E.gesture = null; E.editing = false; E.blocked = false; }

    function hitAnchor(p, x, y, tol) {
      let best = null, bd = tol; for (const a of p.anchors) { const d = dist(x, y, a.anchorX, a.anchorY); if (d <= bd) { bd = d; best = a; } } return best;
    }
    function hitSegment(p, x, y, tol) {
      let best = null, bd = tol; for (const s of segments(p)) { const r = nearestOnSegment(s.p, x, y); if (r.d <= bd) { bd = r.d; best = { seg: s, t: r.t }; } } return best;
    }
    function split(p, hit) {   // 形状を変えずにアンカーを追加（de Casteljau）。隣のアンカー位置は変えない
      const s = hit.seg, t = hit.t, a = p.anchors[s.a], b = p.anchors[s.b], q = s.p;
      const at = bezier(q, t); let n;
      if (isLine(q)) n = mkAnchor(at[0], at[1]);
      else {
        const l = (i, j) => [lerp(q[i * 2], q[j * 2], t), lerp(q[i * 2 + 1], q[j * 2 + 1], t)];
        const p01 = l(0, 1), p12 = l(1, 2), p23 = l(2, 3), p012 = [lerp(p01[0], p12[0], t), lerp(p01[1], p12[1], t)], p123 = [lerp(p12[0], p23[0], t), lerp(p12[1], p23[1], t)];
        a.rightHandleX = p01[0]; a.rightHandleY = p01[1]; b.leftHandleX = p23[0]; b.leftHandleY = p23[1];
        n = mkAnchor(at[0], at[1]); n.leftHandleX = p012[0]; n.leftHandleY = p012[1]; n.rightHandleX = p123[0]; n.rightHandleY = p123[1]; n.pointType = "smooth";
      }
      p.anchors.splice(s.a + 1, 0, n); touch(p); return n;
    }

    // Alt+クリック: この点のハンドルを消し、隣の点のこの区間側ハンドルも消して直線でつなぐ（どの点の位置も動かさない）
    function straighten(p, a) {
      const n = p.anchors.length, i = p.anchors.indexOf(a), prev = i > 0 || p.closed ? p.anchors[(i - 1 + n) % n] : null, next = i < n - 1 || p.closed ? p.anchors[(i + 1) % n] : null;
      const hit = hasL(a) || hasR(a) || a.pointType === "smooth" || (prev && prev !== a && hasR(prev)) || (next && next !== a && hasL(next)); if (!hit) return;
      a.pointType = "corner"; a.leftHandleX = a.rightHandleX = a.anchorX; a.leftHandleY = a.rightHandleY = a.anchorY;
      if (prev && hasR(prev)) { prev.rightHandleX = prev.anchorX; prev.rightHandleY = prev.anchorY; prev.pointType = "corner"; }
      if (next && hasL(next)) { next.leftHandleX = next.anchorX; next.leftHandleY = next.anchorY; next.pointType = "corner"; }
      touch(p);
    }
    function removeAnchor(p, a) {
      const i = p.anchors.indexOf(a); p.anchors.splice(i, 1); touch(p); if (p.anchors.length < 2) p.closed = false;
      if (!p.anchors.length) { E.paths.splice(E.paths.indexOf(p), 1); E.activeId = null; E.selected = null; }
      else E.selected = p.anchors[Math.min(i, p.anchors.length - 1)].id;
    }
    function findOther(A, x, y, tol) {   // 他のパスのアンカー/線
      for (const p of E.paths) { if (p === A) continue; const a = hitAnchor(p, x, y, tol); if (a) return { p, a }; }
      for (const p of E.paths) { if (p === A) continue; if (hitSegment(p, x, y, tol * 0.8)) return { p, a: null }; }
      return null;
    }
    const pick = (p) => { E.activeId = p.pathId; E.selected = null; E.editing = true; };
    const handleHit = (x, y, tol) => {
      const s = selAnchor(); if (!s) return null; let side = null, bd = tol;
      if (hasR(s)) { const d = dist(x, y, s.rightHandleX, s.rightHandleY); if (d <= bd) { bd = d; side = "right"; } }
      if (hasL(s)) { const d = dist(x, y, s.leftHandleX, s.leftHandleY); if (d <= bd) { bd = d; side = "left"; } }
      return side && dist(x, y, s.anchorX, s.anchorY) > bd ? { s, side } : null;
    };
    // クリックで削除されるアンカー（ホバー表示用）。修飾キーなしのときだけ
    function deleteTarget(x, y, opt) {
      const A = active(); if (!A || E.gesture || (opt && (opt.ctrl || opt.alt))) return null;
      const k = (opt && opt.pxPerDoc) > 0 ? opt.pxPerDoc : 1; if (handleHit(x, y, HIT_PX / k)) return null;
      const a = hitAnchor(A, x, y, DEL_PX / k); if (!a) return null;
      return !A.closed && !A.finished && A.anchors.length >= 2 && a === A.anchors[0] ? null : a;   // 作成中の始点は「閉じる」
    }
    function down(x, y, opt) {
      if (E.gesture) cancel();
      const alt = !!(opt && opt.alt), ctrl = !!(opt && opt.ctrl) && !alt;   // 優先順位: Alt → Ctrl → 通常
      const k = (opt && opt.pxPerDoc) > 0 ? opt.pxPerDoc : 1, tol = HIT_PX / k, before = snap(), A = active(), drawing = !!(A && !A.closed && !A.finished);
      const g = { before, x, y, thr: DRAG_PX / k, moved: false, kind: "none", id: null, side: null, start: null, alt }; E.blocked = false;
      const take = (kind, a) => { g.kind = kind; g.id = a.id; g.start = clone(a); E.selected = a.id; E.selectedHandle = null; };
      const done = () => { E.gesture = g; return g.kind; };
      // Alt: アンカーの真上は、短いハンドルより点の変換を優先する
      const on = alt && A ? hitAnchor(A, x, y, DEL_PX / k) : null;
      if (on) { take("convert", on); return done(); }
      const hh = handleHit(x, y, tol);
      if (hh) { take("handle", hh.s); g.side = hh.side; E.selectedHandle = hh.side; return done(); }
      const mine = A ? hitAnchor(A, x, y, tol) : null;
      if (ctrl || alt) {   // Ctrl=移動／終了、Alt=点の変換。どちらもアンカーは追加しない
        if (mine) { take(ctrl ? "anchor" : "convert", mine); return done(); }
        const o = findOther(A, x, y, tol);
        if (o && o.a) { pick(o.p); take(ctrl ? "anchor" : "convert", o.a); return done(); }
        if (ctrl) { if (A && hitSegment(A, x, y, tol * 0.8)) return done(); if (o) { pick(o.p); return done(); } g.kind = "end"; }
        return done();
      }
      if (A) {
        if (drawing && A.anchors.length >= 2 && hitAnchor({ anchors: [A.anchors[0]] }, x, y, tol)) { A.closed = true; A.finished = true; E.editing = false; touch(A); take("closeDrag", A.anchors[0]); return done(); }
        if (mine) { if (dist(x, y, mine.anchorX, mine.anchorY) <= DEL_PX / k) take("delete", mine); return done(); }   // 近いが削除範囲外は何もしない
        const h = hitSegment(A, x, y, tol * 0.8); if (h) { take("insert", split(A, h)); return done(); }
      }
      if (drawing) { const n = mkAnchor(x, y); A.anchors.push(n); touch(A); take("new", n); return done(); }
      const o = findOther(A, x, y, tol); if (o) { pick(o.p); if (o.a) E.selected = o.a.id; return done(); }
      if (A && E.editing) { E.blocked = true; return done(); }
      g.created = true; E.editing = false; take("new", createPath(x, y)); return done();
    }
    function move(x, y, opt) {
      const g = E.gesture; if (!g || g.kind === "none") return false;
      if (g.kind === "delete" && opt && opt.alt) g.kind = "convert";
      if (!g.moved && dist(x, y, g.x, g.y) < g.thr) return false;
      g.moved = true; if (g.kind === "delete" || g.kind === "insert" || g.kind === "end") return false;
      const p = active(), a = selAnchor(); if (!p || !a) return false;
      if (g.kind === "new" || g.kind === "closeDrag" || g.kind === "convert") {
        a.rightHandleX = x; a.rightHandleY = y; a.leftHandleX = 2 * a.anchorX - x; a.leftHandleY = 2 * a.anchorY - y; a.pointType = "smooth";
      } else if (g.kind === "anchor") {
        const dx = x - g.x, dy = y - g.y, s = g.start;
        for (const [X, Y] of [["anchorX", "anchorY"], ["leftHandleX", "leftHandleY"], ["rightHandleX", "rightHandleY"]]) { a[X] = s[X] + dx; a[Y] = s[Y] + dy; }
      } else if (g.kind === "handle") {
        const mine = g.side === "right" ? ["rightHandleX", "rightHandleY"] : ["leftHandleX", "leftHandleY"], other = g.side === "right" ? ["leftHandleX", "leftHandleY"] : ["rightHandleX", "rightHandleY"];
        a[mine[0]] = x; a[mine[1]] = y;
        if (g.alt || (opt && opt.alt)) a.pointType = "corner";   // Alt: 左右のハンドルを個別に操作（反対側は動かない）
        else if (a.pointType === "smooth") {
          const len = dist(g.start[other[0]], g.start[other[1]], a.anchorX, a.anchorY), d = dist(x, y, a.anchorX, a.anchorY);
          if (d > 1e-9 && len > 1e-9) { a[other[0]] = a.anchorX - (x - a.anchorX) / d * len; a[other[1]] = a.anchorY - (y - a.anchorY) / d * len; }
        }
      }
      touch(p); return true;
    }
    function up(x, y, opt) {   // 戻り値: 履歴名（変更がなければ false）
      const g = E.gesture; if (!g) return false;
      if (g.kind === "delete" && opt && opt.alt) g.kind = "convert";   // 押した後にAltが入った場合も削除しない
      move(x, y, opt); E.gesture = null; E.selectedHandle = null;
      const p = active(), a = selAnchor();
      if (!g.moved && g.kind === "delete" && p && a) removeAnchor(p, a);
      if (!g.moved && g.kind === "convert" && p && a) straighten(p, a);
      if (!g.moved && g.kind === "end") {
        if (p && !p.closed && !p.finished) { p.finished = true; E.editing = false; E.selected = null; touch(p); }
        else { E.activeId = null; E.selected = null; E.editing = false; }
      }
      if (!changed(g.before)) return false;
      return g.created ? "PLT パス作成" : g.kind === "insert" || g.kind === "new" ? "PLT アンカー追加" : g.kind === "delete" ? "PLT アンカー削除" : g.kind === "closeDrag" ? "PLT パス閉鎖" : g.kind === "handle" ? "PLT ハンドル編集" : g.kind === "convert" ? "PLT 点の種類変更" : g.kind === "end" ? "PLT パス終了" : "PLT アンカー移動";
    }
    function cancel() { const g = E.gesture; if (!g) return false; E.gesture = null; restore(g.before); return true; }

    function op(name, fn) { cancel(); const before = snap(); const r = fn(); if (r === false || !changed(before)) return false; return name; }
    const newPath = () => { cancel(); const r = finish(); E.activeId = null; E.selected = null; return r; };
    const finish = () => op("PLT パス終了", () => { const p = active(); if (!p || p.finished) return false; p.finished = true; touch(p); });
    const closePath = () => op("PLT パス閉鎖", () => { const p = active(); if (!p || p.closed || p.anchors.length < 2) return false; p.closed = true; p.finished = true; touch(p); });
    const deletePath = () => op("PLT パス削除", () => { const i = E.paths.findIndex((p) => p.pathId === E.activeId); if (i < 0) return false; E.paths.splice(i, 1); E.activeId = null; E.selected = null; });
    const deleteAnchor = () => op("PLT アンカー削除", () => { const p = active(), a = selAnchor(); if (!p || !a) return false; removeAnchor(p, a); });
    const toggleType = () => op("PLT 点の種類変更", () => {
      const p = active(), a = selAnchor(); if (!p || !a) return false; touch(p);
      if (a.pointType === "smooth" || hasL(a) || hasR(a)) { a.pointType = "corner"; a.leftHandleX = a.rightHandleX = a.anchorX; a.leftHandleY = a.rightHandleY = a.anchorY; return; }
      const n = p.anchors.length, i = p.anchors.indexOf(a), prev = i > 0 || p.closed ? p.anchors[(i - 1 + n) % n] : a, next = i < n - 1 || p.closed ? p.anchors[(i + 1) % n] : a;
      let tx = next.anchorX - prev.anchorX, ty = next.anchorY - prev.anchorY; const d = Math.hypot(tx, ty); if (d < 1e-9) return false; tx /= d; ty /= d;
      const ll = dist(a.anchorX, a.anchorY, prev.anchorX, prev.anchorY) / 3, lr = dist(a.anchorX, a.anchorY, next.anchorX, next.anchorY) / 3;
      a.leftHandleX = a.anchorX - tx * ll; a.leftHandleY = a.anchorY - ty * ll; a.rightHandleX = a.anchorX + tx * lr; a.rightHandleY = a.anchorY + ty * lr; a.pointType = "smooth";
    });
    const setActive = (id) => { cancel(); if (!E.paths.some((p) => p.pathId === id)) return false; E.activeId = id; E.selected = null; E.editing = true; return true; };
    // Helperへ送る表示データ（書式は native-helper/src/path_overlay.h）
    function overlay(extra) {
      const out = (extra || []).slice(), f = (v) => Number(v).toFixed(2), A = active();
      for (const p of E.paths) { const act = p === A ? 1 : 0; for (const s of segments(p)) out.push("c," + s.p.map(f).join(",") + "," + act); }
      if (A) {
        const s = selAnchor();
        if (s) { if (hasL(s)) out.push("h," + [s.anchorX, s.anchorY, s.leftHandleX, s.leftHandleY].map(f).join(",") + "," + (E.selectedHandle === "left" ? 1 : 0)); if (hasR(s)) out.push("h," + [s.anchorX, s.anchorY, s.rightHandleX, s.rightHandleY].map(f).join(",") + "," + (E.selectedHandle === "right" ? 1 : 0)); }
        for (const a of A.anchors) out.push("p," + f(a.anchorX) + "," + f(a.anchorY) + "," + (a.pointType === "smooth" ? 1 : 0) + "," + (a.id === E.selected ? 1 : 0));
      }
      return out.join(";");
    }
    Object.assign(E, { active, selAnchor, reset, down, move, up, cancel, newPath, finish, closePath, deletePath, deleteAnchor, toggleType, setActive, deleteTarget, overlay });
    return E;
  }
  const api = { createEditor, segments, bezier, nearestOnSegment, hasL, hasR, HIT_PX, DRAG_PX };
  if (typeof module !== "undefined" && module.exports) module.exports = api; root.PathModel = api;
})(typeof window !== "undefined" ? window : globalThis);
