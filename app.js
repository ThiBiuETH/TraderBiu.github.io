"use strict";

const HOSTS = [
  "https://data-api.binance.vision",
  "https://api.binance.com",
  "https://api1.binance.com",
  "https://api2.binance.com"
];

const TFS = [
  { label: "15分钟", interval: "15m", w: 0.1, ms: 15 * 60 * 1000 },
  { label: "1小时", interval: "1h", w: 0.15, ms: 60 * 60 * 1000 },
  { label: "4小时", interval: "4h", w: 0.25, ms: 4 * 60 * 60 * 1000 },
  { label: "日线", interval: "1d", w: 0.3, ms: 24 * 60 * 60 * 1000 },
  { label: "周线", interval: "1w", w: 0.2, ms: 7 * 24 * 60 * 60 * 1000 }
];

const DMI_PERIOD = 14;
const KLINE_LIMIT = 100;
const CHART_KLINE_LIMIT = 240;
const MIN_VISIBLE_BARS = 24;
const CHART_PAD = { left: 54, right: 16, top: 18, bottom: 32 };
const CONCURRENCY = 28;
const PRICE_POLL_MS = 15000;
const SECTORS = window.SECTORS || {};
const LOGO_CDN = symbol => `https://cdn.jsdelivr.net/gh/vadimmalykhin/binance-icons/crypto/${symbol.toLowerCase()}.svg`;
const INDICATORS = [
  { key: "ma20", label: "MA20", type: "ma", period: 20, color: "#123f7c" },
  { key: "ema20", label: "EMA20", type: "ema", period: 20, color: "#58b7ff" },
  { key: "ma60", label: "MA60", type: "ma", period: 60, color: "#a87500" },
  { key: "ema60", label: "EMA60", type: "ema", period: 60, color: "#ffd13b" },
  { key: "ma120", label: "MA120", type: "ma", period: 120, color: "#9d1f2e" },
  { key: "ema120", label: "EMA120", type: "ema", period: 120, color: "#ff8a8a" }
];

const SECTOR_LABELS = {
  "AI": "AI",
  "BNB Chain": "BNB Chain",
  "DEFI": "DeFi",
  "FAN TOKENS": "粉丝代币",
  "GAMING": "游戏",
  "INFRASTRUCTURE": "基础设施",
  "L1//L2": "公链 / L2",
  "LAUNCHPAD": "Launchpad",
  "LAUNCHPOOL": "Launchpool",
  "LIQUID STAKING": "流动性质�?,
  "MEGADROP": "Megadrop",
  "MEME": "Meme",
  "METAVERSE": "元宇�?,
  "NFT": "NFT",
  "PAYMENTS": "支付",
  "POLKADOT": "Polkadot",
  "POW": "PoW",
  "RWA": "RWA",
  "SEED": "Seed",
  "Solana": "Solana",
  "STORAGE": "存储",
  "YZI": "YZI"
};

const BIAS_LABELS = {
  bull: ["is-bull", "多头"],
  bear: ["is-bear", "空头"],
  neut: ["is-neut", "中�?],
  wait: ["is-wait", "等待"]
};

const BIAS_RANK = { bull: 2, neut: 1, wait: 1, bear: 0 };
const CHART_INTERVAL_LABELS = Object.fromEntries(TFS.map(tf => [tf.interval, tf.label]));

let hostIdx = 0;
let coins = [];
let sortKey = "score";
let sortDir = -1;
let filter = "all";
let query = "";
let sectorFilter = "all";
let scanning = false;
let priceTimer = null;
let activeChartDrag = null;

const $ = id => document.getElementById(id);

async function api(path) {
  for (let i = 0; i < HOSTS.length; i += 1) {
    const host = HOSTS[(hostIdx + i) % HOSTS.length];
    try {
      const response = await fetch(host + path);
      if (response.ok) {
        hostIdx = (hostIdx + i) % HOSTS.length;
        return response.json();
      }
    } catch (error) {
      // Try the next Binance data host.
    }
  }
  throw new Error("all hosts failed");
}

function sectorName(tag) {
  return SECTOR_LABELS[tag] || tag;
}

function displaySectors(tags) {
  return tags.map(sectorName);
}

function fmtPrice(price) {
  if (!Number.isFinite(price)) return "--";
  if (price >= 1000) return price.toLocaleString("zh", { maximumFractionDigits: 2 });
  if (price >= 1) return price.toLocaleString("zh", { maximumFractionDigits: 4 });
  if (price >= 0.01) return price.toFixed(5);
  return price.toPrecision(4);
}

function fmtCompact(value) {
  if (!Number.isFinite(value)) return "--";
  return Intl.NumberFormat("zh", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

function averageFinite(values) {
  const clean = values.filter(value => Number.isFinite(value));
  return clean.length ? clean.reduce((sum, value) => sum + value, 0) / clean.length : null;
}

function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "--";
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  const week = 7 * day;

  if (ms < hour) return `${Math.max(1, Math.round(ms / minute))}分钟`;
  if (ms < day) {
    const hours = ms / hour;
    return `${hours < 10 ? Number(hours.toFixed(hours < 2 ? 1 : 0)) : Math.round(hours)}小时`;
  }
  if (ms < week) {
    const days = ms / day;
    return `${days < 3 ? Number(days.toFixed(days < 2 ? 1 : 0)) : Math.round(days)}天`;
  }
  const weeks = ms / week;
  return `${weeks < 4 ? Number(weeks.toFixed(weeks < 2 ? 1 : 0)) : Math.round(weeks)}周`;
}

function setConnection(state, message) {
  const dot = $("connDot");
  dot.className = "status-dot";
  if (state === "ok") dot.classList.add("is-live");
  if (state === "err") dot.classList.add("is-error");
  $("connTxt").textContent = message;
}

function setScanProgress(done, total) {
  const pct = total ? (100 * done / total) : 0;
  $("scanFill").style.width = `${pct.toFixed(1)}%`;
}

function dmi(klines, period) {
  const n = klines.length;
  if (n < period * 3) return null;

  const highs = [];
  const lows = [];
  const closes = [];
  const volumes = [];
  for (const kline of klines) {
    highs.push(Number(kline[2]));
    lows.push(Number(kline[3]));
    closes.push(Number(kline[4]));
    volumes.push(Number(kline[5]));
  }

  let trSum = 0;
  let plusSum = 0;
  let minusSum = 0;
  let adx = null;
  let dxSum = 0;
  let dxCount = 0;
  const trueRanges = [];
  const records = [];

  for (let i = 1; i < n; i += 1) {
    const trueRange = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1])
    );
    trueRanges.push(trueRange);
    const upMove = highs[i] - highs[i - 1];
    const downMove = lows[i - 1] - lows[i];
    const plusDm = upMove > downMove && upMove > 0 ? upMove : 0;
    const minusDm = downMove > upMove && downMove > 0 ? downMove : 0;

    if (i <= period) {
      trSum += trueRange;
      plusSum += plusDm;
      minusSum += minusDm;
      if (i < period) continue;
    } else {
      trSum = trSum - trSum / period + trueRange;
      plusSum = plusSum - plusSum / period + plusDm;
      minusSum = minusSum - minusSum / period + minusDm;
    }

    const plusDi = trSum ? 100 * plusSum / trSum : 0;
    const minusDi = trSum ? 100 * minusSum / trSum : 0;
    const dx = plusDi + minusDi ? 100 * Math.abs(plusDi - minusDi) / (plusDi + minusDi) : 0;

    if (dxCount < period) {
      dxSum += dx;
      dxCount += 1;
      if (dxCount === period) adx = dxSum / period;
    } else {
      adx = (adx * (period - 1) + dx) / period;
    }

    const adxValue = adx ?? dx;
    const record = { pdi: plusDi, mdi: minusDi, adx: adxValue, bias: biasOf({ pdi: plusDi, mdi: minusDi, adx: adxValue }) };
    records.push(record);

    if (i === n - 1) {
      const latest = records[records.length - 1];
      const prev = records[Math.max(0, records.length - 6)] || latest;
      let age = 0;
      for (let j = records.length - 1; j >= 0; j -= 1) {
        if (records[j].bias !== latest.bias) break;
        age += 1;
      }
      const avgVolWindow = volumes.slice(Math.max(0, volumes.length - 21), -1);
      const avgVol = avgVolWindow.length ? avgVolWindow.reduce((sum, value) => sum + value, 0) / avgVolWindow.length : 0;
      const atrWindow = trueRanges.slice(-period);
      const atr = atrWindow.length ? atrWindow.reduce((sum, value) => sum + value, 0) / atrWindow.length : 0;
      return {
        ...latest,
        age,
        time: Number(klines[n - 1][0]),
        adxSlope: latest.adx - prev.adx,
        diSpread: latest.pdi - latest.mdi,
        volRatio: avgVol ? volumes[volumes.length - 1] / avgVol : null,
        volume: volumes[volumes.length - 1],
        atrPct: closes[closes.length - 1] ? 100 * atr / closes[closes.length - 1] : null
      };
    }
  }

  return null;
}

