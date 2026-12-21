import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../src/gainer.mjs';
import * as GS from '../src/gainer-scan.mjs';

const H = 3600e3;
const T = Date.UTC(2026, 10, 12, 4);   /* 4 的倍數：4H K 剛收盤 */
const row = (base, chg, qv = 2e6, last = 1, id = null, cat = 'crypto') => ({ base, id: id || `${base}USDT`, chg, qv, last, cat });

test('名稱：1000 倍合約與現貨對在一起', () => {
  assert.equal(G.normBase('1000PEPE'), 'PEPE');
  assert.equal(G.normBase('pepe'), 'PEPE');
  assert.equal(G.normBase('1INCH'), '1INCH');
  assert.equal(G.normBase('10000SATS'), 'SATS');
});

test('名單：任一家前 20、≥30%、成交額夠才列入；其他家有掛牌的一併顯示', () => {
  const boards = {
    okx: [row('AAA', 85, 5e6, 2, 'AAA-USDT-SWAP'), row('BBB', 25, 5e6), row('CCC', 40, 1e5), row('BTC', 1, 9e9)],
    bitget: [row('AAA', 80, 3e6), row('DDD', 33, 9e5)],
    binance: [row('EEE', 120, 8e6)]
  };
  const items = G.mergeBoards(boards);
  assert.deepEqual(items.map(i => i.key), ['EEE', 'AAA', 'DDD']);        /* BBB 漲幅不夠、CCC 量不夠 */
  const a = items.find(i => i.key === 'AAA');
  assert.equal(a.chgMax, 85);
  assert.equal(a.sv, 'okx');                                              /* 成交額較大的合約 */
  assert.equal(a.kex, 'okx'); assert.equal(a.kid, 'AAA-USDT-SWAP');
  assert.equal(a.base, 'AAA');
  assert.deepEqual(Object.keys(a.ex).sort(), ['bitget', 'okx']);
  assert.ok(a.ex.okx.hot && a.ex.bitget.hot);
  const e = items.find(i => i.key === 'EEE');
  assert.equal(e.sv, null); assert.equal(e.kex, null);                    /* 只有現貨 */
});

test('名單：每家只算榜上前 N 檔；排除清單不列', () => {
  const rows = Array.from({ length: 30 }, (_, i) => row(`C${i}`, 100 - i));
  const items = G.mergeBoards({ okx: rows }, { ...G.GAINER, topN: 5 });
  assert.equal(items.length, 5);
  const ex = G.mergeBoards({ okx: [row('USDX', 90), row('REAL', 50)] }, G.GAINER, b => b === 'USDX');
  assert.deepEqual(ex.map(i => i.key), ['REAL']);
});

test('名單：Bybit 單獨有合約時沒有 K 線來源；Bybit 與 OKX 同時有時 K 線用 OKX', () => {
  const only = G.mergeBoards({ bybit: [row('ZZZ', 60, 4e6)] })[0];
  assert.equal(only.sv, 'bybit'); assert.equal(only.kex, null);
  const both = G.mergeBoards({ bybit: [row('ZZZ', 60, 9e6)], okx: [row('ZZZ', 58, 1e6, 1, 'ZZZ-USDT-SWAP')] })[0];
  assert.equal(both.sv, 'okx'); assert.equal(both.qv, 1e6); assert.equal(both.kex, 'okx');
});

/* 1H 的 K：多根上漲、最高點在中間，最後一根跌破前一根低點 */
const mk1h = (arr, end = T) => arr.map(([o, h, l, c], i) => ({ t: end - (arr.length - i) * H, o, h, l, c }));
const RUN = [[1, 1.1, 0.98, 1.08], [1.08, 1.2, 1.05, 1.18], [1.18, 1.4, 1.15, 1.35], [1.35, 1.6, 1.3, 1.5], [1.5, 1.55, 1.42, 1.45], [1.45, 1.5, 1.4, 1.46], [1.46, 1.5, 1.41, 1.47], [1.47, 1.52, 1.43, 1.48]];

test('舊規則（只並行記錄）：收盤跌破前一根低點、且最高點沒有再創高', () => {
  assert.equal(G.weakPrev(mk1h(RUN), '1h', T), null);                    /* 最後一根沒跌破 */
  const weak = [...RUN, [1.48, 1.49, 1.3, 1.32]];
  const w = G.weakPrev(mk1h(weak), '1h', T);
  assert.equal(w.tf, '1h'); assert.equal(w.brk, 1.43); assert.equal(w.peak, 1.6);
  assert.equal(w.c, 1.32); assert.equal(w.drop, 17.5);
  /* 破低但同時創新高（外包 K）不算 */
  const outside = [...RUN, [1.48, 1.7, 1.3, 1.32]];
  assert.equal(G.weakPrev(mk1h(outside), '1h', T), null);
});

