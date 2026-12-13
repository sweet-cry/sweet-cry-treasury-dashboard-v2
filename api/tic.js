export const config = { runtime: "nodejs" };

import HIST from './tic_hist_data.js';

const SKIP = new Set([
  'Country', 'All Other', 'Grand Total',
  'Of Which: Foreign Official',
  'Of Which: Foreign Official Treasury Bills',
  'Of Which: Foreign Official T-Bonds & Notes'
]);

// slt_table5.txt — 탭 구분 wide format
function parseTabWide(text) {
  const lines = text.split('\n').filter(l => l.trim());
  let dates = null;
  const result = {};
  for (const line of lines) {
    const cols = line.split('\t');
    if (cols.length < 2) continue;
    const first = cols[0].trim();
    if (first === 'Country') { dates = cols.slice(1).map(d => d.trim()).filter(d => d); continue; }
    if (!first || SKIP.has(first)) continue;
    if (dates && dates.length > 0) {
      const vals = cols.slice(1).map(v => parseFloat(v.replace(/,/g, '')));
      const series = dates.map((d, i) => ({ date: d, value: (!isNaN(vals[i]) && vals[i] > 0) ? vals[i] : null })).filter(x => x.value !== null);
      if (series.length > 0) result[first] = series;
    }
  }
  return result;
}

function mergeData(a, b) {
  const merged = {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (!a[k]) { merged[k] = b[k]; continue; }
    if (!b[k]) { merged[k] = a[k]; continue; }
    const seen = new Set(a[k].map(x => x.date));
    merged[k] = [...a[k], ...b[k].filter(x => !seen.has(x.date))];
    merged[k].sort((a, b) => a.date.localeCompare(b.date));
  }
  return merged;
}

const BASE = "https://ticdata.treasury.gov/resource-center/data-chart-center/tic/Documents/";
const H = { "User-Agent": "Mozilla/5.0", "Accept": "text/plain" };

export default async function handler(req, res) {
  try {
    const r1 = await fetch(BASE + "slt_table5.txt", { headers: H, signal: AbortSignal.timeout(15000) })
      .then(r => r.ok ? r.text() : null).catch(() => null);
    const curr = r1 ? parseTabWide(r1) : {};
    // 같은 달은 방금 받은 값이 우선한다(재무부가 과거 값을 고친다). 내장 이력은 현행 표에 없는 옛 달만 채운다.
    const result = mergeData(curr, HIST);

    res.setHeader("Access-Control-Allow-Origin", "*");
    // 재무부를 못 읽으면 내장 이력(2025-12까지, scripts/generate_tic_hist.py로 생성)만 나간다 — 화면이 현재 값으로 오해하지 않게 알리고, 캐시하지 않는다
    const live = Object.keys(curr).length > 0;
    res.setHeader("X-Tic-Live", live ? "1" : "0");
    res.setHeader("Cache-Control", live ? "s-maxage=3600" : "no-store");
    res.status(200).json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