function biasOf(data) {
  if (!data) return "wait";
  if (data.pdi > data.mdi && data.pdi > data.adx) return "bull";
  if (data.mdi > data.pdi && data.mdi > data.adx) return "bear";
  return "neut";
}

function scoreOf(timeframes) {
  let score = 0;
  let hasData = false;

  TFS.forEach((tf, index) => {
    const bias = timeframes[index] && timeframes[index].bias;
    if (!bias || bias === "wait") {
      score += 50 * tf.w;
      return;
    }
    hasData = true;
    score += (bias === "bull" ? 100 : bias === "bear" ? 0 : 50) * tf.w;
  });

  return hasData ? Math.round(score) : null;
}

function scoreLabel(score) {
  if (score === null) return ["--", "var(--muted)"];
  if (score >= 80) return ["强多�?, "var(--bull)"];
  if (score >= 60) return ["多头", "var(--bull)"];
  if (score >= 51) return ["偏多", "var(--bull)"];
  if (score >= 41) return ["偏空", "var(--bear)"];
  if (score >= 21) return ["空头", "var(--bear)"];
  return ["强空�?, "var(--bear)"];
}

function barColor(score) {
  if (score === null) return "rgba(238, 242, 246, 0.14)";
  if (score >= 60) return "var(--bull)";
  if (score >= 41) return "var(--neut)";
  return "var(--bear)";
}

function overallBias(score) {
  if (score === null) return "neut";
  if (score >= 60) return "bull";
  if (score <= 40) return "bear";
  return "neut";
}

async function loadUniverse() {
  setConnection("", "加载币池");
  $("scanTxt").textContent = "读取币池";
  const selectedSize = $("topN").value;
  const tickerRows = await api("/api/v3/ticker/24hr");
  const tickers = new Map(tickerRows.map(ticker => [ticker.symbol, ticker]));

  let rows = Object.keys(SECTORS)
    .filter(symbol => tickers.has(symbol) && Number(tickers.get(symbol).lastPrice) > 0)
    .map(symbol => tickers.get(symbol))
    .sort((a, b) => Number(b.quoteVolume) - Number(a.quoteVolume));

  if (selectedSize !== "all") rows = rows.slice(0, Number(selectedSize));

  coins = rows.map(ticker => {
    const sectorSource = SECTORS[ticker.symbol][0] || "";
    return {
      symbol: ticker.symbol,
      sym: ticker.symbol.slice(0, -4),
      sectors: sectorSource.split(", ").filter(Boolean),
      price: Number(ticker.lastPrice),
      prevPrice: Number(ticker.lastPrice),
      dir: Number(ticker.priceChangePercent) >= 0 ? "up" : "down",
      quoteVolume: Number(ticker.quoteVolume),
      change24: Number(ticker.priceChangePercent),
      tf: [null, null, null, null, null],
      score: null,
      signal: null,
      resonance: null,
      primaryAdx: null,
      primarySpread: null,
      primaryRvol: null,
      el: null,
      detailEl: null,
      expanded: false,
      chartInterval: "1h",
      chartCache: new Map(),
      chartViews: new Map(),
      chartPriceScales: new Map(),
      chartCrosshair: null
    };
  });

  buildSectorOptions();
  buildRows();
  updateSummary();
  setConnection("ok", "实时连接");
}

function buildSectorOptions() {
  const select = $("sectorSel");
  const previous = select.value;
  const tags = [...new Set(coins.flatMap(coin => coin.sectors))].sort((a, b) => sectorName(a).localeCompare(sectorName(b), "zh"));
  select.innerHTML = `<option value="all">全部板块</option>${tags.map(tag => `<option value="${tag}">${sectorName(tag)}</option>`).join("")}`;
  select.value = tags.includes(previous) ? previous : "all";
  sectorFilter = select.value;
}

function logoCell(coin) {
  const hue = [...coin.sym].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 360;
  const fallback = coin.sym.slice(0, 3);
  return `<img class="logo" src="${LOGO_CDN(coin.sym)}" alt="${coin.sym} logo" onerror="this.outerHTML='<div class=\\'logo mono-logo\\' style=\\'color:hsl(${hue} 72% 68%);background:hsl(${hue} 45% 16%)\\'>${fallback}</div>'">`;
}

function buildRows() {
  const tbody = $("tbody");
  tbody.innerHTML = "";
  const fragment = document.createDocumentFragment();

  for (const coin of coins) {
    const tr = document.createElement("tr");
    tr.className = "coin-row";
    tr.dataset.sym = coin.sym;
    tr.innerHTML = `
      <td class="coin">
        <div class="coin-cell">
          <button class="expand-toggle" type="button" aria-expanded="false" title="展开K线走势图" data-expand="${coin.symbol}">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
          </button>
          ${logoCell(coin)}
          <div>
            <div class="coin-symbol">${coin.sym}</div>
            <div class="coin-sector" title="${displaySectors(coin.sectors).join(" / ")}">${displaySectors(coin.sectors).slice(0, 2).join(" / ") || coin.symbol}</div>
          </div>
        </div>
      </td>
      <td class="price ${coin.dir}">$${fmtPrice(coin.price)}</td>
      <td class="signal"><div class="signal-box"><span class="signal-pill is-neut">等待</span><span class="signal-sub">--</span></div></td>
      <td class="stage-cell"><div class="stage-box"><span class="stage-pill is-neut">扫描�?/span><span class="stage-sub">--</span></div></td>
      <td class="adx-cell"><div class="adx-box"><span class="adx-main">--</span><span class="adx-sub">--</span></div></td>
      <td class="volume-cell"><div class="volume-box"><span class="volume-main">${fmtCompact(coin.quoteVolume)}</span><span class="volume-sub">RVOL --</span></div></td>
      ${TFS.map((tf, index) => `<td class="tf" data-i="${index}"><span class="badge is-wait">等待</span></td>`).join("")}
      <td class="score">
        <div class="score-box">
          <div class="score-line">
            <span class="score-num">--/100</span>
            <span class="score-tag">扫描�?/span>
          </div>
          <div class="score-track"><i></i></div>
        </div>
      </td>`;
    coin.el = tr;
    coin.detailEl = buildChartRow(coin);
    fragment.appendChild(tr);
    fragment.appendChild(coin.detailEl);
  }

  tbody.appendChild(fragment);
  applyView();
}

function buildChartRow(coin) {
  const tr = document.createElement("tr");
  tr.className = "chart-row";
  tr.dataset.chartFor = coin.symbol;
  tr.hidden = true;
  tr.innerHTML = `
    <td colspan="12">
      <div class="chart-panel">
        <div class="chart-toolbar">
          <div class="chart-title">
            <strong>${coin.sym} K线走�?/strong>
            <span class="chart-meta" data-chart-meta="${coin.symbol}">选择周期后加载最�?${CHART_KLINE_LIMIT} 根K�?/span>
          </div>
          <div class="chart-legend" aria-label="均线指标">
            ${INDICATORS.map(item => `<span><i style="background:${item.color}"></i>${item.label}</span>`).join("")}
          </div>
          <label class="chart-select-wrap">
            <span>周期</span>
            <select data-chart-select="${coin.symbol}">
              ${TFS.map(tf => `<option value="${tf.interval}" ${tf.interval === coin.chartInterval ? "selected" : ""}>${tf.label}</option>`).join("")}
            </select>
          </label>
        </div>
        <div class="chart-canvas-wrap">
          <canvas class="chart-canvas" data-chart-canvas="${coin.symbol}"></canvas>
          <span class="chart-status" data-chart-status="${coin.symbol}">待加�?/span>
        </div>
      </div>
    </td>`;
  return tr;
}

function primaryFrame(coin) {
  return coin.tf[2] || coin.tf[1] || coin.tf[3] || coin.tf.find(Boolean) || null;
}

function signalSnapshot(coin) {
  const frame = primaryFrame(coin);
  if (!frame || frame.bias === "wait") {
    return { label: "等待", cls: "is-neut", sub: "--", score: 0, opportunity: false };
  }

  const spread = frame.bias === "bull" ? frame.diSpread : frame.bias === "bear" ? -frame.diSpread : Math.abs(frame.diSpread || 0);
  const adxSlope = frame.adxSlope || 0;
  const fresh = frame.age <= 2 && frame.bias !== "neut";
  const strong = frame.adx >= 25 && adxSlope > 0.5 && spread >= 5;
  const volumeConfirm = (frame.volRatio || 0) >= 1.5;
  const cls = frame.bias === "bull" ? "is-bull" : frame.bias === "bear" ? "is-bear" : "is-neut";

  let label = "观望";
  if (frame.bias === "bull") label = fresh ? "新多" : strong ? "强多" : "持续�?;
  if (frame.bias === "bear") label = fresh ? "新空" : strong ? "强空" : "持续�?;
  if (frame.bias === "neut") label = volumeConfirm ? "放量震荡" : "震荡";

  const quality = (frame.adx || 0) + Math.max(0, spread || 0) + Math.max(0, adxSlope) * 4 + (volumeConfirm ? 8 : 0) + (fresh ? 6 : 0);
  return {
    label,
    cls,
    sub: `${frame.age || 0}�?/ DI ${Math.abs(frame.diSpread || 0).toFixed(1)}`,
    score: quality,
    fresh,
    volumeConfirm,
    opportunity: frame.bias !== "neut" && (fresh || strong) && (volumeConfirm || adxSlope > 1)
  };
}

function resonanceSnapshot(coin) {
  if (coin.tf.some(frame => !frame || frame.bias === "wait")) {
    return { label: "扫描�?, cls: "is-neut", sub: "--", score: 0, fresh: false, opportunity: false };
  }

  const frames = coin.tf.map((frame, index) => {
    const age = Math.max(1, frame.age || 0);
    return {
      tf: TFS[index],
      bias: frame.bias,
      age,
      ageMs: age * TFS[index].ms,
      adxSlope: frame.adxSlope,
      volRatio: frame.volRatio
    };
  });
  const bullCount = frames.filter(frame => frame.bias === "bull").length;
  const bearCount = frames.filter(frame => frame.bias === "bear").length;
  const neutCount = frames.filter(frame => frame.bias === "neut").length;
  const allBull = bullCount === TFS.length;
  const allBear = bearCount === TFS.length;

  if (allBull || allBear) {
    const direction = allBull ? "bull" : "bear";
    const limiter = frames.reduce((latest, frame) => frame.ageMs < latest.ageMs ? frame : latest, frames[0]);
    const avgRvol = averageFinite(frames.map(frame => frame.volRatio));
    const avgSlope = averageFinite(frames.map(frame => frame.adxSlope));
    const fresh = limiter.age <= 2;
    const early = !fresh && limiter.age <= 5;
    const mature = limiter.age >= 13 || limiter.ageMs >= 24 * 60 * 60 * 1000;
    const fading = mature && (avgSlope === null || avgSlope <= 0.15) && (avgRvol === null || avgRvol < 1.05);
    const longRun = limiter.age >= 21 || limiter.ageMs >= 3 * 24 * 60 * 60 * 1000;
    const side = direction === "bull" ? "�? : "�?;
    let label = `持续${side}`;
    let cls = direction === "bull" ? "is-bull" : "is-bear";
    let score = 82;

    if (fresh) {
      label = `刚全${side}`;
      score = 120;
    } else if (early) {
      label = `早期${side}`;
      score = 104;
    } else if (fading) {
      label = direction === "bull" ? "多头老化" : "空头老化";
      cls = "is-risk";
      score = 42;
    } else if (longRun) {
      label = `成熟${side}`;
      score = 62;
    }

    return {
      label,
      cls,
      sub: `共振�?{fmtDuration(limiter.ageMs)} / ${limiter.tf.label}${limiter.age}根`,
      score,
      fresh,
      early,
      opportunity: fresh || early,
      direction,
      allAligned: true,
      ageMs: limiter.ageMs,
      avgRvol,
      avgSlope
    };
  }

  const leader = bullCount >= bearCount ? { bias: "bull", count: bullCount, name: "�? } : { bias: "bear", count: bearCount, name: "�? };
  if (leader.count === TFS.length - 1) {
    const aligned = frames.filter(frame => frame.bias === leader.bias);
    const limiter = aligned.reduce((latest, frame) => frame.ageMs < latest.ageMs ? frame : latest, aligned[0]);
    return {
      label: `临近${leader.name}`,
      cls: leader.bias === "bull" ? "is-bull" : "is-bear",
      sub: `${leader.count}/5 / �?档`,
      score: limiter.age <= 2 ? 74 : 58,
      fresh: false,
      opportunity: false,
      direction: leader.bias,
      allAligned: false,
      ageMs: limiter.ageMs
    };
  }

  return {
    label: "分歧",
    cls: "is-neut",
    sub: `�?{bullCount} / �?{bearCount} / �?{neutCount}`,
    score: 18 + Math.max(bullCount, bearCount) * 6,
    fresh: false,
    opportunity: false,
    direction: "neut",
    allAligned: false
  };
}

function updateDerived(coin) {
  const frame = primaryFrame(coin);
  coin.signal = signalSnapshot(coin);
  coin.resonance = resonanceSnapshot(coin);
  coin.primaryAdx = frame?.adx ?? null;
  coin.primarySpread = frame?.diSpread ?? null;
  coin.primaryRvol = frame?.volRatio ?? null;
}

function paintSignal(coin) {
  updateDerived(coin);
  const td = coin.el.querySelector("td.signal");
  const signal = coin.signal;
  td.innerHTML = `<div class="signal-box"><span class="signal-pill ${signal.cls}">${signal.label}</span><span class="signal-sub">${signal.sub}</span></div>`;
}

function paintStage(coin) {
  const td = coin.el.querySelector("td.stage-cell");
  const stage = coin.resonance || resonanceSnapshot(coin);
  td.innerHTML = `<div class="stage-box"><span class="stage-pill ${stage.cls}">${stage.label}</span><span class="stage-sub">${stage.sub}</span></div>`;
}

function paintAdx(coin) {
  const td = coin.el.querySelector("td.adx-cell");
  const frame = primaryFrame(coin);
  if (!frame) {
    td.innerHTML = `<div class="adx-box"><span class="adx-main">--</span><span class="adx-sub">--</span></div>`;
    return;
  }
  const slope = frame.adxSlope || 0;
  const arrow = slope > 0.4 ? "�? : slope < -0.4 ? "�? : "�?;
  const hot = frame.adx >= 25 && slope > 0 ? " is-hot" : "";
  td.innerHTML = `<div class="adx-box"><span class="adx-main${hot}">${frame.adx.toFixed(1)} ${arrow}</span><span class="adx-sub">斜率 ${slope >= 0 ? "+" : ""}${slope.toFixed(1)}</span></div>`;
}

function paintVolume(coin) {
  const td = coin.el.querySelector("td.volume-cell");
  const frame = primaryFrame(coin);
  const rvol = frame?.volRatio;
  const hot = rvol >= 1.5 ? " is-hot" : "";
  td.innerHTML = `<div class="volume-box"><span class="volume-main${hot}">${fmtCompact(coin.quoteVolume)}</span><span class="volume-sub">RVOL ${Number.isFinite(rvol) ? rvol.toFixed(2) : "--"}</span></div>`;
}

function paintTimeframe(coin, index) {
  const td = coin.el.querySelector(`td.tf[data-i="${index}"]`);
  const data = coin.tf[index];
  const bias = data ? data.bias : "wait";
  const [className, text] = BIAS_LABELS[bias];
  const title = data && data.pdi !== undefined
    ? `+DI ${data.pdi.toFixed(1)} / -DI ${data.mdi.toFixed(1)} / ADX ${data.adx.toFixed(1)} / 持续 ${data.age || 0} �?/ RVOL ${Number.isFinite(data.volRatio) ? data.volRatio.toFixed(2) : "--"}`
    : "";
  td.innerHTML = `<span class="badge ${className}" title="${title}">${text}</span>`;
}

function paintScore(coin) {
  const [tag, color] = scoreLabel(coin.score);
  const box = coin.el.querySelector(".score-box");
  box.querySelector(".score-num").textContent = `${coin.score === null ? "--" : coin.score}/100`;
  const label = box.querySelector(".score-tag");
  label.textContent = tag;
  label.style.color = color;
  const bar = box.querySelector(".score-track i");
  bar.style.width = `${coin.score ?? 0}%`;
  bar.style.background = barColor(coin.score);
}

function paintPrice(coin, flash) {
  const td = coin.el.querySelector("td.price");
  td.textContent = `$${fmtPrice(coin.price)}`;
  td.className = `price ${coin.dir}${flash ? (coin.dir === "up" ? " flash-up" : " flash-down") : ""}`;
}

function findCoin(symbol) {
  return coins.find(coin => coin.symbol === symbol);
}

function chartEls(coin) {
  return {
    canvas: coin.detailEl.querySelector(`[data-chart-canvas="${coin.symbol}"]`),
    status: coin.detailEl.querySelector(`[data-chart-status="${coin.symbol}"]`),
    meta: coin.detailEl.querySelector(`[data-chart-meta="${coin.symbol}"]`)
  };
}

function parseBars(klines) {
  return klines.map(kline => ({
    time: Number(kline[0]),
    open: Number(kline[1]),
    high: Number(kline[2]),
    low: Number(kline[3]),
    close: Number(kline[4]),
    volume: Number(kline[5])
  })).filter(bar => Number.isFinite(bar.close));
}

function formatChartTime(time) {
  const date = new Date(time);
  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function normalizeChartView(view, total) {
  if (!total) return { start: 0, end: 0 };
  const minCount = Math.min(MIN_VISIBLE_BARS, total);
  let start = Number.isFinite(view?.start) ? view.start : 0;
  let end = Number.isFinite(view?.end) ? view.end : total;
  let count = Math.round(end - start);

  count = clamp(count, minCount, total);
  start = Math.round(clamp(start, 0, total - count));
  end = start + count;

  return { start, end };
}

function chartView(coin, bars) {
  const stored = coin.chartViews.get(coin.chartInterval);
  const view = normalizeChartView(stored, bars.length);
  coin.chartViews.set(coin.chartInterval, view);
  return view;
}

function setChartView(coin, bars, nextView) {
  const view = normalizeChartView(nextView, bars.length);
  coin.chartViews.set(coin.chartInterval, view);
  return view;
}

function updateChartMeta(coin, bars) {
  const { meta } = chartEls(coin);
  const view = chartView(coin, bars);
  const visible = bars.slice(view.start, view.end);
  const first = visible[0];
  const last = visible[visible.length - 1];
  if (!first || !last) return;

  const changePct = first.open ? 100 * (last.close - first.open) / first.open : 0;
  const manualScale = coin.chartPriceScales.has(coin.chartInterval) ? " / 手动价格�? : "";
  meta.textContent = `${CHART_INTERVAL_LABELS[coin.chartInterval]} / 可见 ${visible.length} �?/ ${formatChartTime(first.time)} - ${formatChartTime(last.time)} / 区间 ${changePct >= 0 ? "+" : ""}${changePct.toFixed(2)}%${manualScale}`;
  meta.style.color = changePct >= 0 ? "var(--bull)" : "var(--bear)";
}

async function loadChart(coin) {
  const interval = coin.chartInterval;
  const { canvas, status } = chartEls(coin);
  status.textContent = "加载�?;

  try {
    if (!coin.chartCache.has(interval)) {
      const klines = await api(`/api/v3/klines?symbol=${coin.symbol}&interval=${interval}&limit=${CHART_KLINE_LIMIT}`);
      coin.chartCache.set(interval, parseBars(klines));
    }

    const bars = coin.chartCache.get(interval);
    drawKlineChart(canvas, bars, chartView(coin, bars), coin.chartPriceScales.get(interval), coin.chartCrosshair, coin.price);
    updateChartMeta(coin, bars);
    status.textContent = "";
  } catch (error) {
    status.textContent = "K线加载失�?;
    chartEls(coin).meta.textContent = "请检查网络或稍后重试";
    chartEls(coin).meta.style.color = "var(--muted)";
  }
}

function yFor(value, min, max, top, height) {
  if (max === min) return top + height / 2;
  return top + (max - value) * height / (max - min);
}

function movingAverage(values, period) {
  const series = Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) series[i] = sum / period;
  }
  return series;
}

function exponentialMovingAverage(values, period) {
  const series = Array(values.length).fill(null);
  if (values.length < period) return series;

  let seed = 0;
  for (let i = 0; i < period; i += 1) seed += values[i];
  let previous = seed / period;
  series[period - 1] = previous;

  const multiplier = 2 / (period + 1);
  for (let i = period; i < values.length; i += 1) {
    previous = values[i] * multiplier + previous * (1 - multiplier);
    series[i] = previous;
  }

  return series;
}

function indicatorSeries(bars) {
  const closes = bars.map(bar => bar.close);
  return INDICATORS.map(item => ({
    ...item,
    values: item.type === "ma"
      ? movingAverage(closes, item.period)
      : exponentialMovingAverage(closes, item.period)
  }));
}

function autoPriceRange(bars, view, indicators = indicatorSeries(bars)) {
  const normalizedView = normalizeChartView(view, bars.length);
  const visibleBars = bars.slice(normalizedView.start, normalizedView.end);
  const indicatorValues = indicators
    .flatMap(item => item.values.slice(normalizedView.start, normalizedView.end))
    .filter(value => Number.isFinite(value));
  const lows = visibleBars.map(bar => bar.low);
  const highs = visibleBars.map(bar => bar.high);
  let min = Math.min(...lows, ...indicatorValues);
  let max = Math.max(...highs, ...indicatorValues);
  const rangePad = (max - min) * 0.08 || max * 0.01 || 1;
  return { min: min - rangePad, max: max + rangePad };
}

function validPriceRange(range) {
  return Number.isFinite(range?.min) && Number.isFinite(range?.max) && range.max > range.min;
}

function currentPriceRange(coin, bars) {
  const manual = coin.chartPriceScales.get(coin.chartInterval);
  if (validPriceRange(manual)) return manual;
  return autoPriceRange(bars, chartView(coin, bars));
}

function setChartPriceRange(coin, range) {
  if (!validPriceRange(range)) return null;
  coin.chartPriceScales.set(coin.chartInterval, range);
  return range;
}

function drawIndicatorLine(ctx, values, color, geometry) {
  const { min, max, pad, chartH, step, start, end } = geometry;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.7;
  ctx.beginPath();

  let started = false;
  for (let index = start; index < end; index += 1) {
    const value = values[index];
    if (!Number.isFinite(value)) {
      started = false;
      continue;
    }
    const x = pad.left + step * (index - start) + step / 2;
    const y = yFor(value, min, max, pad.top, chartH);
    if (!started) {
      ctx.moveTo(x, y);
      started = true;
    } else {
      ctx.lineTo(x, y);
    }
  }

  ctx.stroke();
  ctx.restore();
}

function drawCrosshair(ctx, bars, view, crosshair, geometry) {
  if (!crosshair) return;
  const { width, height, pad, chartW, priceH, volumeTop, volumeH, step, min, max } = geometry;
  const x = clamp(crosshair.x, pad.left, width - pad.right);
  const y = clamp(crosshair.y, pad.top, volumeTop + volumeH);
  const visibleCount = view.end - view.start;
  const index = clamp(Math.round((x - pad.left - step / 2) / step), 0, visibleCount - 1);
  const bar = bars[view.start + index];
  if (!bar) return;
  const barX = pad.left + step * index + step / 2;
  const price = max - (max - min) * clamp((y - pad.top) / priceH, 0, 1);

  ctx.save();
  ctx.strokeStyle = "rgba(47, 128, 237, 0.42)";
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(barX, pad.top);
  ctx.lineTo(barX, volumeTop + volumeH);
  ctx.moveTo(pad.left, y);
  ctx.lineTo(width - pad.right, y);
  ctx.stroke();
  ctx.setLineDash([]);

  const info = `${formatChartTime(bar.time)}  O ${fmtPrice(bar.open)}  H ${fmtPrice(bar.high)}  L ${fmtPrice(bar.low)}  C ${fmtPrice(bar.close)}  V ${fmtCompact(bar.volume)}`;
  ctx.font = "11px SFMono-Regular, Consolas, monospace";
  const textW = ctx.measureText(info).width;
  const boxW = Math.min(width - pad.left - pad.right, textW + 18);
  const boxX = clamp(barX + 10, pad.left, width - pad.right - boxW);
  const boxY = pad.top + 8;
  ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
  ctx.strokeStyle = "rgba(47, 128, 237, 0.22)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, boxW, 28, 8);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#26445a";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(info, boxX + 9, boxY + 14, boxW - 18);

  ctx.fillStyle = "#2f80ed";
  ctx.textAlign = "right";
  ctx.fillText(fmtPrice(price), pad.left - 8, y);
  ctx.restore();
}

function drawLivePriceLine(ctx, price, geometry) {
  if (!Number.isFinite(price)) return;
  const { width, pad, priceH, min, max } = geometry;
  if (price < min || price > max) return;

  const y = yFor(price, min, max, pad.top, priceH);
  const label = `$${fmtPrice(price)}`;
  ctx.save();
  ctx.strokeStyle = "rgba(47, 128, 237, 0.72)";
  ctx.lineWidth = 1.1;
  ctx.setLineDash([6, 5]);
  ctx.beginPath();
  ctx.moveTo(pad.left, y);
  ctx.lineTo(width - pad.right, y);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.font = "11px SFMono-Regular, Consolas, monospace";
  const labelW = ctx.measureText(label).width + 12;
  const labelH = 20;
  const x = Math.max(2, pad.left - labelW - 4);
  const yBox = clamp(y - labelH / 2, pad.top, pad.top + priceH - labelH);
  ctx.fillStyle = "rgba(47, 128, 237, 0.92)";
  ctx.beginPath();
  ctx.roundRect(x, yBox, labelW, labelH, 6);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, x + labelW / 2, yBox + labelH / 2);
  ctx.restore();
}

function drawKlineChart(canvas, bars, view, priceScale = null, crosshair = null, livePrice = null) {
  if (!canvas || !bars.length) return;

  const rect = canvas.getBoundingClientRect();
  const width = Math.max(320, Math.floor(rect.width));
  const height = Math.max(220, Math.floor(rect.height));
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.floor(width * dpr);
  canvas.height = Math.floor(height * dpr);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;

  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const pad = CHART_PAD;
  const chartW = width - pad.left - pad.right;
  const volumeH = 46;
  const volumeGap = 12;
  const chartH = height - pad.top - pad.bottom - volumeH - volumeGap;
  const volumeTop = pad.top + chartH + volumeGap;
  const normalizedView = normalizeChartView(view, bars.length);
  const visibleBars = bars.slice(normalizedView.start, normalizedView.end);
  const indicators = indicatorSeries(bars);
  const autoRange = autoPriceRange(bars, normalizedView, indicators);
  const activeRange = validPriceRange(priceScale) ? priceScale : autoRange;
  const min = activeRange.min;
  const max = activeRange.max;

  ctx.fillStyle = "rgba(255, 255, 255, 0.72)";
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = "rgba(47, 128, 237, 0.10)";
  ctx.lineWidth = 1;
  ctx.fillStyle = "#7b91a3";
  ctx.font = "11px SFMono-Regular, Consolas, monospace";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";

  for (let i = 0; i <= 4; i += 1) {
    const y = pad.top + chartH * i / 4;
    const value = max - (max - min) * i / 4;
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(width - pad.right, y);
    ctx.stroke();
    ctx.fillText(fmtPrice(value), pad.left - 8, y);
  }

  const step = chartW / visibleBars.length;
  const candleW = Math.max(1, Math.min(7, step * 0.58));
  const maxVolume = Math.max(...visibleBars.map(bar => bar.volume || 0), 1);

  ctx.strokeStyle = "rgba(47, 128, 237, 0.10)";
  ctx.beginPath();
  ctx.moveTo(pad.left, volumeTop);
  ctx.lineTo(width - pad.right, volumeTop);
  ctx.stroke();

  visibleBars.forEach((bar, index) => {
    const x = pad.left + step * index + step / 2;
    const volHeight = (bar.volume || 0) / maxVolume * volumeH;
    const up = bar.close >= bar.open;
    ctx.fillStyle = up ? "rgba(19, 166, 107, 0.28)" : "rgba(228, 83, 83, 0.26)";
    ctx.fillRect(x - candleW / 2, volumeTop + volumeH - volHeight, candleW, Math.max(1, volHeight));
  });

  ctx.fillStyle = "#7b91a3";
  ctx.textAlign = "right";
  ctx.textBaseline = "top";
  ctx.fillText(`�?${fmtCompact(maxVolume)}`, pad.left - 8, volumeTop + 2);

  visibleBars.forEach((bar, index) => {
    const x = pad.left + step * index + step / 2;
    const yOpen = yFor(bar.open, min, max, pad.top, chartH);
    const yClose = yFor(bar.close, min, max, pad.top, chartH);
    const yHigh = yFor(bar.high, min, max, pad.top, chartH);
    const yLow = yFor(bar.low, min, max, pad.top, chartH);
    const up = bar.close >= bar.open;
    const color = up ? "#13a66b" : "#e45353";

    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, yHigh);
    ctx.lineTo(x, yLow);
    ctx.stroke();
    ctx.fillRect(x - candleW / 2, Math.min(yOpen, yClose), candleW, Math.max(1, Math.abs(yClose - yOpen)));
  });

  const geometry = { min, max, pad, chartH, step, start: normalizedView.start, end: normalizedView.end };
  indicators.forEach(item => drawIndicatorLine(ctx, item.values, item.color, geometry));
  drawLivePriceLine(ctx, livePrice, { width, pad, priceH: chartH, min, max });
  drawCrosshair(ctx, bars, normalizedView, crosshair, { width, height, pad, chartW, priceH: chartH, volumeTop, volumeH, step, min, max });

  ctx.fillStyle = "#7b91a3";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  const labelCount = 4;
  for (let i = 0; i < labelCount; i += 1) {
    const index = Math.round((visibleBars.length - 1) * i / (labelCount - 1));
    const bar = visibleBars[index];
    const x = pad.left + step * index + step / 2;
    const label = formatChartTime(bar.time);
    ctx.fillText(label, x, height - pad.bottom + 12);
  }
}