test('轉弱（新規則）：收盤跌破高點之後整段回檔的最低點、且最高點沒有再創高', () => {
  assert.equal(G.weakOf(mk1h(RUN), '1h', T), null);
  /* 高點 1.6 之後的回檔低點是 1.40：收 1.32 跌破 */
  const w = G.weakOf(mk1h([...RUN, [1.48, 1.49, 1.3, 1.32]]), '1h', T);
  assert.equal(w.brk, 1.4); assert.equal(w.peak, 1.6); assert.equal(w.c, 1.32); assert.equal(w.drop, 17.5);
  /* 跌破前一根低點 1.43、但沒跌破回檔低點 1.40：舊規則成立、新規則不成立 */
  const inRange = [...RUN, [1.48, 1.49, 1.405, 1.41]];
  assert.ok(G.weakPrev(mk1h(inRange), '1h', T));
  assert.equal(G.weakOf(mk1h(inRange), '1h', T), null);
  /* 外包 K（創新高）不算 */
  assert.equal(G.weakOf(mk1h([...RUN, [1.48, 1.7, 1.3, 1.32]]), '1h', T), null);
  /* 高點就是前一根：還沒有回檔區間，不算（舊規則會算） */
  const atPeak = [...RUN.slice(0, 4), [1.5, 1.52, 1.2, 1.25]];
  const pad = [[0.9, 0.95, 0.85, 0.9], [0.9, 0.95, 0.85, 0.9], [0.9, 0.95, 0.85, 0.9], ...atPeak];
  assert.ok(G.weakPrev(mk1h(pad), '1h', T));
  assert.equal(G.weakOf(mk1h(pad), '1h', T), null);
});

test('轉弱（新規則）：2026-11-13 AKE 實際 K 線，14:00 的 4H 與 20:00 的 1H 舊規則都成立、新規則都不成立', async () => {
  const fs = await import('node:fs');
  const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/ake-2026-11-13.json', import.meta.url)));
  const b = a => a.map(([t, o, h, l, c]) => ({ t, o, h, l, c }));
  const T20 = Date.UTC(2026, 10, 13, 12), T14 = T20 - 6 * H;
  assert.equal(G.weakPrev(b(fx.h4), '4h', T14).c, 0.002633);
  assert.equal(G.weakOf(b(fx.h4), '4h', T14), null);
  assert.equal(G.weakPrev(b(fx.h1), '1h', T20).c, 0.006143);
  assert.equal(G.weakOf(b(fx.h1), '1h', T20), null);
  for (const t of [T20 + H, T20 + 2 * H]) assert.equal(G.weakOf(b(fx.h1), '1h', t), null);   /* 之後兩小時仍在區間內 */
});

test('轉弱：未收盤的 K 不算、資料太少不判斷', () => {
  const bars = mk1h([...RUN, [1.48, 1.49, 1.3, 1.32]], T + H);           /* 最後一根還沒收盤 */
  assert.equal(G.weakOf(bars, '1h', T), null);
  assert.equal(G.weakOf(mk1h(RUN.slice(0, 5)), '1h', T), null);
  assert.equal(G.weakOf(null, '1h', T), null);
});

test('轉弱：4H 用 4 小時的收盤時間', () => {
  const bars = RUN.slice(0, 6).concat([[1.45, 1.46, 1.3, 1.31]]).map(([o, h, l, c], i, a) => ({ t: T - (a.length - i) * 4 * H, o, h, l, c }));
  assert.equal(G.weakOf(bars, '4h', T).tf, '4h');
  assert.equal(G.weakOf(bars, '4h', T - 1), null);                       /* 最後一根還差 1 毫秒才收盤 */
});

test('補資料：24h 高點與停損距離', () => {
  const it = { key: 'A', px: 1.32, ex: { okx: { chg: 80 } } };
  G.enrich(it, mk1h([...RUN, [1.48, 1.49, 1.3, 1.32]]), [], T);
  assert.equal(it.hi24, 1.6); assert.equal(it.hi12, 1.6); assert.equal(it.stopPct, 21.2);
  /* 停損只看最近 12 根已收盤 1H：更早的高點不算 */
  const old = [[1, 3, 0.9, 1]].concat(Array.from({ length: 12 }, () => [1, 1.2, 0.9, 1]));
  const it2 = G.enrich({ key: 'C', px: 1, ex: {} }, mk1h(old), [], T);
  assert.equal(it2.hi24, 3); assert.equal(it2.hi12, 1.2); assert.equal(it2.stopPct, 20);
  assert.ok(it.weak['1h']);
  const none = G.enrich({ key: 'B', px: 1, ex: {} }, [], [], T);
  assert.equal(none.hi24, null); assert.equal(none.stopPct, null); assert.deepEqual(none.weak, {});
});

