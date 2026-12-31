// 只讀掃描當下已選定的 1H 模擬樣本。缺價、缺費率、無效停損分開記，不以 0 補值。
import { simRule, RULE } from './rule.mjs';

const H = 3600e3, HOLD = 72, STRESS = 0.005;
const round = x => Math.round(x * 1e4) / 1e4;
const avg = a => a.length ? round(a.reduce((s, x) => s + x, 0) / a.length) : null;
export const duePaper = (r, now) => r.paper?.status === 'pending' && now >= r.paper.start + HOLD * H;

// 結算時間為整點，空單正費率收入、負費率支出。用前一根收盤近似結算標記價。
export async function fundingHistory([venue, id], getJSON) {
  const sym = encodeURIComponent(id);
  const ok = venue === 'okx';
  if (!ok && venue !== 'bitget') return null;
  const url = ok
    ? 'https://www.okx.com/api/v5/public/funding-rate-history?instId=' + sym + '&limit=100'
    : 'https://api.bitget.com/api/v2/mix/market/history-fund-rate?productType=USDT-FUTURES&pageSize=100&symbol=' + sym;
  const j = await getJSON(url, {}, 1);
  if (j?.code !== (ok ? '0' : '00000') || !Array.isArray(j.data)) return null;
  const rates = new Map();
  for (const d of j.data) {
    const t = Number(d.fundingTime), rate = ok ? d.realizedRate : d.fundingRate;
    if ((ok ? d.instId : d.symbol) !== id || !Number.isSafeInteger(t) || t <= 0 ||
        t % H || rate == null || rate === '' || !Number.isFinite(+rate) || rates.has(t)) return null;
    rates.set(t, +rate);
  }
  return rates.size ? rates : null;
}

function fundingR(rates, start, bars, sim, risk) {
  if (!rates?.size) return null;
  const times = [...rates.keys()].sort((a, b) => a - b);
  const end = start + sim.n * H;
  // 歷史需涵蓋進場，結算以 (進場, 出場) 計。超過 8h 的空檔視為缺資料。
  let prev = null, sum = 0;
  for (const t of times) {
    if (t <= start) { prev = t; continue; }
    if (t >= end) break;
    if (prev == null || t - prev > 8 * H) return null;
    const n = (t - start) / H;
    const size = sim.halfAt != null && n >= sim.halfAt ? 0.5 : 1;
    sum += rates.get(t) * bars[n - 1].c * size;
    prev = t;
  }
  return prev == null || end - prev > 8 * H ? null : round(sum / risk);
}

export function settlePaper(r, bars, rates, now) {
  if (!duePaper(r, now)) return;
  const p = r.paper, path = [];
  for (let i = 0; i < HOLD; i++) {
    const t = p.start + i * H, b = bars?.get(t);
    if (!b || b[0] !== t) return;
    const [, o, h, l, c] = b;
    if (![o, h, l, c].every(x => Number.isFinite(x) && x > 0) ||
        h < Math.max(o, c) || l > Math.min(o, c)) return;
    path.push({ o, h, l, c });
  }
  const entry = path[0].o, risk = r.pk - entry;
  if (!(risk > 0)) { Object.assign(p, { entry, status: 'invalid' }); return; }
  const sim = simRule(-1, entry, r.pk, path);
  // 排除訊號整點與之後的結算。此欄只做事後分組，不能改變選樣或進出場。
  const before = [...(rates?.keys() || [])].filter(t => t < r.t && t >= r.t - 8 * H);
  const asOf = before.length ? Math.max(...before) : null;
  p.lastRate = asOf == null ? null : { at: asOf, rate: rates.get(asOf) };
  const funding = fundingR(rates, p.start, path, sim, risk);
  // 費率可於結案前重試，不先把缺費率樣本算入淨值。
  Object.assign(p, { entry, base: sim.r, funding, end: p.start + sim.n * H,
    why: sim.open ? '到期' : sim.why, halfAt: sim.halfAt });
  if (funding == null) return;
  const net = round(sim.r + funding);
  Object.assign(p, { status: 'done', net, stress: round(net - (STRESS - RULE.cost) * entry / risk) });
}

export function paperStats(records) {
  return ['gold', 'gnew'].map(k => {
    const all = records.filter(r => r.k === k && r.paper?.v === 1);
    const done = all.filter(r => r.paper.status === 'done').sort((a, b) => a.paper.end - b.paper.end);
    const net = done.map(r => r.paper.net), n = net.length;
    let equity = 0, peak = 0, dd = 0, wins = 0, losses = 0;
    const byExit = new Map();
    for (const { paper: p } of done) {
      byExit.set(p.end, (byExit.get(p.end) || 0) + p.net);
      wins += Math.max(0, p.net); losses += Math.max(0, -p.net);
    }
    for (const pnl of byExit.values()) {
      equity += pnl; peak = Math.max(equity, peak); dd = Math.max(dd, peak - equity);
    }
    const count = status => all.filter(r => r.paper.status === status).length;
    return { k, total: all.length, n, pending: count('pending'), invalid: count('invalid'),
      missing: count('missing'), win: n ? Math.round(net.filter(x => x > 0).length * 1000 / n) / 10 : null,
      avg: avg(net), stress: avg(done.map(r => r.paper.stress)),
      trimmed: avg([...net].sort((a, b) => b - a).slice(Math.ceil(n * .05))),
      pf: losses ? round(wins / losses) : null, dd: n ? round(dd) : null };
  });
}

// 各維度單獨對照，避免大量交叉篩選後只剩偶然的贏家。每維度保留缺值組。
const sign = x => !Number.isFinite(x) ? 'na' : x > 0 ? 'up' : x < 0 ? 'down' : 'flat';
const groups = {
  btc: r => ['bull', 'bear'].includes(r.rg) ? r.rg : 'na',
  oi: r => sign(r.paper.oi4?.change),
  rate: r => sign(r.paper.lastRate?.rate),
  pair: r => typeof r.paper.paired === 'boolean' ? (r.paper.paired ? 'both' : 'only') : 'na'
};

export function paperCuts(records) {
  const done = records.filter(r => r.paper?.v === 1 && r.paper.status === 'done' &&
    Number.isFinite(r.paper.net) && Number.isFinite(r.paper.stress));
  const out = [];
  for (const [factor, classify] of Object.entries(groups)) {
    for (const k of ['gold', 'gnew']) {
      const samples = done.filter(r => r.k === k);
      const buckets = new Map();
      for (const r of samples) {
        const key = classify(r);
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(r);
      }
      for (const key of [...buckets.keys()].sort()) {
        const xs = buckets.get(key);
        const returns = xs.map(r => r.paper.net).sort((a, b) => b - a);
        const n = returns.length;
        out.push({ factor, k, key, n, coins: new Set(xs.map(r => r.b)).size,
          days: new Set(xs.map(r => Math.floor((r.t + 8 * H) / (24 * H)))).size,
          win: round(100 * returns.filter(v => v > 0).length / n), avg: avg(returns),
          stress: avg(xs.map(r => r.paper.stress)), ex1: avg(returns.slice(1)) });
      }
    }
  }
  return out;
}