function redrawOpenCharts() {
  coins.forEach(coin => {
    if (!coin.expanded) return;
    const bars = coin.chartCache.get(coin.chartInterval);
    if (bars) drawKlineChart(chartEls(coin).canvas, bars, chartView(coin, bars), coin.chartPriceScales.get(coin.chartInterval), coin.chartCrosshair, coin.price);
  });
}

function zoomChart(symbol, event) {
  const coin = findCoin(symbol);
  if (!coin) return;
  const bars = coin.chartCache.get(coin.chartInterval);
  if (!bars?.length) return;

  const { canvas } = chartEls(coin);
  const rect = canvas.getBoundingClientRect();
  const pad = { left: 54, right: 16 };
  const plotWidth = Math.max(1, rect.width - pad.left - pad.right);
  const cursorRatio = clamp((event.clientX - rect.left - pad.left) / plotWidth, 0, 1);
  const current = chartView(coin, bars);
  const currentCount = current.end - current.start;
  const zoomRatio = Math.pow(1.18, Math.max(1, Math.min(4, Math.abs(event.deltaY) / 100)));
  const nextCount = Math.round(event.deltaY < 0 ? currentCount / zoomRatio : currentCount * zoomRatio);
  const anchor = current.start + cursorRatio * currentCount;
  const nextStart = anchor - cursorRatio * nextCount;
  const view = setChartView(coin, bars, { start: nextStart, end: nextStart + nextCount });

  drawKlineChart(canvas, bars, view, coin.chartPriceScales.get(coin.chartInterval), coin.chartCrosshair, coin.price);
  updateChartMeta(coin, bars);
}