test('標籤：勿空、單家、無合約、無 K 線', () => {
  const ctx = G.contextOf({
    hstate: { recent: [{ t: T - 5 * H, base: '1000PEPE' }, { t: T - 30 * H, base: 'OLD' }] },
    pstate: { early: [{ t: T - 2 * H, base: 'ERLY' }], pre: [] },
    dstate: { events: [{ t: T - 3 * 24 * H, base: 'WAKE' }, { t: T - 9 * 24 * H, base: 'WOLD' }] },
    lstate: { active: [{ base: 'LAY' }] }
  }, T);
  for (const k of ['PEPE', 'ERLY']) assert.ok(ctx.spike.has(k));
  assert.ok(!ctx.spike.has('OLD')); assert.ok(ctx.wake.has('WAKE')); assert.ok(!ctx.wake.has('WOLD')); assert.ok(ctx.layout.has('LAY'));
  const base = { ex: { okx: { chg: 90 }, bitget: { chg: 88 } }, chgMax: 90, sv: 'okx', kex: 'okx', stopPct: 5 };
  assert.deepEqual(G.tagsOf({ ...base, key: 'PEPE' }, ctx), ['spike']);
  assert.ok(!G.isAvoid(['spike']));                                         /* 11-20 起 24h 爆量只標記、不算勿空 */
  assert.deepEqual(G.tagsOf({ ...base, key: 'WAKE' }, ctx), ['wake']);
  assert.deepEqual(G.tagsOf({ ...base, key: 'LAY' }, ctx), ['layout']);
  assert.deepEqual(G.tagsOf({ ...base, key: 'X', ex: { okx: { chg: 90 }, bitget: { chg: 10 } } }, ctx), ['solo']);
  assert.deepEqual(G.tagsOf({ ...base, key: 'X', stopPct: 40 }, ctx), []);          /* 停損寬度改由下單卡算倉位，不再標過寬 */
  assert.deepEqual(G.tagsOf({ ...base, key: 'X', sv: null, kex: null }, ctx), ['noperp']);
  assert.deepEqual(G.tagsOf({ ...base, key: 'X', sv: 'bybit', kex: null }, ctx), ['nok']);
  assert.ok(G.isAvoid(['solo', 'wake'])); assert.ok(!G.isAvoid(['solo', 'wide']));
});

function weakItem(key, tfs, bar = T - H) {
  const weak = {};
  tfs.forEach(tf => { weak[tf] = { tf, t: bar, c: 1.3, brk: 1.4, peak: 1.6, drop: 18.8 }; });
  return { key, cat: 'crypto', base: key, ex: { okx: { chg: 80, qv: 2e7, last: 1.3, id: `${key}-USDT-SWAP`, rank: 1 } }, chgMax: 80, sv: 'okx', sid: `${key}-USDT-SWAP`, kex: 'okx', kid: `${key}-USDT-SWAP`, px: 1.3, qv: 2e7, hi24: 1.7, hi12: 1.6, stopPct: 23.1, weak, tags: [] };
}

test('通知：同一檔 1H、4H 同時轉弱合成一筆；同一根 K 不重複；冷卻期內不重複；只有 1H 的只記網頁', () => {
  const st = G.emptyGainer();
  const e1 = G.applyScan(st, [weakItem('AAA', ['1h', '4h'])], T);
  assert.equal(e1.length, 1); assert.deepEqual(e1[0].tfs, ['4h', '1h']);
  assert.equal(st.items.length, 1); assert.equal(st.lastHour, T);
  /* 下一小時：同一根 4H（沒換）、1H 換了新的一根但還在 12 小時冷卻內 → 不記 */
  const e2 = G.applyScan(st, [weakItem('AAA', ['1h', '4h'], T)], T + H);
  assert.equal(e2.length, 0);
  assert.equal(st.events.length, 1);
  /* 13 小時後 1H 又轉弱（新的一根），4H 仍在 24 小時冷卻 → 只有 1H：記在網頁、不推 */
  const e3 = G.applyScan(st, [weakItem('AAA', ['1h', '4h'], T + 12 * H)], T + 13 * H);
  assert.equal(e3.length, 0);
  assert.deepEqual(st.events[0].tfs, ['1h']); assert.equal(st.events[0].why, '1h'); assert.equal(st.events[0].muted, 1);
  /* 25 小時後兩個都過冷卻 */
  const e4 = G.applyScan(st, [weakItem('AAA', ['1h', '4h'], T + 24 * H)], T + 25 * H);
  assert.deepEqual(e4[0].tfs, ['4h', '1h']);
});

