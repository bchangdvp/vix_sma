# vix_sma

Analysis of ln VIX against the moving average of ln VIX: how far the VIX trades above or below its 200-day simple moving average, measured in logs.

```
deviation = ln(VIX) − SMA200(ln VIX)
```

Live page: https://bchangdvp.github.io/vix_sma/ (range presets via the URL hash, e.g. [`#5y`](https://bchangdvp.github.io/vix_sma/#5y), `#20y`, `#30y`, or a custom `#2020-01-02..2020-12-31`).

A VIX version of [QQQ vs 200-day SMA](https://bchangdvp.github.io/qqq_sma/).

## Why ln instead of the raw VIX number

The VIX moves by ratios, not by points. It has a soft floor around 9 and spikes to 80+ in a crash. A plain percentage deviation `(VIX − SMA200) / SMA200` handles that badly:

- **It's lopsided.** Below the average it can't go past −100%. Above, it has no limit. Halving is −50% but doubling is +100%. In ln both are 0.69 from zero: `ln(½) = −0.69`, `ln(2) = +0.69`.
- **Spikes swamp everything.** Over the last 30 years (1996–2026) the plain deviation ranges from −47.5% to +376.2% (high ÷ |low| = 7.9×). The ln deviation ranges from −0.60 to +1.64 (2.7×). With the plain number, a single week like March 2020 sets the scale of every chart and squashes normal months into a sliver near zero.
- **The VIX is roughly log-normal.** ln VIX is much closer to bell-shaped, so the ln deviation has a mean of about 0.00. The plain version has a mean of +1.2% and a median of −6.4%. That makes zones, averages and percentiles behave.
- **Skewness and kurtosis drop.** Skewness measures lopsidedness, excess kurtosis measures tail fatness; both are 0 for a normal distribution. Over the last 30 years the plain deviation has skewness 3.2 and excess kurtosis 19.8, so a handful of spikes dominate the variance. The ln deviation has 1.3 and 3.2: still right-skewed and fat-tailed, but the mean and standard deviation describe typical days again.
- **Logs add up.** 15 → 30 → 60 is +0.69 + 0.69 = +1.39. In percent the same path is +100% then +100%, which compounds to +300%.
- **The average stops lurching.** SMA200 of ln VIX is the 200-day geometric mean. A plain average of the raw number jumps after a spike and stays inflated for 200 days, which makes ordinary readings look calmer than they are.

The page opens in % (the familiar number). The **Deviation: ln | %** switch shows the log version.

| VIX vs an average of 20 | × avg | % | ln |
|---|---|---|---|
| 10 | 0.5× | −50% | −0.69 |
| 20 | 1× | 0% | 0.00 |
| 40 | 2× | +100% | +0.69 |
| 80 | 4× | +300% | +1.39 |

Converting: `% = (e^ln − 1) × 100`, `ln = ln(1 + % / 100)`.

## Charts

- **VIX and deviation**: the VIX with its 200-day average on top, in the same units as the deviation: raw VIX and SMA200 in %, ln VIX and SMA200(ln VIX) in ln, so the bottom line is always the top line minus the average. The deviation is on its own axis below, shaded by zone. Drag across the chart to zoom; Esc resets.
- **Summary**: the latest close and its zone, plus the average, high and low of the deviation over the selected range.
- **Time in each zone**: share of trading days, day count and longest run per zone, plus the current run and how many times VIX crossed its average.
- **Deviation distribution**: histogram (0.05 bins in ln, 5-point bins in %) with the latest value marked, its percentile, and the skewness and excess kurtosis of the selected range.
- **Monthly average**: year × month heatmap colored by zone.
- **Box plot**: one box per year in the selected range. Click a year to zoom.
- **Why ln**: the explanation above, plus a live ln vs % comparison for the selected range (including skewness and excess kurtosis).
- **Data table** with a CSV download of the selected range.

Zones are set in ln. The % view uses the same ratios.

| Zone | ln deviation | Same ratio in % | Share of days, last 30 years |
|---|---|---|---|
| Far above (panic) | ≥ +0.50 | ≥ +65% | ~4% |
| Well above (stress) | +0.25 to +0.50 | +28% to +65% | ~10% |
| Above | 0 to +0.25 | 0% to +28% | ~28% |
| Below | −0.25 to 0 | −22% to 0% | ~47% |
| Far below (calm) | < −0.25 | < −22% | ~11% |

Zone colors: orange below / blue above (colorblind-friendly).

## Data

`scripts/update_data.py` (standard library only) pulls official VIX daily closes from Cboe's [`VIX_History.csv`](https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv) (today's session is only stored after the close). Days the NYSE was closed are dropped (since 2022 Cboe also publishes VIX values on market holidays), and four early trading days missing from Cboe's file are filled in. It writes `data/vix-sma200.json` as `[date, close, ln_sma200, ln_dev, sma200, pct_dev]` rows, where `ln_sma200 = exp(SMA200(ln close))`. The file keeps the full history from 1990-10-15, the first day with a full 200-day window (VIX history begins 1990-01-02). The page shows at most the last 30 years: the range presets are 1Y, 2Y, 5Y, 10Y, 20Y and 30Y, custom ranges can't reach further back, and old `#max` links open 30Y. The script refuses to write if dates are out of order, the row count shrinks, or the latest date moves backwards (`--force` overrides the last two after a deliberate change).

## Automation

- `.github/workflows/update-data.yml` runs late each trading evening (04:30 UTC: 23:30 New York time in winter) with a backup the next morning before the open (12:00 UTC: 07:00 New York time in winter), so each close is on the page before the next session starts. It commits new data if anything changed, then deploys.
- `.github/workflows/deploy-pages.yml` publishes `index.html`, `assets/` and `data/` to GitHub Pages on every push to `main`.

One-time setup: in the repo's **Settings → Pages**, set **Source** to **GitHub Actions**.

## Local

```
python scripts/update_data.py
python -m http.server 8000   # then open http://localhost:8000/#20y
```

For informational purposes only. Not investment advice.