function chartPointerMode(canvas, event) {
  const rect = canvas.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  const inVerticalRange = y >= CHART_PAD.top && y <= rect.height - CHART_PAD.bottom;
  const inPriceAxis = x >= 0 && x <= CHART_PAD.left && inVerticalRange;
  const inPlot = x > CHART_PAD.left && x <= rect.width - CHART_PAD.right && inVerticalRange;

  if (inPriceAxis) return "price";
  if (inPlot) return "pan";
  return "";
}

function redrawChartForCoin(coin, bars) {
  drawKlineChart(
    chartEls(coin).canvas,
    bars,
    chartView(coin, bars),
    coin.chartPriceScales.get(coin.chartInterval),
    coin.chartCrosshair,
    coin.price
  );
  updateChartMeta(coin, bars);
}

function beginChartDrag(symbol, event) {
  if (event.button !== 0) return;
  const coin = findCoin(symbol);
  if (!coin) return;
  const bars = coin.chartCache.get(coin.chartInterval);
  if (!bars?.length) return;

  const { canvas } = chartEls(coin);
  const mode = chartPointerMode(canvas, event);
  if (!mode) return;

  event.preventDefault();
  canvas.setPointerCapture?.(event.pointerId);
  const rect = canvas.getBoundingClientRect();
  activeChartDrag = {
    symbol,
    pointerId: event.pointerId,
    mode,
    startX: event.clientX,
    startY: event.clientY,
    rectWidth: rect.width,
    view: chartView(coin, bars),
    priceRange: currentPriceRange(coin, bars)
  };

  canvas.classList.toggle("is-panning", mode === "pan");
  canvas.classList.toggle("is-scaling", mode === "price");
}