test('掛單方案：中間價、12 小時期限、停損＝近 12 根 1H 高點；停損不在掛單價之上不推', () => {
  const st = G.emptyGainer();
  const [e] = G.applyScan(st, [weakItem('AAA', ['4h'])], T);
  assert.equal(e.lim, 1.35); assert.equal(e.sl, 1.6); assert.equal(e.slPct, 18.5); assert.equal(e.exp, T + 12 * H); assert.equal(e.hold, 72);
  /* 停損低於掛單價 → noplan；現價已碰停損 → noplan */
  const low = weakItem('LOW', ['4h']); low.hi12 = 1.34;
  const hit = weakItem('HIT', ['4h']); hit.px = 1.65;
  assert.equal(G.applyScan(st, [low, hit], T).length, 0);
  assert.deepEqual(st.events.filter(x => x.base !== 'AAA').map(x => x.why), ['noplan', 'noplan']);
  /* BREV 11-18 20:00（4H 收 0.08823、跌破 0.09624、近 12 根 1H 高點 0.1356） */
  const p = G.planOf({ hi12: 0.1356, px: 0.0882 }, { c: 0.08823, brk: 0.09624 }, T);
  assert.equal(+p.lim.toFixed(5), 0.09224); assert.equal(p.slPct, 47);
});

test('通知：勿空、成交額不足的 4H 轉弱不推播、只記在轉弱紀錄（muted＋原因）；24h 爆量照推；按漲幅排序', () => {
  const st = G.emptyGainer();
  const a = weakItem('AAA', ['4h']); a.tags = ['wake']; a.chgMax = 50;
  const b = weakItem('BBB', ['4h']); b.chgMax = 150;
  const d = weakItem('DDD', ['4h']); d.tags = ['spike', 'solo']; d.chgMax = 90;
  const t = weakItem('THN', ['4h']); t.qv = t.ex.okx.qv = 14.9e6; t.chgMax = 70;
  const c = weakItem('CCC', []);
  const ev = G.applyScan(st, [a, b, c, d, t], T);
  assert.deepEqual(ev.map(e => e.base), ['BBB', 'DDD']);                 /* 24h 爆量、單家不是勿空，照推 */
  assert.deepEqual(st.events.map(e => [e.base, e.why || null]), [['BBB', null], ['DDD', null], ['THN', 'thin'], ['AAA', 'avoid']]);
  assert.ok(st.events.every(e => e.rule === 'range'));
  assert.ok(st.items.find(i => i.key === 'AAA'));                         /* 名單照列 */
  /* 同一根 K 下一小時不會因為勿空沒推而再推 */
  a.tags = [];
  assert.equal(G.applyScan(st, [a], T + H).length, 0);
  const md = G.gainerMarkdown(st, { nowMs: T });
  assert.match(md, /未推播（勿空）/); assert.match(md, /未推播（成交額不足 15M）/);
});

test('並行紀錄：新舊規則各一筆、含勿空、同一根 K 不重複、冷卻與推播一致', () => {
  const st = G.emptyGainer();
  const a = weakItem('AAA', ['1h', '4h']); a.weakOld = { '1h': { tf: '1h', t: T - H, c: 1.3, brk: 1.43, peak: 1.6 } }; a.tags = ['spike'];
  const b = weakItem('BBB', []); b.weakOld = { '4h': { tf: '4h', t: T - 4 * H, c: 2, brk: 2.1, peak: 2.5 } };
  const n = weakItem('NOK', ['1h']); n.kex = null; n.kid = null;
  const r1 = G.shadowOf(st, [a, b, n], T);
  assert.deepEqual(r1.map(x => [x.k, x.b, x.tfs.join('+'), x.avoid]), [['gnew', 'AAA', '4h+1h', 0], ['gold', 'AAA', '1h', 0], ['gplan', 'AAA', '4h', 0], ['gold', 'BBB', '4h', 0]]);
  assert.deepEqual(r1[0].src, ['okx', 'AAA-USDT-SWAP']);
  const gp = r1.find(x => x.k === 'gplan');
  assert.equal(gp.lim, 1.35); assert.equal(gp.sl, 1.6); assert.equal(gp.push, 1);
  /* 勿空或成交額不足的照記、push＝0 */
  const st2 = G.emptyGainer(), w = weakItem('WWW', ['4h']); w.tags = ['wake'];
  assert.equal(G.shadowOf(st2, [w], T).find(x => x.k === 'gplan').push, 0);
  assert.equal(G.shadowOf(st, [a, b], T + H).length, 0);                 /* 同一根 K／冷卻內 */
  G.shadowOf(st, [], T + 8 * 24 * H);
  assert.deepEqual(st.shadow, {});
});

test('上榜時間：連續在榜保留、離開超過 6 小時再上榜重算、48 小時沒出現清掉', () => {
  const st = G.emptyGainer();
  G.applyScan(st, [weakItem('AAA', [])], T);
  G.applyScan(st, [weakItem('AAA', [])], T + 3 * H);
  assert.equal(st.items[0].since, T);
  G.applyScan(st, [weakItem('AAA', [])], T + 12 * H);                 /* 中間 9 小時沒上榜 */
  assert.equal(st.items[0].since, T + 12 * H);
  G.applyScan(st, [], T + 70 * H);
  assert.deepEqual(st.seen, {});
});

