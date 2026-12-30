// Helperとの接続管理（自動接続・再接続・要求/応答(requestId)・タイムアウト）。UXP/ブラウザ非依存の純粋ロジック（WebSocketとタイマーは注入可能）。
//  状態: idle(未開始) → connecting → authing → connected → (切断) retrying → connecting …  / authFailed(接続コード不一致。再試行しない)
//  request(): requestId を付けて送信し、Helperの cmdAck / settingsAck を待つ。timeout・切断時は reject（code: TIMEOUT / DISCONNECTED / NOT_CONNECTED）。
(function (root) {
  const BACKOFF = [500, 1000, 2000, 3000, 5000];   // 以後は5秒間隔
  const backoff = (n) => BACKOFF[Math.min(n, BACKOFF.length - 1)];
  function create(o) {
    const WS = o.WebSocketCtor, url = o.url, T = o.timers || { setTimeout: setTimeout.bind(globalThis), clearTimeout: clearTimeout.bind(globalThis) }, log = o.log || (() => {});
    const L = { state: "idle", sessionId: null, helloAck: null, attempt: 0, ws: null, token: null, pending: new Map(), seq: 0, wantRun: false, lastError: "" };
    let retryTimer = null, openTimer = null;
    const setState = (s, info) => { if (L.state === s) return; L.state = s; if (o.onState) o.onState(s, info); };
    const rid = () => Date.now().toString(36) + "-" + (++L.seq).toString(36) + Math.floor(Math.random() * 1e6).toString(36);
    function failAll(code, msg) { for (const [, p] of L.pending) { T.clearTimeout(p.timer); p.reject(Object.assign(new Error(msg), { code })); } L.pending.clear(); }
    function schedule() {
      if (!L.wantRun || L.state === "authFailed") return; setState("retrying"); const d = backoff(L.attempt++); T.clearTimeout(retryTimer); retryTimer = T.setTimeout(() => open(), d);
      log("[再接続] " + d + "ms後に再試行（" + L.attempt + "回目）");
    }
    function open() {
      if (!L.wantRun) return; const token = o.getToken ? o.getToken() : L.token; if (!token) { setState("idle", { reason: "no-token" }); return; }
      L.token = token; setState("connecting"); let ws;
      try { ws = new WS(url); } catch (e) { L.lastError = String(e && e.message || e); log("[WS生成失敗] " + L.lastError); schedule(); return; }
      L.ws = ws; let opened = false, closed = false; T.clearTimeout(openTimer);
      openTimer = T.setTimeout(() => { if (!opened && L.ws === ws) { log("[接続失敗] 5秒以内にopenなし"); try { ws.close(); } catch (e) { /* */ } } }, 5000);
      ws.onopen = () => { opened = true; T.clearTimeout(openTimer); setState("authing"); log("[WS open] hello送信"); ws.send(JSON.stringify({ type: "hello", protocolVersion: o.protocol || 1, token, client: "uxp-panel", clientVersion: o.version || "" })); };
      ws.onerror = (e) => { L.lastError = String(e && (e.message || e.type) || "unknown"); log("[WS error] " + L.lastError); };
      ws.onclose = (e) => {
        if (closed) return; closed = true; T.clearTimeout(openTimer); const was = L.state; if (L.ws === ws) L.ws = null; L.sessionId = null; L.helloAck = null;
        failAll("DISCONNECTED", "Helperとの接続が切れました"); log("[WS close] code=" + (e && e.code) + " state=" + was);
        if (o.onDisconnected) o.onDisconnected(was === "connected");
        if (L.authRejected) { L.authRejected = false; setState("authFailed"); return; }
        if (L.wantRun) { if (was === "connected") L.attempt = 0; schedule(); } else setState("idle");
      };
      ws.onmessage = (ev) => {
        let m; try { m = JSON.parse(typeof ev.data === "string" ? ev.data : ""); } catch (e) { log("非JSONを無視"); return; }
        if (m.type === "helloAck") { L.sessionId = m.sessionId; L.helloAck = m; L.attempt = 0; setState("connected"); if (o.onConnected) o.onConnected(m); return; }
        if (m.type === "error" && /auth failed/i.test(String(m.msg))) { L.authRejected = true; log("[認証失敗] 接続コード不一致"); return; }
        if ((m.type === "cmdAck" || m.type === "settingsAck") && m.requestId && L.pending.has(m.requestId)) { const p = L.pending.get(m.requestId); L.pending.delete(m.requestId); T.clearTimeout(p.timer); p.resolve(m); return; }
        if (o.onMessage) o.onMessage(m);
      };
    }
    L.start = () => { L.wantRun = true; L.attempt = 0; if (L.state === "authFailed") setState("idle"); if (!L.ws) { T.clearTimeout(retryTimer); open(); } };
    L.stop = () => { L.wantRun = false; T.clearTimeout(retryTimer); T.clearTimeout(openTimer); const ws = L.ws; if (ws) { try { ws.close(); } catch (e) { /* */ } } else setState("idle"); failAll("DISCONNECTED", "切断しました"); };
    L.setToken = (t) => { L.token = t; };
    L.isOpen = () => !!(L.ws && L.ws.readyState === 1 && L.sessionId);
    L.send = (m) => { if (!L.isOpen()) return false; try { L.ws.send(JSON.stringify(Object.assign({ sessionId: L.sessionId }, m))); return true; } catch (e) { return false; } };
    L.request = (m, timeoutMs) => new Promise((resolve, reject) => {
      if (!L.isOpen()) { reject(Object.assign(new Error("Helperに接続していません"), { code: "NOT_CONNECTED" })); return; }
      const requestId = m.requestId || rid(); const timer = T.setTimeout(() => { L.pending.delete(requestId); reject(Object.assign(new Error("Helperから応答がありません"), { code: "TIMEOUT", requestId })); }, timeoutMs || 3000);
      L.pending.set(requestId, { resolve, reject, timer }); if (!L.send(Object.assign({}, m, { requestId }))) { L.pending.delete(requestId); T.clearTimeout(timer); reject(Object.assign(new Error("送信に失敗しました"), { code: "NOT_CONNECTED" })); }
    });
    return L;
  }
  const api = { create, backoff, BACKOFF };
  if (typeof module !== "undefined" && module.exports) module.exports = api; root.PLTLink = api;
})(typeof window !== "undefined" ? window : globalThis);