function moveChartDrag(event) {
  if (!activeChartDrag || event.pointerId !== activeChartDrag.pointerId) return;
  const coin = findCoin(activeChartDrag.symbol);
  if (!coin) return;
  const bars = coin.chartCache.get(coin.chartInterval);
  if (!bars?.length) return;

  event.preventDefault();
  const { canvas } = chartEls(coin);

  if (activeChartDrag.mode === "pan") {
    const plotWidth = Math.max(1, activeChartDrag.rectWidth - CHART_PAD.left - CHART_PAD.right);
    const visibleCount = activeChartDrag.view.end - activeChartDrag.view.start;
    const barWidth = plotWidth / visibleCount;
    const shift = Math.round((activeChartDrag.startX - event.clientX) / barWidth);
    setChartView(coin, bars, {
      start: activeChartDrag.view.start + shift,
      end: activeChartDrag.view.end + shift
    });
  }

  if (activeChartDrag.mode === "price") {
    const initial = activeChartDrag.priceRange;
    const center = (initial.min + initial.max) / 2;
    const range = initial.max - initial.min;
    const factor = Math.exp((event.clientY - activeChartDrag.startY) * 0.007);
    const nextRange = Math.max(range * factor, Math.abs(center) * 0.0001, 0.00000001);
    setChartPriceRange(coin, {
      min: center - nextRange / 2,
      max: center + nextRange / 2
    });
  }

  redrawChartForCoin(coin, bars);
}