test('通知：紀錄與冷卻記錄只留 7 天', () => {
  const st = G.emptyGainer();
  G.applyScan(st, [weakItem('AAA', ['1h'])], T);
  G.applyScan(st, [], T + 8 * 24 * H);
  assert.equal(st.events.length, 0); assert.deepEqual(st.notified, {});
});

test('文字：通知訊息含標籤、勿空標示、停損；沒有事件回空字串', () => {
  assert.equal(G.gainerAlertText([], T), '');
  const st = G.emptyGainer();
  const it = weakItem('AAA', ['4h', '1h']); it.tags = ['solo', 'spike'];
  const ev = G.applyScan(st, [it], T);
  const t = G.gainerAlertText(ev, T, 'https://example.com/issues/1', undefined, null, { risk: { capital: 300, riskPct: 1 } });
  assert.match(t, /【做空候選・轉弱】11-12 12:00/);
  assert.match(t, /4H＋1H 轉弱/);
  assert.match(t, /24h \+80\.0%/);
  assert.match(t, /跌破高點後回檔低點 1\.400/);
  assert.match(t, /單一交易所大漲.*24 小時內爆量/);
  assert.doesNotMatch(t, /勿空/);
  assert.match(t, /限價空 1\.350（收盤與跌破價的中間），掛到 11-13 00:00，沒成交就撤單\n/);
  assert.match(t, /停損 1\.600（近 12 小時高點，距掛單價 18\.5%）｜成交後持有 72 小時收盤平倉/);
  assert.match(t, /下單卡｜停損 1\.600（18\.5%）｜虧 3\.0U → 名目 16\.2U，不需槓桿$/m);   /* 掛單方案不寫 2R */
  assert.match(t, /example\.com\/issues\/1/);
});

test('文字：超過 12 檔只列前 12', () => {
  const st = G.emptyGainer();
  const ev = G.applyScan(st, Array.from({ length: 15 }, (_, i) => weakItem(`K${i}`, ['4h'])), T);
  const t = G.gainerAlertText(ev, T);
  assert.equal((t.match(/ 轉弱｜/g) || []).length, 12);
  assert.match(t, /另有 3 檔/);
});

test('Issue 內嵌狀態：來回一致、壞掉回 null、空的回新狀態、本文不超過上限', () => {
  const st = G.emptyGainer();
  G.applyScan(st, Array.from({ length: 60 }, (_, i) => weakItem(`K${i}`, ['1h', '4h'])), T);
  const body = G.gainerBody(st, { nowMs: T, note: 'x' }, t => t);
  assert.ok(body.length <= 60000);
  const back = G.extractGainer(body);
  assert.equal(back.items.length, 60); assert.equal(back.lastHour, T); assert.equal(back.events.length, 60);
  assert.equal(G.extractGainer('').items.length, 0);
  assert.equal(G.extractGainer('<!-- GAINER_STATE\nnot-base64\nGAINER_STATE -->'), null);
});

test('Bybit tickers：只收完整 snapshot', () => {
  const snap = { topic: 'tickers.AAAUSDT', type: 'snapshot', data: { symbol: 'AAAUSDT', lastPrice: '1.25', price24hPcnt: '0.4321', turnover24h: '8000000' } };
  assert.deepEqual(GS.parseBybitTicker(snap), { sym: 'AAAUSDT', last: 1.25, chg: 43.21, qv: 8e6 });
  assert.equal(GS.parseBybitTicker({ ...snap, type: 'delta' }), null);
  assert.equal(GS.parseBybitTicker({ ...snap, data: { symbol: 'AAAUSDT', lastPrice: '1.25' } }), null);
  assert.equal(GS.parseBybitTicker({ topic: 'kline.60.X', type: 'snapshot', data: {} }), null);
  assert.equal(GS.parseBybitTicker(null), null);
});

test('整合：榜單合併、K 線判斷、標籤（用假資料，不連網）', async () => {
  const boards = {
    okx: [row('AAA', 90, 6e6, 1.32, 'AAA-USDT-SWAP'), row('USDC', 50, 9e6)],
    bitget: [row('AAA', 88, 4e6, 1.32), row('BBB', 45, 2e6, 2, 'BBBUSDT')],
    bybit: [row('CCC', 70, 5e6)],
    binance: [row('DDD', 200, 1e7)]
  };
  const calls = [];
  const bars = async (ex, id, tf) => {
    calls.push(`${ex}:${id}:${tf}`);
    if (id === 'AAA-USDT-SWAP' && tf === '1h') return mk1h([...RUN, [1.48, 1.49, 1.3, 1.32]]);
    if (id === 'BBBUSDT' && tf === '1h') return null;
    return [];
  };
  const w = [];
  const r = await GS.collect(T, w, { boards, bars });
  assert.deepEqual(r.items.map(i => i.key), ['DDD', 'AAA', 'CCC', 'BBB']);          /* USDC 是穩定幣 */
  const aaa = r.items.find(i => i.key === 'AAA');
  assert.ok(aaa.weak['1h']); assert.equal(aaa.hi24, 1.6);
  assert.equal(r.items.find(i => i.key === 'CCC').kex, null);
  assert.ok(!calls.some(c => c.includes('CCC') || c.includes('DDD')));              /* 沒有 OKX／Bitget 合約的不抓 K 線 */
  assert.deepEqual(r.counts, { okx: 2, bitget: 2, bybit: 1, binance: 1, qual: 4 });
  assert.deepEqual(w, []);
});

