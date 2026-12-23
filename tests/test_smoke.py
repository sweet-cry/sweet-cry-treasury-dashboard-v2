"""화면 연기(smoke) 테스트 — index.html을 띄워 모든 탭을 한 번씩 열고 잡히지 않은 JS 예외를 잡는다.

왜: 2,600줄 단일 파일을 하루 여러 번 고치는데 자동 검사가 없었다. 문법 오류·정의 안 된 함수·
    null 접근처럼 화면 전체를 멈추는 실수를 머지 전에 잡는다(값이 맞는지는 보지 않는다).
어떻게: 로컬 정적 서버로 저장소 루트를 띄우고 /api/* 는 전부 503으로 돌려준다 — FRED·재무부·NY Fed가
    모두 실패하는 가장 나쁜 조건에서도 화면이 예외 없이 「조회 실패」로 버텨야 한다.
    외부 CDN(Chart.js)은 CI에선 그대로 받는다.
실행: pip install pytest playwright && python -m playwright install chromium
      python -m pytest tests -q
      (Chromium 경로를 직접 줄 때는 PW_CHROMIUM=/path/to/chrome, CDN을 막으려면 SMOKE_ALLOW_CDN=0,
       CDN 없이 Chart.js를 쓰려면 SMOKE_CHARTJS=/path/to/chart.umd.js)
"""
import functools
import http.server
import os
import threading

import pytest

pw = pytest.importorskip("playwright.sync_api")

ROOT = os.environ.get("SMOKE_ROOT") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHARTJS = os.environ.get("SMOKE_CHARTJS")                    # 선택: Chart.js 로컬 파일 경로
TABS = ["nl", "rates", "h41", "m2", "dts", "tic", "cal"]   # index.html의 const TABS와 같은 순서


class _Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


@pytest.fixture(scope="module")
def page_ctx():
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(_Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    with pw.sync_playwright() as p:
        kw = {"executable_path": os.environ["PW_CHROMIUM"]} if os.environ.get("PW_CHROMIUM") else {}
        browser = p.chromium.launch(**kw)
        ctx = browser.new_context(viewport={"width": 1300, "height": 900})

        def route(r):
            u = r.request.url
            if u.startswith(base + "/api/"):
                return r.fulfill(status=503, content_type="application/json", body='{"error":"smoke"}')
            # CDN이 막힌 곳에서 돌릴 때: 같은 버전 파일을 로컬에서 대신 준다(npm chart.js@4.4.1의 dist/chart.umd.js —
            # index.html의 SRI 해시와 같은 파일이라야 브라우저가 받아 준다)
            if CHARTJS and "chart.umd.js" in u:
                return r.fulfill(status=200, path=CHARTJS, content_type="application/javascript",
                                 headers={"Access-Control-Allow-Origin": "*"})
            if u.startswith(base) or os.environ.get("SMOKE_ALLOW_CDN", "1") == "1":
                return r.continue_()
            return r.abort()
        ctx.route("**/*", route)
        page = ctx.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base + "/index.html", wait_until="domcontentloaded")
        page.wait_for_timeout(4000)
        yield page, errors
        browser.close()
    srv.shutdown()


def test_load_without_uncaught_errors(page_ctx):
    page, errors = page_ctx
    assert page.locator(".tab").count() == len(TABS)
    assert errors == [], errors


def test_every_tab_opens(page_ctx):
    page, errors = page_ctx
    tabs = page.evaluate("typeof TABS !== 'undefined' ? TABS : []")
    assert tabs == TABS, "index.html의 TABS가 바뀌었다 — 이 테스트의 TABS도 맞출 것"
    seen = []
    for i, t in enumerate(TABS):
        before = len(errors)
        page.evaluate("([t, i]) => sw(t, document.querySelectorAll('.tab')[i])", [t, i])
        page.wait_for_timeout(800)
        assert page.locator(f"#t-{t}").evaluate("el => el.style.display !== 'none'"), t
        if errors[before:]:
            seen.append((t, errors[before:][:2]))
    assert seen == [], seen


def test_calendar_navigation(page_ctx):
    page, errors = page_ctx
    before = len(errors)
    page.evaluate("sw('cal', document.querySelectorAll('.tab')[6]); calMove(1); calMove(-1); calMove(-1)")
    page.wait_for_timeout(300)
    assert errors[before:] == []