function endChartDrag(event) {
  if (!activeChartDrag || event.pointerId !== activeChartDrag.pointerId) return;
  const coin = findCoin(activeChartDrag.symbol);
  const canvas = coin ? chartEls(coin).canvas : null;
  canvas?.classList.remove("is-panning", "is-scaling");
  canvas?.releasePointerCapture?.(event.pointerId);
  activeChartDrag = null;
}

function updateChartCursor(event) {
  if (activeChartDrag) return;
  const canvas = event.target.closest("[data-chart-canvas]");
  if (!canvas) return;
  const mode = chartPointerMode(canvas, event);
  canvas.classList.toggle("is-over-axis", mode === "price");
  const coin = findCoin(canvas.dataset.chartCanvas);
  const bars = coin?.chartCache.get(coin.chartInterval);
  if (!coin || !bars?.length) return;
  const rect = canvas.getBoundingClientRect();
  coin.chartCrosshair = {
    x: event.clientX - rect.left,
    y: event.clientY - rect.top
  };
  redrawChartForCoin(coin, bars);
}

function clearChartCursor(event) {
  const canvas = event.target.closest("[data-chart-canvas]");
  if (!canvas) return;
  canvas.classList.remove("is-over-axis");
  const coin = findCoin(canvas.dataset.chartCanvas);
  const bars = coin?.chartCache.get(coin.chartInterval);
  if (!coin || !bars?.length) return;
  coin.chartCrosshair = null;
  redrawChartForCoin(coin, bars);
}

