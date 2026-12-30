// Phase 5.1 実機チェック（開発・診断ツール）。実際に起動しているHelperとの通信・設定同期・状態同期を、パネルのボタン1つで確認する。
// これは「Photoshop+Windows上の実Helper」に対して実行される確認で、Nodeのモックではない。ズーム/パン・Space・手振れ補正の見た目などの操作確認は下の手動チェック項目を参照。
(function () {
  const $ = (id) => document.getElementById(id), wait = (ms) => new Promise((r) => setTimeout(r, ms));
  async function run() {
    const out = [], add = (name, ok, info) => out.push({ name, ok, info: info || "" }), A = window.PLTApp, S = window.PLTSettings;
    const show = (busy) => { const e = $("selfCheckResult"); if (!e) return; e.textContent = (busy ? "実行中…\n" : "") + out.map((r) => (r.ok === null ? "・情報 " : r.ok ? "・PASS " : "・FAIL ") + r.name + (r.info ? " — " + r.info : "")).join("\n"); };
    const info = (name, v) => add(name, null, v);
    try {
      let st = A.status(); add("Helperに接続（認証済み）", st.connected && st.uiControl, "helper v" + (st.helperVersion || "?")); show(true);
      if (!st.connected || !st.uiControl) { show(false); return out; }
      const ack = await A.request({ type: "cmd", action: "getState" }, 3000); await wait(250);
      add("getState: cmdAckと状態通知を受信", ack.ok && !!window.UI.helper && window.UI.helper.state === ack.state, "ack.state=" + ack.state + " / 通知=" + (window.UI.helper && window.UI.helper.state)); show(true);
      const rid = "selfcheck-" + Date.now(); const a1 = await A.request({ type: "cmd", action: "stop", requestId: rid }, 3000), a2 = await A.request({ type: "cmd", action: "stop", requestId: rid }, 3000);
      add("同じrequestIdの再送は同じACKを返す（二重実行しない）", a1.ok && a2.ok && a1.requestId === a2.requestId && a1.state === a2.state && a1.code === a2.code); show(true);
      // 設定の往復（元の設定は最後に復元）
      const orig = window.UI.settings, sy = window.UI.sync; const t1 = Object.assign({}, S.sanitize(orig), { width: 7.5, pressure: !orig.pressure, smooth: { enabled: !orig.smooth.enabled, amount: 55, follow: 45, pressure: 20 }, aa: orig.aa === "aa1" ? "aa2" : "aa1" });
      const snap = S.sanitize(t1); const base = ++sy.rev; const r1 = await A.request(Object.assign({ type: "settings", rev: base }, S.toHelper(snap)), 3000); await wait(300); const h = window.UI.helper || {};
      add("設定変更がHelperに適用される（settingsAck）", r1.ok && r1.appliedRev === base, "rev=" + r1.appliedRev + (r1.reason ? " " + r1.reason : ""));
      add("Helperの状態通知が同じ値（線幅・筆圧・手振れ補正）", h.settingsRev === base && Math.abs(h.width - 7.5) < 0.01 && h.pressure === S.toHelper(snap).pressureEnabled && h.smoothEnabled === snap.smooth.enabled && h.smoothAmount === 55, "width=" + h.width + " pressure=" + h.pressure + " smooth=" + h.smoothEnabled + "/" + h.smoothAmount); show(true);
      const bad = await A.request(Object.assign({ type: "settings", rev: ++sy.rev }, S.toHelper(snap), { baseWidthPx: 9999 }), 3000); await wait(200);
      add("不正な設定は拒否され、適用済みの設定は変わらない", !bad.ok && (window.UI.helper || {}).settingsRev === base, "code=" + bad.code);
      const stale = await A.request(Object.assign({ type: "settings", rev: base - 1 }, S.toHelper(snap)), 3000); add("古いリビジョンは拒否される", !stale.ok && stale.code === "STALE", "code=" + stale.code); show(true);
      sy.push(true); await wait(600); const h2 = window.UI.helper || {}; add("元の設定へ復元し、Helperと一致", sy.isSynced() && h2.settingsRev === sy.appliedRev && Math.abs(h2.width - window.UI.settings.width) < 0.01, "rev=" + sy.appliedRev + " width=" + h2.width);
      st = A.status(); const hh = window.UI.helper || {};
      info("校正", "valid=" + hh.calValid + " kind=" + hh.calKind + " 自動追従=" + hh.autoView + " ビュー情報(Helper受信)=" + hh.haveView + (hh.calWhy ? " 理由=" + hh.calWhy : ""));
      const dv = A.diagView(); info("ビュー行列(UXP取得)", "ok=" + dv.viewOk + " fail=" + dv.viewFail + " " + JSON.stringify(dv.viewProbeInfo || {}));
      info("ナビゲーション入力透過(nav)", "現在=" + hh.nav + "（描画モード中にSpace/Ctrlを押しながらこのチェックを再実行、またはパネルの状態で確認）");
      const rstate = window.UI.helper && window.UI.helper.state; const cs = await A.request({ type: "cmd", action: "getState" }, 3000); add("UXPの表示状態とHelperの実状態が一致", cs.state === rstate, "UXP表示=" + rstate + " Helper=" + cs.state);
    } catch (e) { add("実行中に例外", false, String(e && e.message || e)); }
    show(false); try { window.Diag && Diag.event("selfcheck", out); } catch (e) { /* */ } return out;
  }
  document.addEventListener("DOMContentLoaded", () => {});
  const b = $("btnSelfCheck"); if (b) b.addEventListener("click", () => { b.disabled = true; run().finally(() => { b.disabled = false; }); });
  window.SelfCheck = { run };
})();
