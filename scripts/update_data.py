"""Fetch VIX daily closes and measure how far each close sits from its 200-day average.

Writes data/vix-sma200.json as compact rows: [date, close, ln_sma, ln_dev, sma, pct_dev].
The default view works in log space:
    ln_dev  = ln(close) - SMA200(ln close)       (symmetric for spikes and lulls)
    ln_sma  = exp(SMA200(ln close))              (that average back in VIX points: the 200-day geometric mean)
The plain arithmetic version is kept for comparison:
    sma     = SMA200(close)
    pct_dev = (close - sma) / sma * 100
Standard library only, so the GitHub Action needs no pip install.

Only finished sessions are stored: while the market is open, Yahoo's in-progress bar
for today is dropped, so a late-running job never saves an intraday price as a close.
If Yahoo leaves a past close blank, the official close from the quote fills the newest
bar when possible, otherwise the close already stored for that day is kept.

Safety checks:
  - dates must be strictly increasing (no duplicates, no reordering): hard failure
  - fewer rows than the existing file, or a latest date that moves backwards, means
    Yahoo returned incomplete data: the existing file is kept and a warning is logged
"""

import json
import math
import sys
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

SYMBOL = "^VIX"
WINDOW = 200
OUT = Path(__file__).resolve().parent.parent / "data" / "vix-sma200.json"
HOSTS = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"]
# Yahoo stamps ^VIX daily bars at 02:00 Chicago time (07:00 or 08:00 UTC), so a fixed
# UTC-5 offset always lands on the right trading date (DST or not) without needing tzdata.
NY = timezone(timedelta(hours=-5))


def fetch_closes():
    path = f"/v8/finance/chart/%5EVIX?period1=0&period2={int(time.time())}&interval=1d"
    last_err = None
    for attempt in range(3):
        for host in HOSTS:
            req = urllib.request.Request(f"https://{host}{path}", headers={"User-Agent": "Mozilla/5.0"})
            try:
                with urllib.request.urlopen(req, timeout=30) as r:
                    result = json.load(r)["chart"]["result"][0]
                break
            except Exception as e:  # network errors, rate limits, malformed payloads
                last_err = e
        else:
            time.sleep(5 * (attempt + 1))
            continue
        break
    else:
        raise RuntimeError(f"Yahoo fetch failed: {last_err}")

    day_of = lambda ts: datetime.fromtimestamp(ts, NY).date().isoformat()
    closes = []
    for ts, c in zip(result["timestamp"], result["indicators"]["quote"][0]["close"]):
        if c is None or c <= 0:  # ln needs a positive close
            c = None
        day = day_of(ts)
        if closes and closes[-1][0] == day:  # Yahoo occasionally repeats the live bar
            closes[-1] = (day, c)
        else:
            closes.append((day, c))

    meta = result.get("meta", {})
    # While a session is in progress Yahoo already lists a bar for it; that price is not a close yet.
    session_end = meta.get("currentTradingPeriod", {}).get("regular", {}).get("end")
    if session_end and time.time() < session_end and closes and closes[-1][0] == day_of(session_end):
        closes.pop()
    # Yahoo sometimes leaves the newest finished bar's close empty for a while; the quote's
    # regularMarketPrice stamped on that same day (at the session close) is the official close.
    if closes and closes[-1][1] is None:
        t, price = meta.get("regularMarketTime"), meta.get("regularMarketPrice")
        if t and price and day_of(t) == closes[-1][0]:
            closes[-1] = (closes[-1][0], price)
    return closes  # may still contain None closes; main() fills them from the stored file


def build_rows(closes):
    logs = [math.log(c) for _, c in closes]
    rows = []
    for i in range(WINDOW - 1, len(closes)):
        # Summing each window afresh keeps float drift out of a 9,000-step running sum.
        day, c = closes[i]
        ln_mean = math.fsum(logs[i - WINDOW + 1:i + 1]) / WINDOW
        sma = math.fsum(x for _, x in closes[i - WINDOW + 1:i + 1]) / WINDOW
        rows.append([
            day, round(c, 2),
            round(math.exp(ln_mean), 2), round(logs[i] - ln_mean, 4),
            round(sma, 2), round((c - sma) / sma * 100, 2),
        ])
    return rows


def validate(rows, old):
    """Hard-fail on malformed data; return a reason string if the fetch looks incomplete."""
    for a, b in zip(rows, rows[1:]):
        if a[0] >= b[0]:
            sys.exit(f"dates not strictly increasing: {a[0]} -> {b[0]}")
    if len(rows) < len(old):
        return f"row count would shrink: {len(old)} -> {len(rows)}"
    if old and rows[-1][0] < old[-1][0]:
        return f"latest date would move backwards: {old[-1][0]} -> {rows[-1][0]}"
    return None


def main():
    old = json.loads(OUT.read_text(encoding="utf-8"))["data"] if OUT.exists() else []
    # A close Yahoo has blanked out is taken from the stored file when we already have that day.
    stored = {r[0]: r[1] for r in old}
    closes = [(day, c if c is not None else stored.get(day)) for day, c in fetch_closes()]
    rows = build_rows([(day, c) for day, c in closes if c is not None])
    if not rows:
        sys.exit("no data")
    problem = validate(rows, old)
    if problem:
        # Shown as a warning annotation on the GitHub Actions run; the next run will try again.
        print(f"::warning::Yahoo returned incomplete data ({problem}); keeping the existing file")
        return
    if rows == old:
        print(f"no change ({len(rows)} rows through {rows[-1][0]})")
        return
    OUT.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "symbol": SYMBOL,
        "window": WINDOW,
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "columns": ["date", "close", "ln_sma200", "ln_dev", "sma200", "pct_dev"],
        "data": rows,
    }
    OUT.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {len(rows)} rows, {rows[0][0]} .. {rows[-1][0]}, "
          f"latest ln deviation {rows[-1][3]:+.3f} (plain {rows[-1][5]:+.2f}%)")


if __name__ == "__main__":
    main()
