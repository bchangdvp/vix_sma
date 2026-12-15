(() => {
  "use strict";

  // Deviation zones in log units, [lower, upper). Index 0 = far below .. 4 = far above.
  // The % view uses the same ratios to its own SMA (0.25 in ln = +28.4%, 0.5 = +64.9%).
  const BANDS_LN = [[-Infinity, -0.25], [-0.25, 0], [0, 0.25], [0.25, 0.5], [0.5, Infinity]];
  // No presets under 1Y: the SMA200 spans ~10 months, so shorter windows say little.
  // 30Y is the longest view; older rows are dropped on load (see MAX_MONTHS).
  const RANGE_KEYS = ["1y", "2y", "5y", "10y", "20y", "30y"];
  const RANGE_MONTHS = { "1y": 12, "2y": 24, "5y": 60, "10y": 120, "20y": 240, "30y": 360 };
  const RANGE_LABELS = { "1y": "1Y", "2y": "2Y", "5y": "5Y", "10y": "10Y", "20y": "20Y", "30y": "30Y" };
  const MAX_MONTHS = RANGE_MONTHS["30y"];
  const MIN_YEAR_DAYS = 20; // years with fewer days in range are left out of the box plot
  const DEFAULT_RANGE = "5y";
  const MINUS = "−";
  const MONO = '"IBM Plex Mono", ui-monospace, Menlo, Consolas, monospace';
  const TABLE_LIMIT = 500;

  const sign = v => (v > 0 ? "+" : v < 0 ? MINUS : "");
  // Signed number with d decimals; trims trailing zeros when trim is set (axis labels).
  const num = (v, d, trim) => {
    const a = Math.abs(v).toFixed(d);
    return sign(+v.toFixed(d)) + (trim ? String(+a) : a);
  };

  // The two ways of measuring distance from the SMA. col / smaCol = row indices of the
  // deviation and of the average it is measured against (both in VIX points).
  // level maps a VIX-point value to the unit the top chart is drawn in, so the bottom
  // chart is always top line minus average: ln VIX − SMA200(ln VIX), or VIX vs SMA200.
  const MODES = {
    ln: {
      col: 3, smaCol: 2, bin: 0.05, step: 0.25, pad: 0.05, cellW: 38,
      fmt: (v, d = 2) => num(v, d),
      axis: v => num(v, 2, true),
      cell: v => num(v, 2),
      toLn: v => v,
      fromLn: v => v,
      level: v => Math.log(v),
      levelFmt: v => v.toFixed(2),
      levelName: "ln VIX",
      formula: "ln VIX − SMA200(ln VIX)",
      smaName: "SMA200(ln VIX)",
    },
    pct: {
      col: 5, smaCol: 4, bin: 5, step: 25, pad: 5, cellW: 34,
      fmt: (v, d = 1) => num(v, d) + "%",
      axis: v => num(v, 0, true) + "%",
      cell: v => num(v, 0),
      toLn: v => Math.log1p(v / 100),
      fromLn: v => (Number.isFinite(v) ? Math.expm1(v) * 100 : v),
      level: v => v,
      levelFmt: v => v.toFixed(2),
      levelName: "VIX",
      formula: "(VIX − SMA200) / SMA200",
      smaName: "SMA200",
    },
  };

  // Text built at runtime; static copy lives in index.html.
  const STR = {
    bands: ["Far below", "Below", "Above", "Well above", "Far above"],
    bandHints: ["calm", "", "", "stress", "panic"],
    latestReading: "Latest close",
    asOf: (from, to) => `From ${from} to ${to}`,
    avg: "Average", high: "High", low: "Low",
    tradingDays: n => `${n.toLocaleString()} trading days`,
    deviation: "Deviation",
    days: n => `${n.toLocaleString()} days`,
    longest: n => `longest run ${n}d`,
    runNow: (z, n) => `${n} days in “${z}”`,
    runEnded: (z, n) => `Ended with ${n} days in “${z}”`,
    sideNow: (above, n) => `${n} days ${above ? "above" : "below"} SMA200`,
    crosses: n => `${n} SMA200 cross${n === 1 ? "" : "es"} in range`,
    shareOfDays: "% of days",
    latest: "Latest",
    percentile: (v, p, m) => `Latest ${v} is above ${p}% of days in range · median ${m}`,
    shape: (s, k) => `skewness ${s} · excess kurtosis ${k}`,
    binTip: (a, b, p, n) => `${a} to ${b}<br><b>${p}</b> of days · ${n.toLocaleString()} days`,
    monthAvg: "Average",
    boxTip: s => `High ${s[4]}<br>Upper quartile ${s[3]}<br>Median <b>${s[2]}</b><br>Lower quartile ${s[1]}<br>Low ${s[0]}`,
    tableInfo: (shown, n) => shown < n ? `Showing the latest ${shown} of ${n.toLocaleString()} rows in range; the CSV has all of them.` : `${n.toLocaleString()} rows in range.`,
    cols: ["Date", "Close", "SMA200 of ln", "ln deviation", "SMA200", "% deviation", "Zone"],
    months: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
    whyStats: "Selected range",
    whyRows: ["Low", "High", "Mean", "Median", "High ÷ |Low|", "Skewness", "Excess kurtosis"],
    updated: g => `Updated ${g}`,
    clear: "Clear custom range",
    loadError: "Could not load data.",
  };

  // Rows: [date, close, ln_sma200, ln_dev, sma200, pct_dev, ms]
  // (ln_sma200 = exp of the SMA200 of ln close; ms = local-midnight timestamp for the time axis)
  let ROWS = [];
  let META = {};
  let VIEW_YEARS = []; // years currently drawn in the box plot
  const state = { range: DEFAULT_RANGE, lastPreset: DEFAULT_RANGE, mode: "pct" };
  const charts = {};
  let lastTap = { key: null, t: 0 };

  const $ = id => document.getElementById(id);
  const t = (k, ...a) => (typeof STR[k] === "function" ? STR[k](...a) : STR[k]);
  const M = () => MODES[state.mode];
  const dev = r => r[M().col];
  const sma = r => r[M().smaCol];

  // ---------- formatting ----------
  const lvl = v => v.toFixed(2);
  const pad = n => String(n).padStart(2, "0");
  const msToIso = ms => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  const isoToMs = s => new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)).getTime();

  const bandOfLn = v => {
    for (let i = BANDS_LN.length - 1; i >= 0; i--) if (v >= BANDS_LN[i][0]) return i;
    return 0;
  };
  const bandOf = v => bandOfLn(M().toLn(v)); // v in the current mode's units
  const bandOfRow = r => bandOf(dev(r));
  const bandsInMode = () => BANDS_LN.map(([a, b]) => [M().fromLn(a), M().fromLn(b)]);
  const bandRange = i => {
    const [a, b] = bandsInMode()[i], f = M().axis;
    return a === -Infinity ? `< ${f(b)}` : b === Infinity ? `≥ ${f(a)}` : `${f(a)} to ${f(b)}`;
  };
  const bandName = i => STR.bands[i];

  // ---------- theme ----------
  function theme() {
    const s = getComputedStyle(document.documentElement);
    const g = n => s.getPropertyValue(n).trim();
    return {
      text: g("--text"), muted: g("--muted"), grid: g("--grid"), axis: g("--axis"),
      card: g("--card"), border: g("--border"), accent: g("--accent"),
      close: g("--s-close"), sma: g("--s-sma"),
      z: [0, 1, 2, 3, 4].map(i => g("--z" + i)),
      alpha: parseFloat(g("--band-alpha")) || 0.14,
    };
  }

  function rgba(hex, a) {
    const h = hex.replace("#", "");
    const n = parseInt(h.length === 3 ? h.replace(/./g, c => c + c) : h, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  // Dark or light ink for text drawn on a filled cell.
  function inkOn(hex) {
    const n = parseInt(hex.replace("#", ""), 16);
    const lin = c => {
      c /= 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
    return L > 0.2 ? "#0b0b0b" : "#ffffff";
  }

  const dot = c => `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${c};margin-right:6px"></span>`;

  function baseTooltip(th) {
    return {
      backgroundColor: th.card,
      borderColor: th.border,
      textStyle: { color: th.text, fontSize: 12 },
      extraCssText: "box-shadow:0 4px 16px rgba(0,0,0,.14);border-radius:4px;",
    };
  }

  function axisStyle(th) {
    return {
      axisLine: { lineStyle: { color: th.axis } },
      axisTick: { show: false },
      axisLabel: { color: th.muted, fontFamily: MONO, fontSize: 11 },
      splitLine: { lineStyle: { color: th.grid } },
      nameTextStyle: { color: th.muted, fontSize: 11, align: "left" },
    };
  }

  // Shaded zone backgrounds clipped to [lo, hi] along the given axis ("xAxis" or "yAxis").
  function bandAreas(th, lo, hi, axisKey, alpha) {
    return bandsInMode().map(([a, b], i) => {
      const v0 = Math.max(a, lo), v1 = Math.min(b, hi);
      return v0 < v1 ? [{ [axisKey]: v0, itemStyle: { color: rgba(th.z[i], alpha) } }, { [axisKey]: v1 }] : null;
    }).filter(Boolean);
  }

  // Round an axis extent outwards to the mode's step, keeping a little room around 0.
  function extent(lo, hi) {
    const { step, pad: p } = M();
    return [Math.floor(Math.min(lo, -p) / step) * step, Math.ceil(Math.max(hi, p) / step) * step];
  }

  const getChart = id => charts[id] || (charts[id] = echarts.init($(id), null, { renderer: "canvas" }));

  // ---------- data ----------
  function lowerBound(date) {
    let lo = 0, hi = ROWS.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ROWS[mid][0] < date) lo = mid + 1; else hi = mid;
    }
    return lo;
  }
  const upperBound = date => lowerBound(date + "~"); // "~" sorts after any date suffix

  function quantile(sorted, p) {
    const pos = (sorted.length - 1) * p;
    const lo = Math.floor(pos), hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }

  // Mean, skewness and excess kurtosis as population moments; skew and kurtosis are 0 for a normal distribution.
  function moments(v) {
    const n = v.length, mean = v.reduce((a, b) => a + b, 0) / n;
    let m2 = 0, m3 = 0, m4 = 0;
    for (const x of v) {
      const d = x - mean, d2 = d * d;
      m2 += d2; m3 += d2 * d; m4 += d2 * d2;
    }
    m2 /= n; m3 /= n; m4 /= n;
    return { mean, skew: m3 / Math.pow(m2, 1.5), kurt: m4 / (m2 * m2) - 3 };
  }
  const moment = x => (Number.isFinite(x) ? num(x, 2) : "–");

  // Selected range as row indices [start, end).
  function sliceRange() {
    const r = state.range;
    if (typeof r === "object") return [lowerBound(r.from), upperBound(r.to)];
    const d = new Date(isoToMs(ROWS[ROWS.length - 1][0]));
    d.setMonth(d.getMonth() - RANGE_MONTHS[r]);
    return [lowerBound(msToIso(d.getTime())), ROWS.length];
  }

  // ---------- range + hash ----------
  function readHash() {
    const h = decodeURIComponent(location.hash.slice(1)).toLowerCase();
    if (h === "all" || h === "max") return "30y";
    if (RANGE_KEYS.includes(h)) return h;
    const m = h.match(/^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/);
    return m && m[1] < m[2] ? { from: m[1], to: m[2] } : null;
  }

  function writeHash() {
    const r = state.range;
    history.replaceState(null, "", "#" + (typeof r === "object" ? `${r.from}..${r.to}` : r));
  }

  function setRange(r) {
    if (typeof r === "object") {
      const s = lowerBound(r.from), e = upperBound(r.to);
      if (e - s < 2) return;
      r = { from: ROWS[s][0], to: ROWS[e - 1][0] };
    } else {
      state.lastPreset = r;
    }
    state.range = r;
    writeHash();
    render();
  }

  function zoomToDates(from, to, key) {
    if (matchMedia("(hover: none)").matches) {
      // Touch: first tap shows the tooltip, a second tap on the same cell zooms.
      const now = Date.now();
      if (lastTap.key !== key || now - lastTap.t > 4000) {
        lastTap = { key, t: now };
        return;
      }
      lastTap = { key: null, t: 0 };
    }
    setRange({ from, to });
  }

  function applyMode(m) {
    state.mode = MODES[m] ? m : "pct";
    document.querySelectorAll("#modeSeg button").forEach(b =>
      b.setAttribute("aria-pressed", String(b.dataset.mode === state.mode)));
  }

  // ---------- render ----------
  function render() {
    if (!ROWS.length) return;
    const th = theme();
    const [s, e] = sliceRange();
    renderMeta(s, e);
    renderRanges();
    renderSummary(th, s, e);
    renderMain(th, s, e);
    renderZones(th, s, e);
    renderDist(th, s, e);
    const agg = aggregate(s, e);
    renderHeat(th, s, e, agg);
    renderYears(th, agg);
    renderWhy(s, e);
    if ($("tableWrap").open) renderTable(s, e);
  }

  function renderMeta(s, e) {
    const g = (META.generated_at || "").replace("T", " ").replace(/:\d\dZ$/, " UTC");
    $("asof").textContent = t("asOf", ROWS[s][0], ROWS[e - 1][0]);
    $("updated").textContent = t("updated", g);
  }

  function renderRanges() {
    const r = state.range;
    let html = `<span class="seg">` +
      RANGE_KEYS.map(k => `<button type="button" data-k="${k}" aria-pressed="${r === k}">${RANGE_LABELS[k]}</button>`).join("") +
      `</span>`;
    if (typeof r === "object") {
      html += `<span class="chip">${r.from} → ${r.to}<button type="button" data-clear aria-label="${t("clear")}">✕</button></span>`;
    }
    $("ranges").innerHTML = html;
  }

  // One panel: stats for the selected range, then the latest reading (always the newest close).
  function renderSummary(th, s, e) {
    let sum = 0, hi = s, lo = s;
    for (let i = s; i < e; i++) {
      sum += dev(ROWS[i]);
      if (dev(ROWS[i]) > dev(ROWS[hi])) hi = i;
      if (dev(ROWS[i]) < dev(ROWS[lo])) lo = i;
    }
    const n = e - s;
    const r = ROWS[ROWS.length - 1];
    const b = bandOfRow(r);
    const f = M().fmt;
    const cell = (k, v, d, cls = "") => `<div class="${cls}"><div class="k">${k}</div><div class="v">${v}</div><div class="d">${d}</div></div>`;
    $("summary").innerHTML =
      cell(t("avg"), f(sum / n), t("tradingDays", n)) +
      cell(t("high"), f(dev(ROWS[hi])), `${ROWS[hi][0]} · VIX ${lvl(ROWS[hi][1])}`) +
      cell(t("low"), f(dev(ROWS[lo])), `${ROWS[lo][0]} · VIX ${lvl(ROWS[lo][1])}`) +
      cell(`${t("latestReading")}: VIX ${lvl(r[1])}`, f(dev(r), state.mode === "ln" ? 3 : 2),
        `<div class="badge"><span class="swatch" style="background:${th.z[b]}"></span>${bandName(b)}</div>` +
        // Spelled out in the mode's own units so the parts add up to the headline number.
        (state.mode === "ln"
          ? `ln VIX ${MODES.ln.levelFmt(Math.log(r[1]))} − ${M().smaName} ${MODES.ln.levelFmt(Math.log(sma(r)))}`
          : `${M().smaName}: ${lvl(sma(r))} · ${(r[1] / sma(r)).toFixed(2)}×`), "hero");
  }

  function renderMain(th, s, e) {
    const S = ROWS.slice(s, e);
    const ch = getChart("chart");
    let lo = Infinity, hi = -Infinity;
    for (const r of S) {
      if (dev(r) < lo) lo = dev(r);
      if (dev(r) > hi) hi = dev(r);
    }
    [lo, hi] = extent(lo, hi);
    const ax = axisStyle(th);
    const xMin = S[0][6], xMax = S[S.length - 1][6];
    const { level, levelFmt, levelName, smaName } = M();
    $("closeLegend").textContent = levelName;
    $("smaLegend").textContent = smaName;
    const fine = matchMedia("(pointer: fine)").matches;
    const lnMode = state.mode === "ln";

    ch.setOption({
      animation: false,
      textStyle: { fontFamily: getComputedStyle(document.body).fontFamily },
      axisPointer: { link: [{ xAxisIndex: "all" }], lineStyle: { color: th.muted }, label: { show: false } },
      tooltip: {
        ...baseTooltip(th),
        trigger: "axis",
        formatter: ps => {
          const r = S[ps[0].dataIndex];
          if (!r) return "";
          const b = bandOfRow(r);
          // ln view: the chart's own units, with VIX points alongside for reference.
          const pts = v => (lnMode ? ` <span style="opacity:.7">· ${lvl(v)}</span>` : "");
          return `<b>${r[0]}</b><br>${dot(th.close)}${levelName} <b>${levelFmt(level(r[1]))}</b>${pts(r[1])}<br>` +
            `${dot(th.sma)}${smaName} <b>${levelFmt(level(sma(r)))}</b>${pts(sma(r))}<br>` +
            `${dot(th.z[b])}${t("deviation")} <b>${M().fmt(dev(r), state.mode === "ln" ? 3 : 1)}</b> · ${bandName(b)}`;
        },
      },
      grid: [
        { left: 64, right: 24, top: 28, height: "48%" },
        { left: 64, right: 24, top: "64%", bottom: 28 },
      ],
      xAxis: [
        { type: "time", gridIndex: 0, min: xMin, max: xMax, ...ax, axisLabel: { show: false }, splitLine: { show: false } },
        { type: "time", gridIndex: 1, min: xMin, max: xMax, ...ax, splitLine: { show: false } },
      ],
      yAxis: [
        {
          // Follows the ln | % switch: ln VIX and SMA200(ln VIX) on a linear axis (a step of
          // 0.69 is a doubling), or the raw VIX and its plain SMA200.
          type: "value", gridIndex: 0, scale: true, name: levelName, ...ax,
          min: v => (lnMode ? Math.floor((v.min - 0.05) * 4) / 4 : Math.max(0, Math.floor(v.min * 0.9))),
          max: v => (lnMode ? Math.ceil((v.max + 0.05) * 4) / 4 : Math.ceil(v.max * 1.04)),
          axisLabel: { ...ax.axisLabel, showMinLabel: false, showMaxLabel: false, formatter: v => (lnMode ? String(+v.toFixed(2)) : String(Math.round(v))) },
        },
        {
          type: "value", gridIndex: 1, min: lo, max: hi, name: M().formula, ...ax,
          axisLabel: { ...ax.axisLabel, showMinLabel: false, showMaxLabel: false, formatter: M().axis },
        },
      ],
      brush: {
        xAxisIndex: "all", brushLink: "all", brushType: "lineX", brushMode: "single",
        transformable: false, throttleType: "debounce", throttleDelay: 0, removeOnClick: true,
        brushStyle: { color: rgba(th.accent, 0.12), borderColor: rgba(th.accent, 0.6), borderWidth: 1 },
        outOfBrush: { colorAlpha: 1 },
      },
      toolbox: { show: false, feature: { brush: { type: ["lineX"] } } },
      series: [
        {
          name: levelName, type: "line", xAxisIndex: 0, yAxisIndex: 0, showSymbol: false,
          data: S.map(r => [r[6], level(r[1])]), lineStyle: { width: 1.5, color: th.close }, itemStyle: { color: th.close },
        },
        {
          name: smaName, type: "line", xAxisIndex: 0, yAxisIndex: 0, showSymbol: false,
          data: S.map(r => [r[6], level(sma(r))]), lineStyle: { width: 2, color: th.sma }, itemStyle: { color: th.sma },
        },
        {
          name: t("deviation"), type: "line", xAxisIndex: 1, yAxisIndex: 1, showSymbol: false,
          data: S.map(r => [r[6], dev(r)]), lineStyle: { width: 1.5, color: th.close }, itemStyle: { color: th.close },
          markArea: { silent: true, data: bandAreas(th, lo, hi, "yAxis", th.alpha) },
          markLine: {
            silent: true, symbol: "none", label: { show: false },
            lineStyle: { color: th.muted, type: "solid", width: 1 }, data: [{ yAxis: 0 }],
          },
        },
      ],
    }, true);

    if (fine) ch.dispatchAction({ type: "takeGlobalCursor", key: "brush", brushOption: { brushType: "lineX", brushMode: "single" } });
  }

  function onBrushEnd(p) {
    const area = p.areas && p.areas[0];
    if (!area) return;
    const cr = Array.isArray(area.coordRange[0]) ? area.coordRange[0] : area.coordRange;
    charts.chart.dispatchAction({ type: "brush", areas: [] });
    const from = msToIso(Math.min(cr[0], cr[1])), to = msToIso(Math.max(cr[0], cr[1]));
    if (upperBound(to) - lowerBound(from) >= 5) setRange({ from, to });
  }

  function renderZones(th, s, e) {
    const n = e - s;
    const counts = [0, 0, 0, 0, 0], longest = [0, 0, 0, 0, 0];
    let run = 0, prev = -1, crosses = 0;
    for (let i = s; i < e; i++) {
      const b = bandOfRow(ROWS[i]);
      counts[b]++;
      run = b === prev ? run + 1 : 1;
      prev = b;
      if (run > longest[b]) longest[b] = run;
      if (i > s && (dev(ROWS[i]) >= 0) !== (dev(ROWS[i - 1]) >= 0)) crosses++;
    }
    const peak = Math.max(...counts);
    const hints = t("bandHints");
    $("zones").innerHTML = [4, 3, 2, 1, 0].map(i =>
      `<div class="zone">` +
        `<div class="name"><span class="swatch" style="background:${th.z[i]}"></span>${bandName(i)}${hints[i] ? ` <small>${hints[i]}</small>` : ""}</div>` +
        `<div class="pct">${((counts[i] / n) * 100).toFixed(1)}%</div>` +
        `<div class="bar"><div style="width:${peak ? (counts[i] / peak) * 100 : 0}%;background:${th.z[i]}"></div></div>` +
        `<div class="sub2">${bandRange(i)} · ${t("days", counts[i])} · ${t("longest", longest[i])}</div>` +
      `</div>`).join("");

    // Current runs count back through the full history, not just the slice.
    const endB = bandOfRow(ROWS[e - 1]), endAbove = dev(ROWS[e - 1]) >= 0;
    let zoneRun = 0, sideRun = 0;
    for (let i = e - 1; i >= 0 && bandOfRow(ROWS[i]) === endB; i--) zoneRun++;
    for (let i = e - 1; i >= 0 && (dev(ROWS[i]) >= 0) === endAbove; i--) sideRun++;
    const atLatest = e === ROWS.length;
    $("zonesNote").textContent = [
      atLatest ? t("runNow", bandName(endB), zoneRun) : t("runEnded", bandName(endB), zoneRun),
      atLatest ? t("sideNow", endAbove, sideRun) : "",
      t("crosses", crosses),
    ].filter(Boolean).join(" · ");
  }

  function renderDist(th, s, e) {
    const devs = [];
    for (let i = s; i < e; i++) devs.push(dev(ROWS[i]));
    const n = devs.length;
    const BIN = M().bin;
    // Work in whole bins to keep edges exact (0.05 steps drift in floating point).
    const b0 = Math.floor(Math.min(...devs) / BIN);
    let b1 = Math.ceil(Math.max(...devs) / BIN);
    if (b1 <= b0) b1 = b0 + 1;
    const k = b1 - b0;
    const lo = b0 * BIN, hi = b1 * BIN;
    const counts = new Array(k).fill(0);
    for (const v of devs) counts[Math.max(0, Math.min(k - 1, Math.floor(v / BIN + 1e-9) - b0))]++;
    const data = counts.map((c, i) => {
      const x0 = +((b0 + i) * BIN).toFixed(4), x1 = +((b0 + i + 1) * BIN).toFixed(4);
      return [x0, x1, (c / n) * 100, bandOf((x0 + x1) / 2), c];
    });
    const latest = devs[n - 1];
    const ax = axisStyle(th);
    const f = M().fmt, binD = state.mode === "ln" ? 2 : 0;

    getChart("dist").setOption({
      animation: false,
      tooltip: {
        ...baseTooltip(th), trigger: "item",
        formatter: p => t("binTip", f(p.data[0], binD), f(p.data[1], binD), p.data[2].toFixed(1) + "%", p.data[4]),
      },
      grid: { left: 48, right: 16, top: 36, bottom: 28 },
      xAxis: { type: "value", min: lo, max: hi, ...ax, splitLine: { show: false }, axisLabel: { ...ax.axisLabel, showMinLabel: false, showMaxLabel: false, formatter: M().axis } },
      yAxis: { type: "value", name: t("shareOfDays"), ...ax, axisLabel: { ...ax.axisLabel, formatter: v => v + "%" } },
      series: [{
        type: "custom",
        encode: { x: [0, 1], y: 2 },
        data,
        renderItem: (params, api) => {
          const a = api.coord([api.value(0), api.value(2)]);
          const b = api.coord([api.value(1), 0]);
          return {
            type: "rect",
            shape: { x: a[0] + 1, y: a[1], width: Math.max(1, b[0] - a[0] - 2), height: Math.max(0, b[1] - a[1]), r: [3, 3, 0, 0] },
            style: { fill: th.z[api.value(3)] },
          };
        },
        markArea: { silent: true, data: bandAreas(th, lo, hi, "xAxis", th.alpha * 0.6) },
        markLine: {
          silent: true, symbol: "none",
          lineStyle: { color: th.text, type: "solid", width: 1 },
          label: { color: th.text, fontFamily: MONO, fontSize: 11, formatter: `${t("latest")} ${f(latest)}` },
          data: [{ xAxis: latest }],
        },
      }],
    }, true);

    const below = devs.filter(v => v < latest).length;
    const sorted = devs.slice().sort((a, b) => a - b);
    const { skew, kurt } = moments(devs);
    $("distNote").textContent = t("percentile", f(latest), Math.round((below / n) * 100), f(quantile(sorted, 0.5))) +
      " · " + t("shape", moment(skew), moment(kurt));
  }

  // Monthly and yearly aggregates over the selected slice only.
  function aggregate(s, e) {
    const months = new Map(); // "YYYY-MM" -> {sum, n}
    const byYear = new Map();
    for (let i = s; i < e; i++) {
      const r = ROWS[i], v = dev(r);
      const key = r[0].slice(0, 7);
      let m = months.get(key);
      if (!m) months.set(key, (m = { sum: 0, n: 0 }));
      m.sum += v;
      m.n++;
      const y = +r[0].slice(0, 4);
      if (!byYear.has(y)) byYear.set(y, []);
      byYear.get(y).push(v);
    }
    const years = [...byYear.entries()]
      .filter(([, vals]) => vals.length >= MIN_YEAR_DAYS)
      .map(([year, vals]) => {
        vals.sort((a, b) => a - b);
        return { year, n: vals.length, stats: [vals[0], quantile(vals, 0.25), quantile(vals, 0.5), quantile(vals, 0.75), vals[vals.length - 1]] };
      });
    return { months, years };
  }

  function renderHeat(th, s, e, agg) {
    const years = [];
    for (let y = +ROWS[s][0].slice(0, 4); y <= +ROWS[e - 1][0].slice(0, 4); y++) years.push(String(y));
    $("heat").style.height = years.length * 26 + 44 + "px";
    const ch = getChart("heat");
    ch.resize();
    const data = [];
    for (const [key, m] of agg.months) {
      const v = m.sum / m.n;
      data.push([+key.slice(5, 7) - 1, years.indexOf(key.slice(0, 4)), v, bandOf(v), key, m.n]);
    }
    const ax = axisStyle(th);
    const monthsL = t("months");
    const { cell, cellW, fmt } = M();

    ch.setOption({
      animation: false,
      tooltip: {
        ...baseTooltip(th), trigger: "item",
        formatter: p => {
          const [mo, , v, b, key, n] = p.data;
          return `<b>${key.slice(0, 4)} ${monthsL[mo]}</b><br>${dot(th.z[b])}${t("monthAvg")} <b>${fmt(v)}</b> · ${bandName(b)}<br>${t("days", n)}`;
        },
      },
      grid: { left: 48, right: 8, top: 8, bottom: 28 },
      xAxis: { type: "category", data: monthsL, ...ax, axisLine: { show: false }, splitLine: { show: false } },
      yAxis: { type: "category", data: years, ...ax, axisLine: { show: false }, splitLine: { show: false } },
      series: [{
        type: "custom",
        encode: { x: 0, y: 1 },
        data,
        renderItem: (params, api) => {
          const c = api.coord([api.value(0), api.value(1)]);
          const size = api.size([1, 1]);
          const w = size[0] - 3, h = size[1] - 3;
          const fill = th.z[api.value(3)];
          const children = [{
            type: "rect",
            shape: { x: c[0] - w / 2, y: c[1] - h / 2, width: w, height: h, r: 3 },
            style: { fill },
          }];
          if (w >= cellW) {
            children.push({
              type: "text",
              style: {
                text: cell(api.value(2)), x: c[0], y: c[1],
                align: "center", verticalAlign: "middle",
                fill: inkOn(fill), font: `600 11px ${MONO}`,
              },
            });
          }
          return { type: "group", children };
        },
      }],
    }, true);
  }

  function renderYears(th, agg) {
    const years = (VIEW_YEARS = agg.years);
    let lo = Infinity, hi = -Infinity;
    for (const y of years) {
      lo = Math.min(lo, y.stats[0]);
      hi = Math.max(hi, y.stats[4]);
    }
    [lo, hi] = extent(lo, hi);
    const ax = axisStyle(th);
    const f = M().fmt;

    getChart("years").setOption({
      animation: false,
      tooltip: {
        ...baseTooltip(th), trigger: "item",
        formatter: p => {
          const y = years[p.dataIndex];
          return `<b>${y.year}</b> · ${t("days", y.n)}<br>${t("boxTip", y.stats.map(v => f(v)))}`;
        },
      },
      grid: { left: 52, right: 16, top: 16, bottom: 28 },
      xAxis: { type: "category", data: years.map(y => String(y.year)), ...ax, splitLine: { show: false } },
      yAxis: { type: "value", min: lo, max: hi, ...ax, axisLabel: { ...ax.axisLabel, formatter: M().axis } },
      series: [{
        type: "boxplot",
        boxWidth: [8, 90],
        itemStyle: { color: rgba(th.accent, 0.3), borderColor: th.accent, borderWidth: 1.5 },
        data: years.map(y => y.stats),
        markArea: { silent: true, data: bandAreas(th, lo, hi, "yAxis", th.alpha) },
        markLine: {
          silent: true, symbol: "none", label: { show: false },
          lineStyle: { color: th.muted, type: "solid", width: 1 }, data: [{ yAxis: 0 }],
        },
      }],
    }, true);
  }

  function onYearClick(p) {
    const y = VIEW_YEARS[p.dataIndex];
    if (y) zoomToDates(`${y.year}-01-01`, `${y.year}-12-31`, "y" + y.year);
  }

  // Side-by-side stats for both measures over the selected range: the % column shows the skew.
  function renderWhy(s, e) {
    const stats = col => {
      const v = [];
      for (let i = s; i < e; i++) v.push(ROWS[i][col]);
      v.sort((a, b) => a - b);
      const lo = v[0], hi = v[v.length - 1], m = moments(v);
      return [lo, hi, m.mean, quantile(v, 0.5), lo < 0 ? hi / -lo : NaN, m.skew, m.kurt];
    };
    const L = stats(3), P = stats(5);
    const ratio = x => (Number.isFinite(x) ? x.toFixed(1) + "×" : "–");
    const fmts = i => (i < 4 ? [MODES.ln.fmt, MODES.pct.fmt] : i === 4 ? [ratio, ratio] : [moment, moment]);
    const rows = t("whyRows").map((name, i) => {
      const [fl, fp] = fmts(i);
      return `<tr><td>${name}</td><td>${fl(L[i])}</td><td>${fp(P[i])}</td></tr>`;
    }).join("");
    $("whyStats").innerHTML =
      `<caption>${t("whyStats")}: ${ROWS[s][0]} → ${ROWS[e - 1][0]}</caption>` +
      `<thead><tr><th></th><th>ln</th><th>%</th></tr></thead><tbody>${rows}</tbody>`;
  }

  function renderTable(s, e) {
    const cols = t("cols");
    const shown = Math.min(TABLE_LIMIT, e - s);
    let html = `<thead><tr>${cols.map(c => `<th>${c}</th>`).join("")}</tr></thead><tbody>`;
    for (let i = e - 1; i >= e - shown; i--) {
      const r = ROWS[i];
      html += `<tr><td>${r[0]}</td><td>${lvl(r[1])}</td><td>${lvl(r[2])}</td><td>${MODES.ln.fmt(r[3], 4)}</td>` +
        `<td>${lvl(r[4])}</td><td>${MODES.pct.fmt(r[5], 2)}</td><td>${bandName(bandOfRow(r))}</td></tr>`;
    }
    $("table").innerHTML = html + "</tbody>";
    $("tableInfo").textContent = t("tableInfo", shown, e - s);
  }

  function downloadCsv(ev) {
    ev.preventDefault();
    const [s, e] = sliceRange();
    const lines = ["date,close,ln_sma200,ln_dev,sma200,pct_dev,zone"];
    for (let i = s; i < e; i++) {
      const r = ROWS[i];
      lines.push(`${r[0]},${r[1]},${r[2]},${r[3]},${r[4]},${r[5]},${bandName(bandOfRow(r))}`);
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([lines.join("\n") + "\n"], { type: "text/csv" }));
    a.download = `vix-sma200_${ROWS[s][0]}_${ROWS[e - 1][0]}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---------- wiring ----------
  function bind() {
    $("ranges").addEventListener("click", ev => {
      const btn = ev.target.closest("button");
      if (!btn) return;
      if (btn.hasAttribute("data-clear")) setRange(state.lastPreset);
      else if (btn.dataset.k) setRange(btn.dataset.k);
    });
    // % is always the default on load; ln is there to compare against.
    $("modeSeg").addEventListener("click", ev => {
      const btn = ev.target.closest("button");
      if (!btn || btn.dataset.mode === state.mode) return;
      applyMode(btn.dataset.mode);
      render();
    });
    // "Why ln?" scrolls to the explainer without replacing the range in the hash.
    document.querySelector("[data-why]").addEventListener("click", ev => {
      ev.preventDefault();
      $("why").scrollIntoView({ behavior: "smooth" });
    });
    $("tableWrap").addEventListener("toggle", () => {
      if ($("tableWrap").open) renderTable(...sliceRange());
    });
    $("csv").addEventListener("click", downloadCsv);
    document.addEventListener("keydown", ev => {
      if (ev.key === "Escape" && typeof state.range === "object") setRange(state.lastPreset);
    });
    window.addEventListener("hashchange", () => {
      const r = readHash();
      if (r) setRange(r);
    });
    let resizeTimer;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => Object.values(charts).forEach(c => c.resize()), 100);
    });
    matchMedia("(prefers-color-scheme: light)").addEventListener("change", render);

    getChart("chart").on("brushEnd", onBrushEnd);
    getChart("years").on("click", onYearClick);
  }

  // The vendored copy normally defines `echarts` before this script runs; fall back to the CDN if it didn't load.
  function ensureEcharts() {
    if (window.echarts) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://cdn.jsdelivr.net/npm/echarts@5.5.1/dist/echarts.min.js";
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  async function init() {
    applyMode("pct");
    try {
      await ensureEcharts();
      const res = await fetch("data/vix-sma200.json", { cache: "no-cache" });
      if (!res.ok) throw new Error(res.status);
      const json = await res.json();
      META = json;
      ROWS = json.data.map(r => [r[0], r[1], r[2], r[3], r[4], r[5], isoToMs(r[0])]);
      // Nothing older than 30 years is shown, custom ranges included. The file keeps the
      // full history because the SMA200 at the start of the window needs the 200 days before it.
      const d = new Date(ROWS[ROWS.length - 1][6]);
      d.setMonth(d.getMonth() - MAX_MONTHS);
      ROWS = ROWS.slice(lowerBound(msToIso(d.getTime())));
    } catch (err) {
      console.error(err);
      $("summary").textContent = t("loadError");
      return;
    }
    const r = readHash();
    if (r) {
      if (typeof r === "string") state.lastPreset = r;
      state.range = r;
    }
    bind();
    setRange(state.range);
  }

  init();
})();