function resetChartPriceRange(symbol, event) {
  const coin = findCoin(symbol);
  if (!coin) return;
  const bars = coin.chartCache.get(coin.chartInterval);
  if (!bars?.length) return;
  const { canvas } = chartEls(coin);
  if (chartPointerMode(canvas, event) !== "price") return;
  coin.chartPriceScales.delete(coin.chartInterval);
  redrawChartForCoin(coin, bars);
}

async function toggleChart(symbol) {
  const coin = findCoin(symbol);
  if (!coin) return;
  coin.expanded = !coin.expanded;
  const button = coin.el.querySelector(`[data-expand="${symbol}"]`);
  button.setAttribute("aria-expanded", String(coin.expanded));
  coin.detailEl.hidden = !coin.expanded || coin.el.hidden;
  if (coin.expanded) {
    requestAnimationFrame(() => loadChart(coin));
  }
}

async function scan() {
  if (scanning || !coins.length) return;

  scanning = true;
  const button = $("refreshBtn");
  button.disabled = true;
  button.classList.add("is-busy");
  $("refreshTxt").textContent = "扫描�?;
  $("scanTxt").textContent = "扫描�?;

  const jobs = [];
  coins.forEach(coin => TFS.forEach((tf, index) => jobs.push({ coin, index, tf })));
  let done = 0;
  setScanProgress(done, jobs.length);

  const worker = async () => {
    while (jobs.length) {
      const { coin, index, tf } = jobs.shift();
      try {
        const klines = await api(`/api/v3/klines?symbol=${coin.symbol}&interval=${tf.interval}&limit=${KLINE_LIMIT}`);
        const data = dmi(klines, DMI_PERIOD);
        coin.tf[index] = data ? { ...data, bias: biasOf(data) } : { bias: "neut" };
      } catch (error) {
        if (!coin.tf[index]) coin.tf[index] = { bias: "wait" };
      }

      paintTimeframe(coin, index);
      coin.score = scoreOf(coin.tf);
      paintScore(coin);
      paintSignal(coin);
      paintStage(coin);
      paintAdx(coin);
      paintVolume(coin);
      done += 1;
      setScanProgress(done, coins.length * TFS.length);
    }
  };

  try {
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    setConnection("ok", "实时连接");
  } catch (error) {
    setConnection("err", "数据异常");
  }

  $("lastUpd").textContent = new Date().toLocaleTimeString("zh", { hour12: false });
  $("scanTxt").textContent = "待命";
  setScanProgress(0, 1);
  button.disabled = false;
  button.classList.remove("is-busy");
  $("refreshTxt").textContent = "重新扫描";
  scanning = false;
  updateSummary();
  applyView();
}