test('整合：OKX、Bitget 都失敗就丟錯；只有一家失敗只加警告', async () => {
  const w = [];
  await assert.rejects(() => GS.collect(T, w, { boards: { okx: [], bitget: null, bybit: [row('A', 50)], binance: [row('B', 50)] } }), /合約行情都取得失敗/);
  const w2 = [];
  const r = await GS.collect(T, w2, { boards: { okx: [row('A', 50, 2e6, 1, 'A-USDT-SWAP')], bitget: [], bybit: [], binance: [] }, bars: async () => [] });
  assert.equal(r.items.length, 1);
  assert.equal(w2.length, 3);
  assert.match(w2[0], /漲幅榜取得失敗/);
});

test('整合：K 線大多失敗要警告', async () => {
  const w = [];
  const boards = { okx: ['A', 'B', 'C', 'D'].map(b => row(b, 60, 2e6, 1, `${b}-USDT-SWAP`)) };
  await GS.collect(T, w, { boards: { ...boards, bitget: [row('Z', 1)] }, bars: async () => null });
  assert.ok(w.some(x => /K 線取得失敗 4\/4/.test(x)));
});

test('文字：每檔一個段落，12 檔也能依空行切成不超過上限的幾則（連結標記不被切斷）', async () => {
  const st = G.emptyGainer();
  const items = Array.from({ length: 12 }, (_, i) => { const it = weakItem(`LONGNAME${i}`, ['4h', '1h']); it.tags = ['solo', 'spike']; return it; });
  const t = G.gainerAlertText(G.applyScan(st, items, T), T, 'https://example.com/issues/1');
  const blocks = t.split('\n\n');
  assert.equal(blocks.length, 14);                       /* 標題＋12 檔＋結尾 */
  assert.ok(blocks.every(b => b.length < 3500));
  assert.ok(blocks.slice(1, 13).every(b => (b.match(/\u0001/g) || []).length === 1 && (b.match(/\u0003/g) || []).length === 1));
  assert.match(blocks[13], /example\.com/);
});

import { gunzipSync } from 'node:zlib';
import { parseShadow, summarize, isDone, renderMd, simPlan, regimeFn, embedScore } from '../src/score.mjs';
import { settlePaper, fundingHistory, paperStats, paperCuts } from '../src/forward.mjs';

test('SNDK 型跨市場衝突、商品與未知類別不會觸發推播或前向模擬', () => {
  const [x] = G.mergeBoards({ okx: [row('SNDK', -11.6, 20e6, 89, 'SNDK-USDT-SWAP', 'stock')],
    bybit: [row('SNDK', 594, 1000e6)] });
  assert.equal(x.conflict, true);
  assert.equal(x.sv, 'okx');
  assert.equal(x.qv, 20e6);
  assert.equal(G.whyMuted(x, ['4h'], {}), 'market');
  for (const cat of ['stock', 'comm', 'unknown']) {
    const it = { ...weakItem('SNDK', ['1h']), cat };
    const [rec] = G.shadowOf(G.emptyGainer(), [it], T).map(parseShadow);
    assert.notEqual(rec.c, '加密');
    assert.equal(rec.paper, undefined);
    assert.equal(G.whyMuted(it, ['4h'], {}), 'market');
  }
});

test('1H 模擬採當下資料、同幣每套獨立冷卻 72h，仍然不發 Telegram', () => {
  const st = G.emptyGainer();
  const at = t => weakItem('A', ['1h'], t - H);
  const a = at(T);
  assert.deepEqual(G.applyScan(st, [a], T), []);
  const [first] = G.shadowOf(st, [a], T);
  assert.equal(parseShadow(first).paper.start, T + H);
  const b = at(T + 12 * H); b.weakOld = b.weak;
  const both = G.shadowOf(st, [b], T + 12 * H);
  assert.deepEqual(both.map(r => [r.k, r.paper]), [['gnew', undefined], ['gold', 1]]);
  assert.equal(G.shadowOf(st, [at(T + 72 * H)], T + 72 * H)[0].paper, 1);
  for (const it of [weakItem('B', ['4h', '1h']), { ...a, tags: ['wake'] },
    { ...a, conflict: true }, at(T - H), { ...a, incompleteSignal: true }])
    assert.ok(G.shadowOf(G.emptyGainer(), [it], T).every(r => !r.paper));
  assert.equal(G.shadowOf(G.emptyGainer(), [a], T, G.GAINER, T + H)[0].paper, undefined);
  assert.equal(parseShadow({ ...first, model: undefined }).paper, undefined);
});

