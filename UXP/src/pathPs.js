// PLTのパスとPhotoshopネイティブパス(Document.pathItems)の同期・復元・標準ヒストリー操作。
//  確定した状態の正本はPhotoshopのヒストリー。1回の操作を suspendHistory/resumeHistory で1つの履歴状態にする（失敗時は巻き戻す）。
//  名前: "PLT_PATH_<id>_r<版4桁>_n<番号>[_フラグ]"（フラグ: o=作成中, d=出力レイヤーへ確定済み, m=選択レイヤーへ統合済み）。
//  更新は常に「新しい版の名前で作成→確認→旧版を削除」で行い、名前の変更(setter)に頼らない。旧形式("PLT_PATH_<id> <表示名> …")も読み込む。
//  この形式以外のパス（利用者のパス）は一切変更・削除しない。
//  座標の単位とハンドル方向は公式に記載がないため、確認用パスを作って読み取り判定する（calibrate）。
(function (root) {
  const NEW_RE = /^PLT_PATH_([0-9a-z]+)_r(\d+)_n(\d+)(?:_([odm]+))?$/;
  const NAME_RE = /^PLT_PATH_([0-9a-z]+) (.*?)(?: ~r([0-9a-z]+))?( ~m)?( ~o)?( ~tmp)?$/;   // 旧形式(0.9.0〜0.9.3)
  const OPS = ["PLT パス作成", "PLT アンカー追加", "PLT アンカー削除", "PLT アンカー移動", "PLT ハンドル編集", "PLT 点の種類変更", "PLT パス閉鎖", "PLT パス終了", "PLT パス削除", "PLT 線画確定", "PLT 線画再確定", "PLT レイヤー統合", "PLT 作業レイヤー破棄", "PLT 作業データ保持"];
  const numOf = (p) => { const m = /(\d+)/.exec(p.name || ""); return m ? Number(m[1]) : 1; };
  const flagsOf = (p) => (p.finished ? "" : "o") + (p.done ? "d" : "") + (p.merged ? "m" : "");
  const nameOf = (p, seq) => { const f = flagsOf(p); return "PLT_PATH_" + p.pathId + "_r" + String(seq || p.seq || 1).padStart(4, "0") + "_n" + numOf(p) + (f ? "_" + f : ""); };
  const stateSig = (p) => numOf(p) + flagsOf(p);
  const geomSig = (p) => JSON.stringify([p.closed, p.anchors.map((a) => [a.anchorX, a.anchorY, a.leftHandleX, a.leftHandleY, a.rightHandleX, a.rightHandleY, a.pointType === "smooth" ? 1 : 0].map((v) => Math.round(v * 1000) / 1000))]);
  const err = (code, msg, stage) => Object.assign(new Error(msg), { code, stage });
  function findPoint(o, depth) {   // batchPlayの記述子から、anchorを持つ最初の点を探す
    if (!o || typeof o !== "object" || depth > 10) return null;
    if (o.anchor && o.anchor.horizontal !== undefined) return o;
    for (const k in o) { const r = findPoint(o[k], depth + 1); if (r) return r; } return null;
  }

  function create(o) {
    const ps = o.ps, log = o.log || (() => {}), uuid = o.uuid || (() => Math.floor(Math.random() * 1e12).toString(36));
    const synced = new Map(), cals = new Map(Object.entries(o.cals || {})), info = { calibration: null, trace: [], stats: { added: 0, nameAsRequested: 0, fixedBySetter: 0, fixedByDuplicate: 0, nameFailed: 0 } };
    const app = ps.app;
    const trace = (e) => { info.trace.push(Object.assign({ at: new Date().toISOString() }, e)); if (info.trace.length > 60) info.trace.shift(); };
    const list = (c) => { const out = []; if (c) for (let i = 0; i < c.length; i++) out.push(c[i]); return out; };
    const findDoc = (docId) => { const d = app.activeDocument; return d && String(d.id) === String(docId) ? d : null; };
    const byName = (doc, name) => list(doc.pathItems).find((p) => p.name === name) || null;
    const historyId = (docId) => { const d = findDoc(docId); if (!d) return null; const h = d.activeHistoryState; return h ? h.id : null; };
    function ctor(name) {   // サンプルコードはグローバル名で生成している。環境により公開場所が違う可能性があるため順に確認する
      const c = (app && app[name]) || ps[name] || (typeof globalThis !== "undefined" && globalThis[name]) || (name === "PathPointInfo" && typeof PathPointInfo === "function" ? PathPointInfo : null) || (name === "SubPathInfo" && typeof SubPathInfo === "function" ? SubPathInfo : null);   // eslint-disable-line no-undef
      if (typeof c !== "function") throw err("PATH_API_UNAVAILABLE", name + " がこのPhotoshopで利用できません", "construct"); return c;
    }
    function subPath(points, closed) {
      const PPI = ctor("PathPointInfo"), SPI = ctor("SubPathInfo"), K = ps.constants.PointKind;
      const s = new SPI(); s.closed = closed; s.operation = ps.constants.ShapeOperation.SHAPEXOR;
      s.entireSubPath = points.map((q) => { const i = new PPI(); i.anchor = q.anchor; i.leftDirection = q.left; i.rightDirection = q.right; i.kind = q.smooth ? K.SMOOTHPOINT : K.CORNERPOINT; return i; });
      return s;
    }
    // modal内で1つの履歴状態にまとめる。keep=false は必ず巻き戻す（確認用の一時操作）
    async function modal(doc, name, fn, keep) {
      return ps.core.executeAsModal(async (ctx) => {
        const h = ctx && ctx.hostControl;
        if (!h || !h.suspendHistory) throw err("HISTORY_UNAVAILABLE", "ヒストリーをまとめる機能が利用できません", "suspendHistory");
        const sus = await h.suspendHistory({ documentID: doc.id, name });
        let ok = false;
        try { const r = await fn(); ok = true; return r; }
        finally { await h.resumeHistory(sus, ok && keep !== false); }
      }, { commandName: name });
    }
    // PathItems.add の戻り値を正とし、ID → 名前 → 追加された項目 の順で照合する。照合できなければ失敗
    async function addPath(doc, name, subs, meta) {
      const before = list(doc.pathItems).map((p) => p.id);
      const ret = await doc.pathItems.add(name, subs);
      let made = null, foundBy = "";
      for (let attempt = 0; attempt < 3 && !made; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, 60));
        const items = list(doc.pathItems);
        if (ret && ret.id !== undefined) { made = items.find((p) => p.id === ret.id) || null; foundBy = "id"; }
        if (!made) { made = items.find((p) => p.name === name) || null; foundBy = "name"; }
        if (!made) { const fresh = items.filter((p) => p.id !== undefined && !before.includes(p.id)); if (fresh.length === 1) { made = fresh[0]; foundBy = "new-item"; } }
      }
      if (!made && ret && ret.subPathItems) { made = ret; foundBy = "return-value"; }
      trace(Object.assign({ stage: "add", mods: o.mods ? Object.assign({}, o.mods()) : null, requested: name, returnedName: ret && ret.name, returnedId: ret && ret.id, countBefore: before.length, countAfter: list(doc.pathItems).length, found: !!made, foundBy: made ? foundBy : "" }, meta));
      if (!made) throw err("PATH_NOT_FOUND", "作成したパスが見つかりません", "add");
      info.stats.added++;
      if (made.name === name) { info.stats.nameAsRequested++; return made; }
      return ensureName(doc, made, name, before, meta);
    }
    // 指定名で作られなかった場合: setterで改名 → 効かなければ公式の duplicate(name) で複製し元を削除。どれも読み戻しで確認する
    async function ensureName(doc, made, name, before, meta) {
      const got = String(made.name), madeId = made.id; let setterError = "", duplicateError = "";
      const readBack = async () => { let b = byName(doc, name); if (!b) { await new Promise((r) => setTimeout(r, 60)); b = byName(doc, name); } return b; };
      // 今回の add で増えた項目だけを指す（参照の使い回しをしない）
      const mine = () => list(doc.pathItems).find((p) => p.id === madeId && String(p.name) === got && !before.includes(p.id)) || null;
      try { made.name = name; } catch (e) { setterError = String(e && e.message || e); }
      let back = await readBack(), method = back ? "setter" : "";
      if (!back && mine()) {
        try { await mine().duplicate(name); } catch (e) { duplicateError = String(e && e.message || e); }
        back = await readBack();
        if (back) { method = "duplicate"; const orig = mine(); if (orig) await orig.remove(); back = byName(doc, name); }
      }
      trace(Object.assign({ stage: "name-mismatch", requested: name, actual: got, fixedBy: back ? method : "", setterError, duplicateError }, meta));
      info.stats[!back ? "nameFailed" : method === "setter" ? "fixedBySetter" : "fixedByDuplicate"]++;
      if (!back) { const orig = mine(); if (orig) await orig.remove(); throw err("PATH_NAME_MISMATCH", "指定した名前でパスを作れませんでした（指定 " + name + " / 実際 " + got + "）", "add"); }
      return back;
    }
    // 単位(inputPerPx)とハンドル方向の判定。modal内で呼ぶ
    async function calibrate(doc) {
      const key = "r" + doc.resolution; if (cals.has(key)) { info.calibration = cals.get(key); return cals.get(key); }
      const c = { inputPerPx: 1, domPerInput: 1, rightIsOut: true, unitVerified: false, directionVerified: false, note: "" };
      const name = "PLT_PROBE_" + uuid();
      const probe = await addPath(doc, name, [subPath([{ anchor: [100, 100], left: [100, 130], right: [130, 100], smooth: false }, { anchor: [200, 200], left: [200, 200], right: [200, 200], smooth: false }], false)], { documentId: String(doc.id), pathId: "probe" });
      try {
        const dom = probe.subPathItems[0].pathPoints[0].anchor; if (dom && dom[0] > 0) c.domPerInput = dom[0] / 100;
        const r = await ps.action.batchPlay([{ _obj: "get", _target: [{ _ref: "path", _name: name }, { _ref: "document", _id: doc.id }] }], {});
        const q = findPoint(r && r[0], 0);
        const px = (v) => (v && v._unit === "pixelsUnit" ? v._value : v && v._unit === "distanceUnit" ? v._value * doc.resolution / 72 : NaN);
        if (q) {
          const ax = px(q.anchor.horizontal), ay = px(q.anchor.vertical);
          if (ax > 0 && ay > 0) {
            c.inputPerPx = 100 / ax; c.unitVerified = true;
            if (q.forward) { const fx = px(q.forward.horizontal) - ax, fy = px(q.forward.vertical) - ay; if (Math.abs(fx - fy) > 1e-3) { c.rightIsOut = fx > fy; c.directionVerified = true; } }
          } else c.note = "記述子の単位を解釈できません: " + JSON.stringify(q.anchor).slice(0, 200);
        } else c.note = "記述子から点を読み取れません";
      } catch (e) { c.note = "確認用パスの読み取りに失敗: " + (e && e.message || e); }
      finally { await probe.remove(); }
      info.calibration = c; log("パス座標の判定: " + JSON.stringify(c));
      if (c.unitVerified) { cals.set(key, c); if (o.saveCals) o.saveCals(Object.fromEntries(cals)); }
      return c;
    }
    const toInfo = (p, c) => subPath(p.anchors.map((a) => {
      const v = (x, y) => [x * c.inputPerPx, y * c.inputPerPx], inH = v(a.leftHandleX, a.leftHandleY), outH = v(a.rightHandleX, a.rightHandleY);
      return { anchor: v(a.anchorX, a.anchorY), left: c.rightIsOut ? inH : outH, right: c.rightIsOut ? outH : inH, smooth: a.pointType === "smooth" };
    }), p.closed);
    function verify(item, p, c) {
      const sp = item.subPathItems; if (!sp || sp.length !== 1) return "サブパス数が不正です";
      const pts = sp[0].pathPoints; if (pts.length !== p.anchors.length) return "アンカー数が一致しません";
      if (!!sp[0].closed !== !!p.closed) return "開閉状態が一致しません";
      const f = c.inputPerPx * c.domPerInput, tol = Math.max(0.5, 0.5 * f);
      for (let i = 0; i < pts.length; i++) { const a = pts[i].anchor; if (Math.abs(a[0] - p.anchors[i].anchorX * f) > tol || Math.abs(a[1] - p.anchors[i].anchorY * f) > tol) return "アンカー座標が一致しません"; }
      return "";
    }
    async function replace(doc, p, prev, c, meta) {   // 新しい版の名前で生成 → 確認 → 古い版を削除（改名しない）
      let seq = (prev ? prev.seq : p.seq || 0) + 1; while (byName(doc, nameOf(p, seq))) seq++;
      const final = nameOf(p, seq), made = await addPath(doc, final, [toInfo(p, c)], meta);
      const why = verify(made, p, c);
      if (why) { await made.remove(); trace(Object.assign({ stage: "verify", error: why }, meta)); throw err("PATH_VERIFY_FAILED", why, "verify"); }
      if (prev) await removeNamed(doc, prev.nativeName, meta, final);
      return { nativeName: final, seq };
    }
    // 名前が完全一致する1件だけを削除し、消えたことを確認する。失敗したら新しく作った分を取り消す
    async function removeNamed(doc, name, meta, made) {
      const old = byName(doc, name); trace(Object.assign({ stage: "remove-old", target: name, found: !!old }, meta));
      try { if (old) await old.remove(); if (byName(doc, name)) throw err("PATH_REMOVE_FAILED", "古いパスを削除できませんでした: " + name, "remove"); }
      catch (e) { const fresh = made && byName(doc, made); if (fresh) await fresh.remove(); throw e; }
    }
    const entry = (p, nativeName, seq) => ({ nativeName, seq, geom: geomSig(p), state: stateSig(p) });
    // 1回の操作分を Photoshop へ反映する（historyName で履歴1件）。2点未満のパスはできなければ下書き扱い(deferred)
    async function sync(docId, paths, activeId, historyName) {
      const doc = findDoc(docId); if (!doc) throw err("DOCUMENT_CHANGED", "対象のドキュメントがアクティブではありません", "document");
      const map = synced.get(String(docId)) || new Map();
      const want = new Map(paths.filter((p) => p.anchors.length >= 1).map((p) => [p.pathId, p]));
      for (const p of want.values()) if (p.done && map.has(p.pathId) && map.get(p.pathId).geom !== geomSig(p)) p.done = false;   // 形を変えたら未確定に戻す
      const remove = [...map.keys()].filter((id) => !want.has(id));
      const change = [...want.values()].filter((p) => !map.has(p.pathId) || map.get(p.pathId).geom !== geomSig(p) || map.get(p.pathId).state !== stateSig(p));
      const state = () => { const o = {}; for (const [id, e] of synced.get(String(docId)) || []) o[id] = { nativeName: e.nativeName, seq: e.seq, done: want.has(id) && !!want.get(id).done }; return o; };
      if (!remove.length && !change.length) return { changed: 0, deferred: [], historyId: historyId(docId), state: state() };
      const next = new Map(map), deferred = [];
      await modal(doc, historyName, async () => {
        for (const id of remove) { await removeNamed(doc, map.get(id).nativeName, { documentId: String(docId), pathId: id }); next.delete(id); }
        if (!change.length) return;
        const c = await calibrate(doc);
        for (const p of change) {
          const prev = map.get(p.pathId) || null, meta = { documentId: String(docId), pathId: p.pathId };
          try { const r = await replace(doc, p, prev, c, meta); next.set(p.pathId, entry(p, r.nativeName, r.seq)); }
          catch (e) {
            if (p.anchors.length >= 2 || prev) throw e;
            trace(Object.assign({ stage: "single-point", error: String(e && e.message || e) }, meta)); deferred.push(p.pathId);   // 1点のパスを作れない環境: 2点目で保存する
          }
        }
        const act = activeId && next.get(activeId); if (act) { const it = byName(doc, act.nativeName); if (it && it.select) await it.select(); }
      });
      synced.set(String(docId), next);
      return { changed: remove.length + change.length - deferred.length, deferred, historyId: historyId(docId), state: state() };
    }
    // 線画確定と同じ履歴（呼び出し側のmodal内）で使う。remove=true: パスを削除 / false: 確定済みの版に置き換える
    async function finalize(docId, p, remove) {
      const doc = findDoc(docId); if (!doc) throw err("DOCUMENT_CHANGED", "対象のドキュメントがアクティブではありません", "document");
      const map = synced.get(String(docId)) || new Map(), prev = map.get(p.pathId), meta = { documentId: String(docId), pathId: p.pathId };
      if (!prev || !byName(doc, prev.nativeName)) throw err("PATH_NOT_FOUND", "確定するパスがPhotoshopに見つかりません", "finalize");
      if (remove) { await removeNamed(doc, prev.nativeName, meta); return; }
      await replace(doc, p, prev, await calibrate(doc), meta);
    }
    // ドキュメント内のPLT管理パスを読み込む（ドキュメントは変更しない。座標判定が未実施の解像度だけ、一時パスを作って巻き戻す）
    async function restore(docId) {
      const doc = findDoc(docId); if (!doc) return { paths: [], skipped: [], historyId: null };
      const found = new Map(), skipped = [];
      for (const it of list(doc.pathItems)) {
        const name = String(it.name); let m = NEW_RE.exec(name), e = null;
        if (m) { const f = m[4] || ""; e = { id: m[1], item: it, label: "パス " + Number(m[3]), seq: Number(m[2]), open: f.includes("o"), done: f.includes("d"), merged: f.includes("m"), tmp: false, old: false }; }
        else if ((m = NAME_RE.exec(name))) e = { id: m[1], item: it, label: m[2], seq: 0, open: !!m[5], done: false, merged: !!m[4], tmp: !!m[6], old: true };
        else continue;
        const prev = found.get(e.id);
        if (prev) {
          const better = (prev.tmp && !e.tmp) || (prev.old && !e.old) || (prev.old === e.old && e.seq > prev.seq);
          if (!e.tmp && !prev.tmp) skipped.push({ name: (better ? prev : e).item.name, why: "同じIDのPLTパスが複数あります（複製されたパス）" });
          if (!better) continue;
        }
        found.set(e.id, e);
      }
      const map = new Map();
      if (!found.size) { synced.set(String(docId), map); return { paths: [], skipped, historyId: historyId(docId) }; }
      let c = cals.get("r" + doc.resolution);
      if (!c) await modal(doc, "PLT 座標確認", async () => { c = await calibrate(doc); }, false);
      info.calibration = c;
      const K = ps.constants.PointKind, f = c.inputPerPx * c.domPerInput, paths = [];
      for (const [id, e] of found) {
        try {
          const sp = e.item.subPathItems; if (!sp || sp.length !== 1) { skipped.push({ name: e.item.name, why: "サブパスが1つではないため読み込みません" }); continue; }
          const anchors = list(sp[0].pathPoints).map((q, i) => {
            const a = q.anchor, l = c.rightIsOut ? q.leftDirection : q.rightDirection, r = c.rightIsOut ? q.rightDirection : q.leftDirection;
            return { id: id + "-" + i, anchorX: a[0] / f, anchorY: a[1] / f, leftHandleX: l[0] / f, leftHandleY: l[1] / f, rightHandleX: r[0] / f, rightHandleY: r[1] / f, pointType: q.kind === K.SMOOTHPOINT ? "smooth" : "corner" };
          });
          const closed = !!sp[0].closed;
          const p = { pathId: id, documentId: String(docId), name: e.label, seq: e.seq, done: e.done, merged: e.merged, closed, finished: !e.open || closed, anchors, nativePathName: e.item.name, historyStateId: historyId(docId), createdAt: null, updatedAt: null };
          paths.push(p); map.set(id, entry(p, e.item.name, e.seq));
        } catch (x) { skipped.push({ name: e.item.name, why: "読み取りに失敗: " + (x && x.message || x) }); }
      }
      synced.set(String(docId), map);
      return { paths, skipped, historyId: historyId(docId) };
    }
    // パネルの「元に戻す/やり直し」: Photoshopの標準ヒストリーを1つ移動する。対象がPLTの操作でなければ何もしない
    function stepTarget(docId, dir) {
      const d = findDoc(docId); if (!d || !d.historyStates || !d.activeHistoryState) return null;
      const h = list(d.historyStates), i = h.findIndex((x) => x.id === d.activeHistoryState.id); if (i < 0) return null;
      if (dir < 0) return i > 0 && OPS.includes(h[i].name) ? { doc: d, state: h[i - 1] } : null;
      return h[i + 1] && OPS.includes(h[i + 1].name) ? { doc: d, state: h[i + 1] } : null;
    }
    async function step(docId, dir) {
      const t = stepTarget(docId, dir); if (!t) return false;
      await ps.core.executeAsModal(async () => { t.doc.activeHistoryState = t.state; }, { commandName: dir < 0 ? "PLT 元に戻す" : "PLT やり直し" });
      return true;
    }
    async function select(docId, name) {   // 一覧で選んだパスをPhotoshop側でも選択表示
      const d = findDoc(docId), it = d && byName(d, name); if (it && it.select) await ps.core.executeAsModal(async () => it.select(), { commandName: "PLT パス選択" });
    }
    const item = (docId, pathId) => { const d = findDoc(docId), e = (synced.get(String(docId)) || new Map()).get(pathId); return d && e ? byName(d, e.nativeName) : null; };
    // 測定用の水平線パス。呼び出し側のmodal/履歴内で作り、履歴の巻き戻しで消える
    async function tempLine(doc, x0, x1, y) {
      const pt = (x, n) => ({ id: "t" + n, anchorX: x, anchorY: y, leftHandleX: x, leftHandleY: y, rightHandleX: x, rightHandleY: y, pointType: "corner" });
      return addPath(doc, "PLT_PROBE_" + uuid(), [toInfo({ anchors: [pt(x0, 0), pt(x1, 1)], closed: false }, await calibrate(doc))], { documentId: String(doc.id), pathId: "measure" });
    }
    // 比較テスト用: 任意のアンカー列から一時パスを作る
    async function tempPath(doc, anchors) { return addPath(doc, "PLT_PROBE_" + uuid(), [toInfo({ anchors, closed: false }, await calibrate(doc))], { documentId: String(doc.id), pathId: "compare" }); }
    return { tempPath, tempLine, sync, finalize, item, restore, step, select, canStep: (docId, dir) => !!stepTarget(docId, dir), historyId, info };
  }
  const api = { create, nameOf, geomSig, NEW_RE, NAME_RE, OPS };
  if (typeof module !== "undefined" && module.exports) module.exports = api; root.PathPs = api;
})(typeof window !== "undefined" ? window : globalThis);
