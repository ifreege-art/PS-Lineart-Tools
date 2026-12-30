// 入力ON中の入力の振り分け: Photoshopの現在ツールを見て、PLTがペンを取るかPhotoshopへ通すかをHelperへ伝える。
//  CAPTURE にあるツールだけがPLTの描画対象。それ以外・不明・取得失敗はすべてPhotoshopへ通す。
//  paintbrushTool は Photoshop 24.7.2 の診断レポートで確認したID。他のツールのIDは推測せず、実機で観測した値を診断レポートに残す。
(function (root) {
  const CAPTURE = ["paintbrushTool"];
  const captures = (id) => CAPTURE.includes(id);
  function create(o) {   // o: { app, send(msg)->boolean, action?, interval? }
    const S = { toolId: null, sent: null, seen: [], timer: null };
    const read = () => { try { const t = o.app.currentTool; return t && t.id ? String(t.id) : ""; } catch (e) { return ""; } };
    // 現在のツールを読み、変化したとき（force なら必ず）だけHelperへ送る
    S.check = (force) => {
      const id = read(); S.toolId = id;
      if (id && !S.seen.includes(id) && S.seen.length < 60) S.seen.push(id);
      if (!force && id === S.sent) return false;
      if (!o.send({ type: "toolState", toolId: id, capture: captures(id) })) { S.sent = null; return false; }
      S.sent = id; return true;
    };
    S.start = () => {
      if (S.timer) return;
      S.timer = setInterval(() => S.check(false), o.interval || 150);   // 通知が来ない環境でも追従する
      // ツール切り替えの通知（来れば即時に反映。来なくても定期確認で反映される）
      try { if (o.action && o.action.addNotificationListener) Promise.resolve(o.action.addNotificationListener(["select"], () => setTimeout(() => S.check(false), 0))).catch(() => {}); } catch (e) { /* 定期確認のみ */ }
    };
    S.stop = () => { if (S.timer) clearInterval(S.timer); S.timer = null; };
    S.diag = () => ({ current: S.toolId, captured: captures(S.toolId), captureList: CAPTURE, observedToolIds: S.seen.slice() });
    return S;
  }
  const api = { CAPTURE, captures, create };
  if (typeof module !== "undefined" && module.exports) module.exports = api; root.ToolRoute = api;
})(typeof window !== "undefined" ? window : globalThis);