function paperFixture() {
  const [row] = G.shadowOf(G.emptyGainer(), [weakItem('X', ['1h'])], T);
  const r = parseShadow({ ...row, peak: 110 });
  const bars = new Map(), rates = new Map();
  for (let i = 0; i <= 72; i++) {
    const t = T + i * H;
    bars.set(t, [t, i ? 100 : 130, i ? 101 : 131, 99, 100]);
    if (!(i % 8)) rates.set(t, -0.001);
  }
  return { r, bars, rates };
}

test('1H 前向採下一整點開盤，空方付負費率，成本壓力測試，結果不可被覆寫', () => {
  const { r, bars, rates } = paperFixture();
  r.m = { 72: [0, 0, 0] };
  settlePaper(r, bars, rates, T + 72 * H);
  assert.equal(isDone(r, T + 72 * H), false);
  settlePaper(r, bars, rates, T + 73 * H);
  assert.equal(r.paper.entry, 100);
  assert.equal(r.paper.funding, -0.09);
  assert.equal(r.paper.net, -0.11);
  assert.equal(r.paper.stress, -0.14);
  assert.equal(isDone(r, T + 73 * H), true);
  settlePaper(r, bars, new Map(), T + 74 * H);
  assert.equal(r.paper.status, 'done');
  const s = summarize([r], T + 74 * H);
  assert.equal(s.win.all.paper[1].n, 1);
  assert.match(renderMd(s), /前向模擬/);
});

test('缺價、無費率、跳過停損均不可計入有效勝率；缺資料重試至 84h', () => {
  const { r, bars, rates } = paperFixture();
  settlePaper(r, bars, null, T + 74 * H);
  assert.equal(r.paper.net, undefined);
  rates.delete(T + 8 * H);
  settlePaper(r, bars, rates, T + 75 * H);
  assert.equal(r.paper.status, 'pending');
  assert.equal(isDone(r, T + 85 * H), true);
  const bad = paperFixture();
  bad.bars.delete(T + 40 * H);
  settlePaper(bad.r, bad.bars, bad.rates, T + 73 * H);
  assert.equal(bad.r.paper.status, 'pending');
  const gap = paperFixture();
  gap.r.pk = 99;
  settlePaper(gap.r, gap.bars, gap.rates, T + 73 * H);
  const s = paperStats([gap.r, r, bad.r])[1];
  assert.equal(s.invalid, 1); assert.equal(s.pending, 2); assert.equal(s.n, 0); assert.equal(s.avg, null);
});

test('2R 部分平倉後只計半倉費率，跳空停損按開盤，回撤按平倉時間', () => {
  const { r, bars, rates } = paperFixture();
  for (let i = 1; i <= 8; i++) {
    const t = T + i * H;
    bars.set(t, [t, i === 1 ? 100 : 80, i === 1 ? 101 : 81, 79, 80]);
  }
  bars.set(T + 9 * H, [T + 9 * H, 105, 106, 98, 99]);
  settlePaper(r, bars, rates, T + 73 * H);
  assert.equal(r.paper.funding, -0.004);
  assert.equal(r.paper.net, 0.726);
  const done = (end, net) => ({ k: 'gold', paper: { v: 1, status: 'done', end, net, stress: net - 0.2 } });
  const a = paperStats([done(3, 2), done(2, -3), done(1, -1), done(2, 1)])[0];
  assert.equal(a.dd, 3); assert.equal(a.pf, 0.75); assert.equal(a.avg, -0.25);
});

test('資金費來源檢查市場、已結算費率和重複時間', async () => {
  const ok = ['okx', 'X-USDT-SWAP'], bg = ['bitget', 'XUSDT'];
  const rate = { instId: ok[1], fundingTime: String(T), realizedRate: '-0.001', fundingRate: '0.0007' };
  const fake = (...data) => async () => ({ code: '0', data });
  assert.equal((await fundingHistory(ok, fake(rate))).get(T), -0.001);
  assert.equal(await fundingHistory(ok, fake(rate, rate)), null);
  assert.equal(await fundingHistory(ok, fake({ ...rate, realizedRate: '' })), null);
  const f = await fundingHistory(bg, async () => ({ code: '00000', data: [{ ...rate, symbol: bg[1] }] }));
  assert.equal(f.get(T), 0.0007);
});

