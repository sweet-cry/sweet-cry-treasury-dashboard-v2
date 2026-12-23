export const config = { runtime: 'nodejs' };

// FRED 시리즈별 캐시 전략
// 주간 발표(H.4.1 계열): 발표 직후 10분, 평시 6시간
// 일간 발표: 발표 직후 5분, 평시 2시간
// 월간/분기: 24시간
function getCacheMaxAge(series) {
  // 요일·시각 모두 미 동부 기준. UTC-4 고정은 겨울(UTC-5)에 1시간 어긋나고, 요일은 UTC라 목요일 저녁이 금요일로 잡혔다.
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', hourCycle: 'h23' })
    .formatToParts(new Date()).reduce((o, x) => (o[x.type] = x.value, o), {});
  const day = p.weekday, hourET = Number(p.hour);

  // H.4.1 주간 지표
  const weeklyH41 = ['WALCL','TREAST','WSHOMCB','H41RESPPALDKNWW','WLCFLL','WLCFLPCL','WRESBAL','WDTGAL','WRBWFRBL','WLRRAOL','WTREGEN'];
  if (weeklyH41.includes(series)) {
    // 목요일 16:30 ET ~ 금요일 10:00 ET: 짧은 캐시 (10분)
    if ((day === 'Thu' && hourET >= 16) || (day === 'Fri' && hourET < 10)) return 600;
    return 21600;  // 평시 6시간
  }

  // H.8 상업은행 총자산: 금요일 16:15 ET 발표
  if (series === 'TLAACBW027SBOG') return (day === 'Fri' && hourET >= 16) ? 600 : 21600;

  // 일간 지표 (SOFR, IORB, SP500, RRPONTSYD 등)
  const daily = ['SOFR','IORB','DTB3','EFFR','T10Y2Y','SP500','RRPONTSYD','RPONTSYD','RPONTTLD','SOFR99','TGCR','SOFRVOL','DFEDTARL','RRPONTSYAWARD','DGS2','DGS10','DGS30','DFII10','T10Y3M'];
  if (daily.includes(series)) {
    // 17:00~20:00 ET (FRED 일간 업데이트 직후): 5분
    if (hourET >= 17 && hourET < 20) return 300;
    return 7200;  // 평시 2시간
  }

  // 월간/분기 (M2SL, GDP 등): 24시간
  return 86400;
}

// 이 중계가 받는 자료만 허용한다. 누구나 부를 수 있는 주소라서, 값을 그대로 FRED 주소에
// 붙이면 다른 인자를 끼워 넣거나 아무 계열이나 조회해 키의 호출 한도를 써 버릴 수 있다.
// index.html 이나 stock-agent(fixed_income.py · /api/diag/fred)가 새 계열을 쓰면 여기에 추가할 것.
const ALLOWED_SERIES = new Set([
  // index.html
  'DFEDTARL','DTB3','EFFR','GDP','IORB','M2SL','RPONTSYD','RPONTTLD','RRPONTSYAWARD','RRPONTSYD',
  'SOFR','SOFR99','SOFRVOL','SP500','T10Y2Y','TLAACBW027SBOG','TREAST','WALCL','WDTGAL',
  'WLCFLPCL','WLRRAOL','WRBWFRBL','WRESBAL','WSHOMCB',
  // stock-agent (WTREGEN 은 옛 배포본의 유동성 신호등이 부를 수 있다)
  'DGS2','DGS10','DGS30','DFII10','T10Y3M','WTREGEN',
]);
const ALLOWED_PARAMS = new Set(['series','count','freq']);
const ALLOWED_FREQ = new Set(['','w','m','q']);
const MAX_COUNT = 1000;

export default async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const series = url.searchParams.get('series');
  const count = url.searchParams.get('count') || '90';
  const freq = url.searchParams.get('freq') || '';
  if (!series) return res.status(400).json({ error: 'series required' });
  // 모르는 인자를 받아 주면 주소를 조금씩 바꿔 CDN 캐시를 건너뛸 수 있다
  if ([...url.searchParams.keys()].some(k => !ALLOWED_PARAMS.has(k))) return res.status(400).json({ error: 'unknown parameter' });
  if (!ALLOWED_SERIES.has(series)) return res.status(400).json({ error: 'series not allowed' });
  if (!/^[1-9]\d{0,3}$/.test(count) || Number(count) > MAX_COUNT) return res.status(400).json({ error: 'bad count' });
  if (!ALLOWED_FREQ.has(freq)) return res.status(400).json({ error: 'bad freq' });

  // 키는 코드에 두지 않는다(공개 저장소) — Vercel 프로젝트 환경변수 FRED_API_KEY.
  // ⚠️ 머지 전에 Vercel(Production·Preview)에 등록할 것: 없으면 이 화면과 이 중계를 쓰는 stock-agent가 함께 FRED 값을 못 받는다.
  const KEY = process.env.FRED_API_KEY;
  if (!KEY) {
    console.error('FRED_API_KEY not set');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(500).json({ error: 'FRED_API_KEY not configured' });
  }
  let fredUrl = `https://api.stlouisfed.org/fred/series/observations?series_id=${series}&api_key=${KEY}&file_type=json&sort_order=desc&limit=${count}`;
  if (freq) fredUrl += `&frequency=${freq}`;

  try {
    const r = await fetch(fredUrl, { signal: AbortSignal.timeout(12000) });
    const d = await r.json();

    // FRED rate limit (429) 또는 에러 코드 → 503 반환 (stale-while-revalidate로 캐시 유지)
    if (d.error_code === 429 || d.error_message?.includes('Too Many')) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(503).json({ error: 'FRED rate limit', retry_after: 60 });
    }

    // 그 밖의 오류(점검·내부 오류 등)도 200으로 내보내면 빈 응답이 최대 하루 캐시된다
    if (!r.ok || !Array.isArray(d.observations)) {
      console.error('fred upstream error:', series, r.status);
      res.setHeader('Cache-Control', 'no-store');
      return res.status(502).json({ error: 'FRED upstream error' });
    }

    const maxAge = getCacheMaxAge(series);
    res.setHeader('Access-Control-Allow-Origin', '*');
    // stale-while-revalidate 대폭 증가 → CDN이 백그라운드 갱신 중에도 캐시 제공
    res.setHeader('Cache-Control', `s-maxage=${maxAge}, stale-while-revalidate=${maxAge * 2}`);
    res.status(200).json(d);
  } catch (e) {
    // 오류 원문에는 요청 주소(키 포함)가 섞일 수 있어 내보내지 않는다
    console.error('fred proxy failed:', series, e.name);
    res.setHeader('Cache-Control', 'no-store');
    res.status(500).json({ error: 'upstream request failed' });
  }
}
