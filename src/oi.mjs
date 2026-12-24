/* ============================================================
   OI 紀錄：每小時一次，OKX、Bitget 都有上架的加密合約（沉睡甦醒的範圍）的未平倉量（USD）
   寫到 data/oi/YYYY-MM-DD.jsonl（UTC 日），一行一個小時，key 是代號：
     {"t":整點,"okx":{"BTC":OI_USD,...},"bitget":{"BTC":[OI_USD,資金費率],...}}
   qty 另存各家全部 USDT 合約原始持倉量，依交易所與合約 ID 精確比對。
   只做紀錄，之後回測「沉睡甦醒」時用來判斷新倉進場還是軋空。失敗不影響其他功能。
   ============================================================ */
import fs from 'node:fs';
import path from 'node:path';
import { getJSON } from './venues.mjs';

/* 4 位有效數字，檔案小一點 */
const sig4 = v => +(+v).toPrecision(4);

/** pairs：[{ base, okx, bitget }]（dormant-scan 的 universe） */
export async function snapshotOI(pairs = [], request = getJSON) {
  const ob = new Map(pairs.map(p => [p.okx, p.base])), bb = new Map(pairs.map(p => [p.bitget, p.base]));
  const read = async url => {
    try {
      const res = await request(url);
      return Array.isArray(res?.data) ? res.data.filter(Boolean) : [];
    } catch { return []; }  // 單一交易所失敗，仍保存另一家的結果
  };
  const [o, b] = await Promise.all([
    read('https://www.okx.com/api/v5/public/open-interest?instType=SWAP'),
    read('https://api.bitget.com/api/v2/mix/market/tickers?productType=USDT-FUTURES')
  ]);
  const okx = {}, bitget = {}, qty = { okx: {}, bitget: {} };
  // 不經過 USD 換算，否則價格上漲也會被誤認為增倉。不同來源的單位不可互加。
  for (const r of o) {
    if (r.instId?.endsWith('-USDT-SWAP') && Number.isFinite(+r.oi) && +r.oi > 0)
      qty.okx[r.instId] = +r.oi;
  }
  for (const r of b) {
    if (r.symbol?.endsWith('USDT') && Number.isFinite(+r.holdingAmount) && +r.holdingAmount > 0)
      qty.bitget[r.symbol] = +r.holdingAmount;
  }
  for (const r of o) if (ob.has(r.instId) && +r.oiUsd > 0) okx[ob.get(r.instId)] = sig4(r.oiUsd);
  for (const r of b) {
    if (!bb.has(r.symbol)) continue;
    const usd = +r.holdingAmount * +(r.markPrice || r.lastPr);
    if (usd > 0) bitget[bb.get(r.symbol)] = [sig4(usd), r.fundingRate == null || r.fundingRate === '' || !Number.isFinite(+r.fundingRate) ? null : +(+r.fundingRate).toPrecision(3)];
  }
  return { okx, bitget, qty, captured: Date.now() };
}

/** 同一小時已經寫過就不重寫 */
export function appendOI(dir, T, snap) {
  if (![snap.okx, snap.bitget, snap.qty?.okx, snap.qty?.bitget].some(o => o && Object.keys(o).length)) return false;
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${new Date(T).toISOString().slice(0, 10)}.jsonl`);
  if (fs.existsSync(f) && fs.readFileSync(f, 'utf8').includes(`{"t":${T},`)) return false;
  fs.appendFileSync(f, JSON.stringify({ t: T, ...snap }) + '\n');
  return true;
}

const H = 3600e3;

// 固定使用 T−1h 和 T−5h，缺一端即未知。不使用訊號當小時或其他交易所同名商品。
export function priorOI(dir, T) {
  const cache = new Map();
  function at(t) {
    const file = path.join(dir, new Date(t).toISOString().slice(0, 10) + '.jsonl');
    if (!cache.has(file)) {
      const rows = new Map();
      if (fs.existsSync(file)) for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (!line) continue;
        try {
          const r = JSON.parse(line);
          if (r.qty && r.captured >= r.t && r.captured < r.t + H) rows.set(r.t, r);
        } catch { /* 壞行不採用 */ }
      }
      cache.set(file, rows);
    }
    return cache.get(file).get(t);
  }
  const a = at(T - 5 * H), b = at(T - H);
  return ([venue, id]) => {
    const prev = a?.qty[venue]?.[id], last = b?.qty[venue]?.[id];
    if (!Number.isFinite(prev) || !Number.isFinite(last) || !(prev > 0 && last > 0) ||
        Math.abs(b.captured - a.captured - 4 * H) > H / 4) return null;
    return { from: a.captured, to: b.captured, change: last / prev - 1 };
  };
}