test('同根碰賣出限價與停損採保守損失；舊版紀錄不混入新版掛單', () => {
  assert.deepEqual(simPlan(100, 105, new Map([[T, [T, 99, 106, 98, 100]]]), T), [-1.04, '停損']);
  assert.deepEqual(simPlan(100, 105, new Map([[T, [T, 110, 111, 98, 100]]]), T), [-2.04, '停損']);
  const old = { k: 'gplan', c: '加密', e: 1, t: T, pr: [0, '未成交'] };
  assert.equal(summarize([old], T).win.all.plan.length, 0);
});

test('新舊兩套同時通過才記為重疊，拒絕訊號整點以後的 OI', () => {
  const item = weakItem('A', ['1h']);
  item.weakOld = item.weak;
  const picked = G.shadowOf(G.emptyGainer(), [item], T);
  assert.deepEqual(picked.map(x => parseShadow(x).paper.paired), [true, true]);
  const oi4 = { from: T - 5 * H, to: T - H, change: 0 };
  const [d] = picked;
  assert.deepEqual(parseShadow({ ...d, oi4 }).paper.oi4, oi4);
  assert.equal(parseShadow({ ...d, oi4: { ...oi4, to: T } }).paper.oi4, null);
  assert.equal(parseShadow({ ...d, paired: undefined }).paper.paired, null);
  const state = G.emptyGainer();
  G.shadowOf(state, [weakItem('A', ['1h'], T - 13 * H)], T - 12 * H);
  assert.deepEqual(G.shadowOf(state, [item], T).map(x => x.paired), [undefined, false]);
});

test('前次費率限定訊號前 8h，不把當下或持有期結算混入分組', () => {
  for (const extra of [false, true]) {
    const { r, bars, rates } = paperFixture();
    rates.set(T - 9 * H, .1);
    if (extra) { rates.set(T - H, 0); rates.set(T - 4 * H, .01); }
    settlePaper(r, bars, rates, T + 73 * H);
    assert.deepEqual(r.paper.lastRate, extra ? { at: T - H, rate: 0 } : null);
    assert.equal(r.paper.net, -.11);
    assert.equal(paperCuts([r]).find(x => x.factor === 'rate').key, extra ? 'flat' : 'na');
  }
});

test('分組按規則和台灣日期去重，獨立保留缺值，排除未結算和舊版', () => {
  const e = Date.UTC(2026, 10, 12, 16);
  const row = (t, net, extra) => ({ t, k: 'gnew', b: 'X', rg: 'bear',
    paper: { v: 1, status: 'done', net, stress: net - .25, ...extra } });
  const rows = [row(e - H, 2, { paired: true, oi4: { change: -.02 } }),
    row(e, -1, { paired: false, oi4: { change: 0 } }), row(e + H, .5),
    row(e, 100, { status: 'pending' }), row(e, 100, { v: 0 }),
    { ...row(e, 1), k: 'gold' }];
  const cuts = paperCuts(rows).filter(x => x.k === 'gnew');
  assert.deepEqual(cuts.find(x => x.factor === 'btc'), { k: 'gnew', factor: 'btc', key: 'bear',
    n: 3, days: 2, coins: 1, win: 66.6667, avg: .5, stress: .25, ex1: -.25 });
  assert.deepEqual(cuts.filter(x => x.factor === 'oi').map(x => x.key), ['down', 'flat', 'na']);
  assert.deepEqual(cuts.filter(x => x.factor === 'pair').map(x => x.key), ['both', 'na', 'only']);
  assert.equal(cuts.find(x => x.factor === 'oi').ex1, null);
  const s = summarize(rows, e + 8 * 24 * H);
  assert.deepEqual(s.win[7].cuts, []);
  assert.deepEqual(s.win[30].cuts, s.win.all.cuts);
  assert.match(renderMd(s), /去最佳一筆/);
});

test('BTC 4H 缺 K 後重新暖身 50 根，不採用未收盤區間', () => {
  const bars = new Map();
  for (let i = 0; i < 404; i++) {
    if (i === 200) continue;
    const t = T + i * H;
    bars.set(t, [t, 1, 1, 1, i + 1]);
  }
  const at = regimeFn(bars);
  assert.equal(at(T + 200 * H), 'bull');
  assert.equal(at(T + 403 * H), null);
  assert.equal(at(T + 404 * H), 'bull');
});

test('成績 Issue 過長時只減少顯示明細，保留統計與原始資料', () => {
  const state = { win: { all: { cuts: [{ n: 99 }] } }, recent: Array.from({ length: 120 }, (_, i) => ({ i })) };
  const body = embedScore('x'.repeat(63750), state);
  assert.ok(body.length <= 64000);
  const encoded = body.split('<!-- SCORE_STATE\n')[1].split('\n')[0];
  const saved = JSON.parse(gunzipSync(Buffer.from(encoded, 'base64')));
  assert.deepEqual(saved.win, state.win);
  assert.equal(state.recent.length, 120);
  assert.ok(saved.recent.length < 120);
  assert.deepEqual(saved.recent, state.recent.slice(0, saved.recent.length));
});