async function pollPrices() {
  if (!coins.length) return;

  try {
    const tickerRows = await api("/api/v3/ticker/price");
    const prices = new Map(tickerRows.map(ticker => [ticker.symbol, Number(ticker.price)]));

    for (const coin of coins) {
      const nextPrice = prices.get(coin.symbol);
      if (nextPrice === undefined || nextPrice === coin.price) continue;
      coin.prevPrice = coin.price;
      coin.dir = nextPrice > coin.price ? "up" : "down";
      coin.price = nextPrice;
      paintPrice(coin, true);
      if (coin.expanded) {
        const bars = coin.chartCache.get(coin.chartInterval);
        if (bars) redrawChartForCoin(coin, bars);
      }
    }

    setConnection("ok", "实时连接");
  } catch (error) {
    setConnection("err", "重连�?);
  }
}

function renderBreadth(bullCount, bearCount, neutCount, total) {
  const bullPct = total ? 100 * bullCount / total : 0;
  const bearPct = total ? 100 * bearCount / total : 0;
  const neutPct = total ? 100 * neutCount / total : 0;
  $("breadthBull").style.width = `${bullPct}%`;
  $("breadthNeut").style.width = `${neutPct}%`;
  $("breadthBear").style.width = `${bearPct}%`;
  $("breadthText").textContent = total ? `�?${bullPct.toFixed(0)}% / �?${neutPct.toFixed(0)}% / �?${bearPct.toFixed(0)}%` : "等待扫描";
}

function renderSectorHeat(scored) {
  const wrap = $("sectorHeat");
  if (!scored.length) {
    wrap.innerHTML = `<span class="sector-placeholder">等待扫描</span>`;
    return;
  }

  const groups = new Map();
  scored.forEach(coin => {
    coin.sectors.forEach(sector => {
      const item = groups.get(sector) || { sector, count: 0, score: 0, rvol: 0 };
      item.count += 1;
      item.score += coin.score || 0;
      item.rvol += coin.primaryRvol || 0;
      groups.set(sector, item);
    });
  });

  const rows = [...groups.values()]
    .filter(item => item.count >= 2)
    .map(item => ({
      sector: item.sector,
      count: item.count,
      avg: Math.round(item.score / item.count),
      rvol: item.rvol / item.count
    }))
    .sort((a, b) => b.avg - a.avg || b.rvol - a.rvol)
    .slice(0, 7);

  wrap.innerHTML = rows.map(item => {
    const heat = clamp((item.avg - 35) * 2.2, 12, 82);
    return `<span class="sector-chip" style="--heat:${heat}%">${sectorName(item.sector)} <b>${item.avg}</b></span>`;
  }).join("");
}

function updateSummary() {
  const scored = coins.filter(coin => coin.score !== null);
  const bullCount = scored.filter(coin => overallBias(coin.score) === "bull").length;
  const bearCount = scored.filter(coin => overallBias(coin.score) === "bear").length;
  const neutCount = scored.length - bullCount - bearCount;

  $("sTotal").textContent = coins.length || "--";
  $("sBull").textContent = scored.length ? bullCount : "--";
  $("sBear").textContent = scored.length ? bearCount : "--";
  $("sNeut").textContent = scored.length ? neutCount : "--";
  $("sBullPct").textContent = scored.length ? `${(100 * bullCount / scored.length).toFixed(0)}% 市场占比` : "--";
  $("sBearPct").textContent = scored.length ? `${(100 * bearCount / scored.length).toFixed(0)}% 市场占比` : "--";
  $("sNeutPct").textContent = scored.length ? `${(100 * neutCount / scored.length).toFixed(0)}% 市场占比` : "--";
  renderBreadth(bullCount, bearCount, neutCount, scored.length);
  renderSectorHeat(scored);

  if (!scored.length) {
    $("sAvg").textContent = "--";
    $("sAvgTag").textContent = "--";
    $("sTopBull").textContent = "--";
    $("sTopBullSub").textContent = "--";
    $("sTopBear").textContent = "--";
    $("sTopBearSub").textContent = "--";
    return;
  }

  const avg = Math.round(scored.reduce((sum, coin) => sum + coin.score, 0) / scored.length);
  const [avgLabel, avgColor] = scoreLabel(avg);
  $("sAvg").textContent = `${avg}/100`;
  $("sAvg").style.color = avgColor;
  $("sAvgTag").textContent = avgLabel;

  const top = [...scored].sort((a, b) => b.score - a.score)[0];
  const bottom = [...scored].sort((a, b) => a.score - b.score)[0];
  $("sTopBull").textContent = top.sym;
  $("sTopBullSub").textContent = `${top.score}/100 / ${scoreLabel(top.score)[0]}`;
  $("sTopBear").textContent = bottom.sym;
  $("sTopBearSub").textContent = `${bottom.score}/100 / ${scoreLabel(bottom.score)[0]}`;
}

function sortValue(coin, key) {
  if (key === "sym") return coin.sym;
  if (key === "price") return coin.price;
  if (key === "signal") return coin.signal?.score || 0;
  if (key === "stage") return coin.resonance?.score || 0;
  if (key === "adx") return coin.primaryAdx || 0;
  if (key === "rvol") return coin.primaryRvol || 0;
  if (key === "score") return coin.score === null ? -1 : coin.score;
  if (key.startsWith("tf")) {
    const index = Number(key.slice(2));
    return coin.tf[index] ? BIAS_RANK[coin.tf[index].bias] : -1;
  }
  return 0;
}

function matchesTrendFilter(coin) {
  if (filter === "all") return true;
  if (filter === "opp") return Boolean(coin.signal?.opportunity);
  if (filter === "fresh") return Boolean(coin.resonance?.opportunity);
  if (filter === "volume") return (coin.primaryRvol || 0) >= 1.5;
  return overallBias(coin.score) === filter;
}

function applyView() {
  const tbody = $("tbody");
  const sorted = [...coins].sort((a, b) => {
    const av = sortValue(a, sortKey);
    const bv = sortValue(b, sortKey);
    if (typeof av === "string") return sortDir * av.localeCompare(bv);
    return sortDir * (av - bv);
  });

  let visible = 0;
  for (const coin of sorted) {
    tbody.appendChild(coin.el);
    tbody.appendChild(coin.detailEl);
    const matchesQuery = !query || coin.sym.toLowerCase().includes(query);
    const matchesFilter = matchesTrendFilter(coin);
    const matchesSector = sectorFilter === "all" || coin.sectors.includes(sectorFilter);
    const shouldShow = matchesQuery && matchesFilter && matchesSector;
    coin.el.hidden = !shouldShow;
    coin.detailEl.hidden = !shouldShow || !coin.expanded;
    if (shouldShow) visible += 1;
  }

  $("empty").hidden = visible > 0;
  document.querySelectorAll("thead th").forEach(th => {
    th.querySelector(".arrow").textContent = th.dataset.k === sortKey ? (sortDir === 1 ? "�? : "�?) : "";
  });
}

async function refresh() {
  if (scanning) return;
  pollPrices();
  await scan();
}

function bindEvents() {
  document.querySelector("thead").addEventListener("click", event => {
    const th = event.target.closest("th");
    if (!th) return;
    const key = th.dataset.k;
    if (key === sortKey) {
      sortDir *= -1;
    } else {
      sortKey = key;
      sortDir = key === "sym" ? 1 : -1;
    }
    applyView();
  });

  $("search").addEventListener("input", event => {
    query = event.target.value.trim().toLowerCase();
    applyView();
  });

  $("sectorSel").addEventListener("change", event => {
    sectorFilter = event.target.value;
    applyView();
  });

  $("tbody").addEventListener("click", event => {
    const button = event.target.closest("[data-expand]");
    if (!button) return;
    toggleChart(button.dataset.expand);
  });

  $("tbody").addEventListener("change", event => {
    const select = event.target.closest("[data-chart-select]");
    if (!select) return;
    const coin = findCoin(select.dataset.chartSelect);
    if (!coin) return;
    coin.chartInterval = select.value;
    loadChart(coin);
  });

  $("tbody").addEventListener("wheel", event => {
    const wrap = event.target.closest(".chart-canvas-wrap");
    if (!wrap) return;
    const canvas = wrap.querySelector("[data-chart-canvas]");
    if (!canvas) return;
    event.preventDefault();
    zoomChart(canvas.dataset.chartCanvas, event);
  }, { passive: false });

  $("tbody").addEventListener("pointerdown", event => {
    const canvas = event.target.closest("[data-chart-canvas]");
    if (!canvas) return;
    beginChartDrag(canvas.dataset.chartCanvas, event);
  });

  $("tbody").addEventListener("dblclick", event => {
    const canvas = event.target.closest("[data-chart-canvas]");
    if (!canvas) return;
    resetChartPriceRange(canvas.dataset.chartCanvas, event);
  });

  $("tbody").addEventListener("pointermove", updateChartCursor);
  $("tbody").addEventListener("pointerout", event => {
    const canvas = event.target.closest("[data-chart-canvas]");
    if (!canvas || canvas.contains(event.relatedTarget)) return;
    clearChartCursor(event);
  });
  $("tbody").addEventListener("pointerleave", clearChartCursor);
  window.addEventListener("pointermove", moveChartDrag);
  window.addEventListener("pointerup", endChartDrag);
  window.addEventListener("pointercancel", endChartDrag);

  document.querySelectorAll(".segment").forEach(button => {
    button.addEventListener("click", () => {
      document.querySelectorAll(".segment").forEach(item => item.classList.remove("is-active"));
      button.classList.add("is-active");
      filter = button.dataset.f;
      applyView();
    });
  });

  $("refreshBtn").addEventListener("click", refresh);
  $("topN").addEventListener("change", async () => {
    if (scanning) return;
    await loadUniverse();
    scan();
  });

  window.addEventListener("resize", redrawOpenCharts);
}

async function boot() {
  bindEvents();
  try {
    await loadUniverse();
    scan();
    priceTimer = window.setInterval(pollPrices, PRICE_POLL_MS);
  } catch (error) {
    setConnection("err", "无法连接 Binance API");
    $("tbody").innerHTML = "";
    $("empty").hidden = false;
    $("empty").textContent = "无法连接 Binance API。请检查网络、代理或浏览器访问权限后刷新页面�?;
  }
}

window.addEventListener("beforeunload", () => {
  if (priceTimer) window.clearInterval(priceTimer);
});

boot();
