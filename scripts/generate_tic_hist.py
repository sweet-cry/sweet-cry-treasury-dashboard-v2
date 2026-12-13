"""
재무부 TIC 「Major Foreign Holders」 전체 이력으로 내장 이력(api/tic_hist_data.js · api/tic_hist.json)을 만든다.

원천: https://ticdata.treasury.gov/Publish/mfhhis01.txt
  탭 구분, 연도별 블록. 블록마다 [월 줄] [Country + 연도 줄] [----] [나라별 값].
  재무부가 과거 값을 고치면 이 파일에 반영되므로, 이어 붙이지 말고 통째로 다시 만든다.

실행: python scripts/generate_tic_hist.py
"""

import collections
import csv
import json
import re
import sys
import urllib.request
from pathlib import Path

URL = 'https://ticdata.treasury.gov/Publish/mfhhis01.txt'
START = '2015-10'   # 추이 차트의 시작 달
MONTHS = {m: i for i, m in enumerate('Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(), 1)}
# 집계 행은 나라가 아니다
AGGREGATE = re.compile(r'total|of which|for\. official|all other|t-bill|t-bond|treasury bills', re.I)


def parse(text):
    rows = [next(csv.reader([line], delimiter='\t'), []) for line in text.replace('\r', '').split('\n')]
    data = collections.defaultdict(dict)
    for i, row in enumerate(rows):
        if not row or row[0].strip() != 'Country':
            continue
        cols = [(k, f'{int(y):04d}-{MONTHS[mo]:02d}')
                for k, (mo, y) in enumerate(zip(rows[i - 1][1:], row[1:]), 1)
                if mo in MONTHS and y.strip().isdigit()]
        for line in rows[i + 2:]:
            if line and line[0].strip() == 'Country':
                break
            name = line[0].strip() if line else ''
            if not name or AGGREGATE.search(name):
                continue
            for k, ym in cols:
                if k >= len(line) or ym < START:
                    continue
                try:
                    value = float(line[k].replace(',', ''))
                except ValueError:
                    continue
                if value > 0:
                    data[name].setdefault(ym, value)
    return {c: [{'date': d, 'value': v} for d, v in sorted(s.items())] for c, s in data.items() if s}


def check(data):
    """빠진 달이 있거나 주요국이 없으면 저장하지 않는다."""
    months = sorted({x['date'] for s in data.values() for x in s})
    y, m = map(int, months[0].split('-'))
    expected = []
    while f'{y:04d}-{m:02d}' <= months[-1]:
        expected.append(f'{y:04d}-{m:02d}')
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    if months[0] != START or months != expected:
        sys.exit(f'달이 비어 있다: {sorted(set(expected) - set(months))}')
    for country in ('Japan', 'China, Mainland', 'United Kingdom'):
        if len(data.get(country, [])) != len(months):
            sys.exit(f'{country} 값이 빠진 달이 있다')
    return months


def main():
    req = urllib.request.Request(URL, headers={'User-Agent': 'tic-history/1.0'})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = parse(r.read().decode('utf-8', 'replace'))
    months = check(data)
    api = Path(__file__).resolve().parent.parent / 'api'
    body = json.dumps(data, separators=(',', ':'))
    (api / 'tic_hist.json').write_text(body, encoding='utf-8', newline='')
    (api / 'tic_hist_data.js').write_text(f'export default {body};\n', encoding='utf-8', newline='')
    print(f'{len(data)}개국 · {months[0]} ~ {months[-1]} ({len(months)}개월) · {len(body):,}바이트')


if __name__ == '__main__':
    main()
