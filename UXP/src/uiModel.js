// 通常画面の状態表示モデル（純粋ロジック）。Helper/UXP/Photoshopの実状態から、日本語の状態文・ボタン有効/無効・案内を導く。内部エラーコードは通常画面に出さない。
(function (root) {
  const ADVICE = {
    NOT_CONNECTED: "Helperに接続していません。", TIMEOUT: "Helperから応答がありません。Helperが動作しているか確認してください。", NEED_CALIBRATION: "座標の校正が必要です。", BUSY_STOPPING: "停止処理中です。少し待ってからやり直してください。", BUSY_STARTING: "開始処理中です。", ALREADY_DRAWING: "すでに描画モードです。", NO_RESPONSE: "描画先の確認に応答がありませんでした。もう一度「描画モード開始」を押してください。", OVERLAY_FAILED: "Photoshopを前面にして、もう一度お試しください。",
    TARGET_LAYER_CHANGED: "描画先のレイヤーが変わりました。線画用レイヤーを選び直し、描画モードを開始し直してください。",
    LAYER_LOCKED: "選択中のレイヤーがロックされています。ロックを外すか、別のレイヤーを選んでください。",
    LAYER_NOT_PIXEL: "ピクセルレイヤーを選んでください（文字・シェイプ・調整レイヤーなどには描けません）。",
    LAYER_IS_BACKGROUND: "背景レイヤーには描けません。通常のピクセルレイヤーを新規作成して選んでください。",
    NO_LAYER_SELECTED: "レイヤーが選ばれていません。描画先のレイヤーを1枚だけ選んでください。",
    MULTIPLE_LAYERS: "複数のレイヤーが選ばれています。描画先を1枚だけ選んでください。",
    NO_DOCUMENT: "Photoshopでドキュメントを開いてください。",
    NO_TARGET: "描画先が固定されていません。描画モードを開始し直してください。",
    DOC_MISMATCH: "ドキュメントが切り替わりました。再校正してからやり直してください。",
    DOC_SIZE_MISMATCH: "ドキュメントの大きさが変わりました。再校正してください。",
    CAL_STALE: "校正が古くなっています。再校正してください。",
    BRUSH_STAMP: "取り込みブラシで描けませんでした。ブラシ一覧から選び直してください。", BRUSH_ASSET: "取り込みブラシのデータを読み込めません。一覧から選び直すか、取り込み直してください。",
    BUSY: "処理が追いつかず取りこぼしました。少し間を置いて描いてください。",
    TOO_SHORT: "線が短すぎて確定できませんでした（点だけの入力は未対応です）。",
    COMPOSITE_MISMATCH: "書き込み結果が期待と一致しなかったため、この一筆は取り消しました（描画内容は元のままです）。",
    PARTIAL_WRITE: "安全のため描画を停止しました。Photoshopで取り消し(Ctrl+Z)して状態を確認してください。",
    READ_BEFORE_FAILED: "既存の線を読み取れなかったため、この一筆は書き込みませんでした（描画内容は元のままです）。"
  };
  const REQUIRED_HELPER = root.PLTVersion || (typeof require === "function" ? require("./version.js") : "");   // Helperと同じ版（ルートの VERSION から生成）
  const ADVICE_DEFAULT = "うまくいかない場合は「診断レポートを保存」して連絡してください。";
  const advice = (code) => ADVICE[code] || ADVICE_DEFAULT;
  // st: {connected, linkState, hasToken, uiControl, docOpen, docName, helper(Helperの状態通知), targetName, modeKind, targetPref, viewOk}
  // 状態はHelperが通知した実状態(helper.state: idle/starting/drawing/stopping/error)に従う。UXP側で勝手に「開始中」等へ変えない。
  function derive(st) {
    const L = { conn: "", doc: "", cal: "", mode: "", target: "" }, h = st.helper || null, B = { calib: false, accept: false, cancel: false, start: false, stop: false, recover: !!st.connected }, R = (text, detail, level) => ({ text, detail, level, buttons: B, lines: L });
    const phase = h ? h.phase : "idle", hs = h ? h.state : "disconnected", calValid = !!(h ? h.calValid : st.calValid), ck = h ? h.calKind : "none";
    L.conn = st.connected ? "Helper: 接続中" + (st.helperVersion ? " (v" + st.helperVersion + ")" : "") : st.linkState === "authFailed" ? "Helper: 接続コード不一致" : st.hasToken ? "Helper: 未接続（自動で再接続します）" : "Helper: 未ペアリング";
    L.doc = st.docOpen ? "ドキュメント: " + (st.docName || "(無題)") : "ドキュメント: なし";
    L.cal = calValid ? (ck === "auto" ? "座標校正: 済み（ズーム・パンに自動追従）" : "座標校正: 済み（手動。ズーム・パン後は再校正が必要）") : ck === "pending" ? "座標校正: 保存済みの校正を復元中…" : "座標校正: 未（初回のみ必要）";
    L.mode = hs === "drawing" ? "入力: ON（PS Lineart Toolsで描画）" : hs === "starting" ? "入力: ON にしています…" : hs === "stopping" ? "入力: OFF にしています…" : phase === "calib" ? "入力: 校正中" : phase === "review" ? "入力: 校正確認中" : "入力: OFF（Photoshop標準のブラシ）";
    L.target = hs === "drawing" ? "描画先: " + (st.targetName ? "「" + st.targetName + "」に追記" : st.modeKind === "new-layer" ? "新規レイヤー（一筆ごと）" : (h && h.target) || "-") : "描画先: " + (st.targetPref === "new" ? "新規レイヤー（一筆ごと）" : "選択中のレイヤーに追記");
    if (st.linkState === "authFailed") return R("接続コードが一致しません", "タスクトレイのHelperアイコン →「接続コードをコピー」で取得した値を入力してください。", "error");
    if (!st.connected && !st.hasToken) return R("初回設定: Helperとペアリングしてください", "Helperを起動し（自動起動未設定ならPLTHelper.exe）、タスクトレイの接続コードをコピーして下の欄に貼り付けます。最初の1回だけです。", "warn");
    if (!st.connected) return R("Helperに接続していません", "自動で再接続を試みています。PLTHelper.exe が起動しているか確認してください（Windowsログイン時に自動起動する設定も可能です）。", "error");
    if (!st.uiControl || st.helperVersion !== REQUIRED_HELPER) return R("古いHelper(v" + (st.helperVersion || "?") + ")が動いています", "このパネルは Helper v" + REQUIRED_HELPER + " が必要です。ZIPの 「インストール.bat」を実行してください（古いHelperを終了して入れ替えます）。", "error");
    if (!st.docOpen) return R("Photoshopのドキュメントがありません", "ドキュメントを開くと描画できます。", "warn");
    if (hs === "stopping") return R("入力をOFFにしています…", "確定待ちのストロークを処理しています。", "active");
    if (hs === "starting") { B.stop = true; return R("入力をONにしています…", "描画先を確認しています。", "active"); }
    if (hs === "drawing" && h.toolCapture === false) { B.stop = true; B.calib = true; L.mode = "入力: ON（Photoshopツールへ通過中）"; return R("入力ON：Photoshopツールへ入力を通過中", "いま選んでいるツールはPhotoshopがそのまま処理します。ブラシツール（B）に戻すとPLTで描きます。", "ok"); }
    if (hs === "drawing" && h.inputMode === "path") { B.stop = true; B.calib = true; L.mode = "入力: ON（パスモード）"; L.target = "描画先: Photoshopのパス（ピクセルは描きません）"; return R("入力ON：PLTパス編集を取得中", "ペンはアンカー操作です。ブラシ以外のツールを選ぶとPhotoshopへ通過します。", "active"); }
    if (hs === "drawing") { B.stop = true; B.calib = true; return R("入力ON：PLT描画を取得中", "キャンバス上のペンで描きます。消しゴムなど他のツールを選ぶとPhotoshopがそのまま処理します。移動はSpace、拡大はCtrl＋Space。", "active"); }
    if (phase === "calib") { B.cancel = true; return R(h.calStep === 0 ? "校正中: キャンバスの左上端をペンで1回タップ" : "校正中: キャンバスの右下端をペンで1回タップ", "ドキュメント全体が見える表示・回転0度で行ってください（校正は初回のみ）。やり直しはEscapeキー、やめるときは「校正を中止」。パネルはそのまま操作できます。", "active"); }
    if (phase === "review") { B.accept = true; B.cancel = true; return R("校正を確認してください", "紫の円がキャンバスの四隅・辺の中点・中央に合っていれば「校正を確定」。ずれていれば「校正を中止」してやり直します。", "warn"); }
    B.calib = true;
    if (hs === "error" && h.errCode) return R("入力をONにできませんでした", advice(h.errCode) !== ADVICE_DEFAULT ? advice(h.errCode) : (h.errMsg || ADVICE_DEFAULT), "warn");
    if (!calValid) {
      if (ck === "pending") return R("座標情報を取得しています…", "Photoshopのビュー情報を待っています。", "warn");
      return R("座標を自動取得できません", (h && h.calWhy ? h.calWhy + "。" : "") + "解消しない場合は「診断レポートを保存」して共有してください。", "warn");
    }
    B.start = true; return R("入力OFF（準備完了）", ck === "auto" ? "「入力ON」を押すと描画できます。" : "「入力ON」でPS Lineart Toolsが描画します。（この校正は手動のため、ズーム・パンをすると再校正が必要になります）", "ok");
  }
  const api = { ADVICE, ADVICE_DEFAULT, REQUIRED_HELPER, advice, derive };
  if (typeof module !== "undefined" && module.exports) module.exports = api; root.UIModel = api;
})(typeof window !== "undefined" ? window : globalThis);
