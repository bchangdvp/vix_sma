"""Fetch VIX daily closes and measure how far each close sits from its 200-day average.

Writes data/vix-sma200.json as compact rows: [date, close, ln_sma, ln_dev, sma, pct_dev].
The log version:
    ln_dev  = ln(close) - SMA200(ln close)       (symmetric for spikes and lulls)
    ln_sma  = exp(SMA200(ln close))              (that average back in VIX points: the 200-day geometric mean)
The plain arithmetic version (the page's default view):
    sma     = SMA200(close)
    pct_dev = (close - sma) / sma * 100
Standard library only, so the GitHub Action needs no pip install.

Source: Cboe's official VIX history (the index publisher), one row per finished session.
Only finished sessions are stored: today's row (New York date) is skipped until after
the close, so a run that lands mid-session never saves an intraday value.

Cboe's file needs two corrections to line up with US stock trading days:
  - since 2022 the VIX is also calculated on market holidays (extended hours), and the
    2004-06-11 closure has a flat placeholder row: days the NYSE was closed are dropped
  - four early trading days are missing: their closes are filled from MISSING_CLOSES

Safety checks:
  - dates must be strictly increasing and every close a positive number: hard failure
  - fewer rows than the existing file, or a latest date that moves backwards, means
    Cboe returned incomplete data: the existing file is kept and a warning is logged
    (pass --force to write anyway, e.g. after a deliberate source change)
"""

import csv
import io
import json
import math
import sys
import time
import urllib.request
from datetime import date, datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path

SYMBOL = "^VIX"
WINDOW = 200
OUT = Path(__file__).resolve().parent.parent / "data" / "vix-sma200.json"
URL = "https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv"
# New York time as a fixed UTC-5 offset (no tzdata needed); during daylight saving it
# reads an hour behind, which only makes the after-close check more conservative.
NY = timezone(timedelta(hours=-5))

# Trading days absent from Cboe's file (closes as published by Yahoo Finance).
MISSING_CLOSES = {"1991-03-01": 21.23, "1997-01-31": 19.47, "1997-11-26": 28.95, "1999-12-31": 24.64}
# One-off NYSE closures that no holiday rule covers (since 1990).
SPECIAL_CLOSURES = {
    "1994-04-27",                                            # Nixon funeral
    "2001-09-11", "2001-09-12", "2001-09-13", "2001-09-14",  # September 11
    "2004-06-11",                                            # Reagan funeral
    "2007-01-02",                                            # Ford funeral
    "2012-10-29", "2012-10-30",                              # Hurricane Sandy
    "2018-12-05",                                            # G.H.W. Bush funeral
    "2025-01-09",                                            # Carter funeral
}


def _nth_weekday(y, m, wd, n):
    """n-th weekday wd (Mon=0) of a month; n=-1 for the last one."""
    if n > 0:
        d = date(y, m, 1)
        return d + timedelta(days=(wd - d.weekday()) % 7 + 7 * (n - 1))
    d = date(y, m + 1, 1) - timedelta(days=1)
    return d - timedelta(days=(d.weekday() - wd) % 7)


def _observed(d):
    """Saturday holidays move to Friday, Sunday holidays to Monday."""
    return d - timedelta(days=1) if d.weekday() == 5 else d + timedelta(days=1) if d.weekday() == 6 else d


def _easter(y):
    """Gregorian Easter Sunday (anonymous algorithm)."""
    a, b, c = y % 19, y // 100, y % 100
    d, e = b // 4, b % 4
    g = (8 * b + 13) // 25
    h = (19 * a + b - d - g + 15) % 30
    i, k = c // 4, c % 4
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    month = (h + l - 7 * m + 114) // 31
    return date(y, month, (h + l - 7 * m + 114) % 31 + 1)


@lru_cache(maxsize=None)
def nyse_holidays(y):
    days = {
        _nth_weekday(y, 2, 0, 3),               # Washington's Birthday
        _easter(y) - timedelta(days=2),         # Good Friday
        _nth_weekday(y, 5, 0, -1),              # Memorial Day
        _observed(date(y, 7, 4)),               # Independence Day
        _nth_weekday(y, 9, 0, 1),               # Labor Day
        _nth_weekday(y, 11, 3, 4),              # Thanksgiving
        _observed(date(y, 12, 25)),             # Christmas
    }
    if date(y, 1, 1).weekday() != 5:            # a Saturday New Year's Day is not moved back into December
        days.add(_observed(date(y, 1, 1)))
    if y >= 1998:
        days.add(_nth_weekday(y, 1, 0, 3))      # Martin Luther King Jr. Day
    if y >= 2022:
        days.add(_observed(date(y, 6, 19)))     # Juneteenth
    return days


def is_trading_day(iso):
    d = date.fromisoformat(iso)
    return d.weekday() < 5 and d not in nyse_holidays(d.year) and iso not in SPECIAL_CLOSURES


def fetch_closes():
    req = urllib.request.Request(URL, headers={"User-Agent": "Mozilla/5.0"})
    last_err = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                text = r.read().decode("utf-8-sig")
            break
        except Exception as e:  # network errors, rate limits
            last_err = e
            time.sleep(5 * (attempt + 1))
    else:
        raise RuntimeError(f"Cboe fetch failed: {last_err}")

    now = datetime.now(NY)
    # Today's row counts only once the session is over (VIX closes 16:15 ET; 17:00 on the
    # fixed UTC-5 clock is 17:00 EST or 18:00 EDT). Before that the file ends at the last finished session.
    cutoff = now.date().isoformat()
    if now.hour >= 17:
        cutoff = (now.date() + timedelta(days=1)).isoformat()
    closes = []
    for rec in csv.DictReader(io.StringIO(text)):
        if not rec.get("DATE"):
            continue
        day = datetime.strptime(rec["DATE"].strip(), "%m/%d/%Y").date().isoformat()
        if day >= cutoff:  # session not finished yet
            continue
        if not is_trading_day(day):  # holiday / closure rows: the VIX moved, stocks didn't trade
            continue
        try:
            c = float(rec["CLOSE"])
        except (TypeError, ValueError):
            sys.exit(f"unreadable close for {day}: {rec.get('CLOSE')!r}")
        if c <= 0:  # ln needs a positive close
            sys.exit(f"non-positive close for {day}: {c}")
        closes.append((day, c))
    have = {d for d, _ in closes}
    closes += [(d, c) for d, c in MISSING_CLOSES.items() if d not in have]
    return sorted(closes)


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
    rows = build_rows(fetch_closes())
    if not rows:
        sys.exit("no data")
    problem = validate(rows, old)
    if problem and "--force" in sys.argv[1:]:
        print(f"::warning::{problem}; writing anyway (--force)")
    elif problem:
        # Shown as a warning annotation on the GitHub Actions run; the next run will try again.
        print(f"::warning::Cboe returned incomplete data ({problem}); keeping the existing file")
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
