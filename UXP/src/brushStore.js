// 取り込んだブラシの保存。プラグインのデータフォルダ/brushes/<id>/ に 設定(brush.json)と筆先(tip.a8, tip.png)を分けて置く。
//  brush.json を最後に書くので、途中で失敗したフォルダは一覧に出ない。
(function (root) {
  const FORMAT = "plt-brush", VERSION = 1;
  function create(o) {
    const fs = o.fs, binary = o.binary, png = o.png || root.PngEncoder;
    async function child(folder, name) { try { return await folder.getEntry(name); } catch (e) { return null; } }
    async function base() { const data = await fs.getDataFolder(); return (await child(data, "brushes")) || data.createFolder("brushes"); }
    async function write(folder, name, content, isBinary) { const f = await folder.createFile(name, { overwrite: true }); await f.write(content, isBinary ? { format: binary } : undefined); }
    const buf = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
    async function save(record, alpha, grain, extra) {
      const root_ = await base(); if (await child(root_, record.id)) throw new Error("同じIDのブラシがあります");
      const dir = await root_.createFolder(record.id), rec = Object.assign({ format: FORMAT, version: VERSION }, record);
      await write(dir, "tip.a8", buf(alpha), true);
      if (grain) await write(dir, "grain.a8", buf(grain), true);
      if (extra && extra.second) await write(dir, "tip2.a8", buf(extra.second.alpha), true);
      if (extra && extra.bank && extra.bank.length) { const all = new Uint8Array(extra.bank.reduce((n, t) => n + t.alpha.length, 0)); let at = 0; for (const t of extra.bank) { all.set(t.alpha, at); at += t.alpha.length; } await write(dir, "bank.a8", buf(all), true); }
      await write(dir, "tip.png", buf(png.encodePNG(root.BrushTip.toRGBA(alpha), record.tip.width, record.tip.height)), true);
      await write(dir, "brush.json", JSON.stringify(rec, null, 2));
      return rec;
    }
    async function list() {
      const out = [], broken = [];
      for (const dir of await (await base()).getEntries()) {
        if (!dir.isFolder) continue;
        try {
          const rec = JSON.parse(await (await dir.getEntry("brush.json")).read());
          if (rec.format !== FORMAT || rec.id !== dir.name || !(rec.tip && rec.tip.width > 0 && rec.tip.height > 0)) throw new Error("形式が不正");
          out.push(rec);
        } catch (e) { broken.push(dir.name); }
      }
      out.sort((a, b) => (a.capturedAt < b.capturedAt ? 1 : -1));
      return { brushes: out, broken };
    }
    const dirOf = async (id) => (await base()).getEntry(id);
    async function load(id) {
      const dir = await dirOf(id), rec = JSON.parse(await (await dir.getEntry("brush.json")).read());
      const alpha = new Uint8Array(await (await dir.getEntry("tip.a8")).read({ format: binary }));
      if (alpha.length !== rec.tip.width * rec.tip.height) throw new Error("筆先データの大きさが一致しません");
      let grain = null, grainError = "";   // 粒データが壊れていても筆先は使える
      const tx = rec.sourceTexture;
      if (tx && tx.file) try {
        const a = new Uint8Array(await (await dir.getEntry("grain.a8")).read({ format: binary }));
        if (a.length !== tx.width * tx.height) throw new Error("大きさが一致しません");
        grain = { alpha: a, width: tx.width, height: tx.height, wrap: tx.wrap };
      } catch (e) { grainError = String(e && e.message || e); }
      // 2次の筆先が壊れている場合は読み込み失敗にする（デュアルブラシの結果が変わるため）。サンプル群は無くても描ける
      let second = null; const t2 = rec.secondaryTip;
      if (t2) { const a = new Uint8Array(await (await dir.getEntry("tip2.a8")).read({ format: binary })); if (a.length !== t2.width * t2.height) throw new Error("2次の筆先データの大きさが一致しません"); second = { alpha: a, width: t2.width, height: t2.height, offsetX: t2.offsetX || 0, offsetY: t2.offsetY || 0 }; }
      let bank = null; const sb = rec.sampleBank;
      if (sb) try { const a = new Uint8Array(await (await dir.getEntry("bank.a8")).read({ format: binary })); let at = 0; bank = sb.items.map((t) => { const out = { alpha: a.subarray(at, at + t.width * t.height), width: t.width, height: t.height, offsetX: t.offsetX || 0, offsetY: t.offsetY || 0 }; at += t.width * t.height; return out; }); if (at !== a.length) bank = null; } catch (e) { bank = null; }
      return { record: rec, alpha, grain, grainError, second, bank };
    }
    async function remove(id) { const dir = await dirOf(id); for (const f of await dir.getEntries()) await f.delete(); await dir.delete(); }
    return { save, list, load, remove };
  }
  const api = { create, FORMAT, VERSION };
  if (typeof module !== "undefined" && module.exports) module.exports = api; root.BrushStore = api;
})(typeof window !== "undefined" ? window : globalThis);
