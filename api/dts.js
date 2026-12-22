export const config = { runtime: "nodejs" };

export default async function handler(req, res) {
  try {
    const today = new Date();
    const end = today.toISOString().slice(0,10);
    const start60 = new Date(today.getTime() - 60*24*3600*1000).toISOString().slice(0,10);
    const start30 = new Date(today.getTime() - 30*24*3600*1000).toISOString().slice(0,10);

    // 입금·출금 (30일) — 반드시 합계 행만 받는다.
    //
    // 이 데이터셋에는 세부 항목 행과 그 합계 행이 함께 들어 있다. 예전처럼 분류 열을
    // fields에서 빼면 fiscaldata가 둘을 한꺼번에 더해 입금·출금·순수지가 정확히 2배가 됐다
    //   2026-11-24  합계 행 입금 368,494  /  화면 736,988
    // 검산 기준: 입금 − 출금 = TGA 마감 잔액 증감.
    //   2025-11-28~2026-11-24의 248영업일에서 합계 행은 오차 1백만$ 이내로 일치했다.
    // 합계에는 국채 발행대금(입금)·상환액(출금)이 포함되므로 세수·지출이라 부르면 안 된다.
    const dtsUrl = `https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/dts/deposits_withdrawals_operating_cash?fields=record_date,account_type,transaction_type,transaction_today_amt&filter=record_date:gte:${start30},record_date:lte:${end},account_type:in:(Treasury General Account Total Deposits,Treasury General Account Total Withdrawals)&sort=-record_date&page[size]=300`;

    // TGA 일간 잔액 (60일 — NL 테이블용)
    //
    // 반드시 'Closing Balance'를 써야 한다. DTS에서 개장(D) = 마감(D−1)이라
    // Opening Balance를 읽으면 그 날짜 칸에 전일 잔액이 들어가 화면 전체가 1영업일 밀린다.
    //   2026-07-31  개장 997,946 / 마감 876,566   ← 월말 하루에 −121B$
    //   2026-07-30  개장 970,442 / 마감 997,946   ← 07-31 개장과 같은 값
    // 실제로 이 버그 때문에 "TGA 998B$ · 기준 2026-07-31"이 07-30 마감값이었고
    // NL이 121B$ 과소계상됐다(5.74T → 5.86T).
    // 주간 폴백으로 쓰는 WDTGAL도 수요일 '마감' 시점이라(07-29 = 970.4B = 아래 마감값)
    // 마감 기준으로 맞춰야 일간·주간이 같은 개념이 된다.
    //
    // 함정: account_type만 바꾸고 필드를 close_today_bal로 바꾸면 안 된다.
    // 이 데이터셋의 close_today_bal은 전 행이 null이고, 마감 행에서도 실제 값은
    // open_today_bal 칸에 담겨 온다. 필드는 open_today_bal 그대로 둘 것.
    const tgaUrl = `https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/dts/operating_cash_balance?fields=record_date,account_type,open_today_bal&filter=record_date:gte:${start60},record_date:lte:${end},account_type:eq:Treasury General Account (TGA) Closing Balance&sort=-record_date&page[size]=90`;

    const [dtsR, tgaR] = await Promise.all([
      fetch(dtsUrl, { headers: { "Accept": "application/json" }, signal: AbortSignal.timeout(15000) }),
      fetch(tgaUrl, { headers: { "Accept": "application/json" }, signal: AbortSignal.timeout(15000) })
    ]);
    const [dts, tga] = await Promise.all([dtsR.json(), tgaR.json()]);

    res.setHeader("Access-Control-Allow-Origin", "*");
    // fiscaldata가 오류를 JSON으로 돌려주면 200에 빈 목록이 나간다 — 그 응답은 캐시하지 않는다.
    // (캐시하면 재무부가 복구된 뒤에도 최대 1시간 동안 화면이 '조회 실패'로 남는다.)
    const complete = dtsR.ok && tgaR.ok && dts.data?.length && tga.data?.length;
    res.setHeader("Cache-Control", complete ? "s-maxage=3600" : "no-store");
    res.status(200).json({ data: dts.data, tga: tga.data || [] });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
}
