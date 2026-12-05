// GBP -> ZAR tracker site. Plain JavaScript, no build step, no dependencies.
// Reads fx_prices.csv (written daily by fx_tracker.py) and renders a ranked
// table of the latest results plus a line chart of rand received over time.
"use strict";

// Fixed colour per provider (validated palette slots 1-3). Colour follows the
// provider, never its rank, so it stays the same when the order changes.
const PROVIDER_ORDER = ["Wise", "Remitly", "Revolut"];
const SVG_NS = "http://www.w3.org/2000/svg";

const state = { rows: [], providers: [], days: 0 };

// ------------------------------------------------------------------ helpers
const $ = (id) => document.getElementById(id);

function el(tag, attrs = {}, text) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

function svg(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

const nf2 = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf0 = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
const rand = (v) => "R" + nf2.format(v);
const rand0 = (v) => "R" + nf0.format(v);

const dayMs = 86400000;
const toTime = (isoDate) => Date.parse(isoDate + "T00:00:00Z");
const fmtDate = (t, opts) => new Date(t).toLocaleDateString("en-GB", { timeZone: "UTC", ...opts });
const longDate = (t) => fmtDate(t, { weekday: "short", day: "numeric", month: "short", year: "numeric" });

function colorFor(provider) {
  const i = state.providers.indexOf(provider);
  return `var(--series-${Math.min(i, 7) + 1})`;
}

// RFC 4180 CSV parser (handles quoted fields containing commas and quotes).
function parseCsv(text) {
  const out = [];
  let row = [], field = "", i = 0, quoted = false;
  while (i < text.length) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i += 2; continue; }
      if (c === '"') { quoted = false; i++; continue; }
      field += c; i++; continue;
    }
    if (c === '"') { quoted = true; i++; continue; }
    if (c === ",") { row.push(field); field = ""; i++; continue; }
    if (c === "\r") { i++; continue; }
    if (c === "\n") { row.push(field); out.push(row); row = []; field = ""; i++; continue; }
    field += c; i++;
  }
  if (field !== "" || row.length) { row.push(field); out.push(row); }
  const [header, ...body] = out;
  return body
    .filter((r) => r.length > 1)
    .map((r) => Object.fromEntries(header.map((h, j) => [h, r[j] ?? ""])));
}

const num = (v) => (v === "" || v == null ? null : Number(v));

// ------------------------------------------------------------------ loading
async function loadCsv() {
  // On GitHub Pages the CSV sits next to index.html. For a local preview served
  // from the repository root (/site/), fall back to the copy one level up.
  for (const url of ["fx_prices.csv", "../fx_prices.csv"]) {
    try {
      const res = await fetch(`${url}?v=${Date.now()}`, { cache: "no-store" });
      if (res.ok) { $("csv-link").href = url; return await res.text(); }
    } catch (_) { /* try the next location */ }
  }
  throw new Error("Could not load fx_prices.csv");
}

function prepare(raw) {
  return raw.map((r) => ({
    date: r.date,
    t: toTime(r.date),
    timestamp: r.timestamp_utc,
    weekend: r.is_weekend === "yes",
    provider: r.provider,
    rate: num(r.exchange_rate),
    mid: num(r.mid_market_rate),
    midDate: r.mid_market_date,
    fee: num(r.fee_gbp),
    paid: num(r.total_paid_gbp),
    received: num(r.amount_received_zar),
    ok: r.status === "ok" && num(r.amount_received_zar) != null,
    notes: r.notes,
  })).filter((r) => r.date && r.provider && !Number.isNaN(r.t));
}

// ------------------------------------------------------------------ latest table
function renderToday() {
  const latestT = Math.max(...state.rows.map((r) => r.t));
  const rows = state.rows.filter((r) => r.t === latestT);
  const ok = rows.filter((r) => r.ok).sort((a, b) => b.received - a.received);
  const failed = rows.filter((r) => !r.ok);
  const best = ok[0];

  const first = rows[0];
  const time = first.timestamp
    ? new Date(first.timestamp).toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" })
    : "";
  const ukToday = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
  let meta = longDate(latestT) + (time ? `, ${time} UK time` : "");
  if (first.weekend) meta += " · weekend run (some providers charge more at weekends)";
  if (first.date !== ukToday) meta += " · latest available";
  $("today-meta").textContent = meta;

  const headline = $("headline");
  headline.replaceChildren();
  if (best) {
    headline.append(`Best: ${best.provider}`, el("strong", {}, rand(best.received)));
    if (ok.length > 1) {
      const worst = ok[ok.length - 1];
      headline.append(`${rand(best.received - worst.received)} more than ${worst.provider} for the same £${nf0.format(best.paid)}`);
    }
  } else {
    headline.textContent = "No provider returned a price on this run.";
  }

  const body = $("rank-body");
  body.replaceChildren();
  ok.forEach((r, i) => {
    const tr = el("tr", r === best ? { class: "best" } : {});
    tr.append(el("td", { class: "num-col" }, String(i + 1)));

    const prov = el("td");
    const name = el("span", { class: "prov" });
    const sw = el("span", { class: "swatch", "aria-hidden": "true" });
    sw.style.background = colorFor(r.provider);
    name.append(sw, document.createTextNode(r.provider));
    if (r === best) name.append(el("span", { class: "badge" }, "✓ Best"));
    prov.append(name, el("span", { class: "detail" },
      `Rate ${r.rate?.toFixed(4) ?? "–"} · fee £${r.fee != null ? nf2.format(r.fee) : "–"}`));
    tr.append(prov);

    const amt = el("td", { class: "amt" });
    amt.append(el("span", { class: "amt-main" }, rand(r.received)));
    amt.append(el("span", { class: "detail" }, r === best ? "best price" : `−${rand(best.received - r.received)} vs best`));
    tr.append(amt);
    body.append(tr);
  });
  failed.forEach((r) => {
    const tr = el("tr", { class: "err" });
    tr.append(el("td", { class: "num-col" }, "–"));
    const td = el("td");
    td.append(el("span", { class: "prov" }, r.provider), el("span", { class: "detail" }, "No price on this run"));
    tr.append(td, el("td", { class: "amt" }, "–"));
    body.append(tr);
  });

  const midRow = rows.find((r) => r.mid != null);
  $("mid").textContent = midRow
    ? `Mid-market reference: R${midRow.mid.toFixed(4)} per £1 (ECB rate for ${longDate(toTime(midRow.midDate))}), ` +
      `so £${nf0.format(best?.paid ?? 1000)} at mid-market would be ${rand(midRow.mid * (best?.paid ?? 1000))} before any fees.`
    : "";
  $("today").hidden = false;
}

// ------------------------------------------------------------------ chart
function niceStep(range, target) {
  const raw = range / Math.max(target, 1);
  const pow = 10 ** Math.floor(Math.log10(raw));
  const m = raw / pow;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * pow;
}

function visibleRows() {
  const ok = state.rows.filter((r) => r.ok);
  if (!state.days || !ok.length) return ok;
  const latest = Math.max(...ok.map((r) => r.t));
  return ok.filter((r) => r.t > latest - state.days * dayMs);
}

function seriesFrom(rows) {
  return state.providers
    .map((p) => ({
      provider: p,
      color: colorFor(p),
      points: rows.filter((r) => r.provider === p).sort((a, b) => a.t - b.t),
    }))
    .filter((s) => s.points.length);
}

function renderLegend(series) {
  const ul = $("legend");
  ul.replaceChildren();
  for (const s of series) {
    const li = el("li");
    const key = el("span", { class: "key", "aria-hidden": "true" });
    key.style.background = s.color;
    li.append(key, document.createTextNode(s.provider));
    ul.append(li);
  }
}

function renderChart() {
  const host = $("chart");
  const rows = visibleRows();
  const series = seriesFrom(rows);
  const dates = [...new Set(rows.map((r) => r.t))].sort((a, b) => a - b);
  renderLegend(series);
  renderTable(series, dates);
  host.replaceChildren();
  hideTooltip();

  const note = $("chart-note");
  note.hidden = dates.length > 1;
  note.textContent = dates.length === 1
    ? "Only one day of data so far. The lines will build up as the daily check adds results."
    : "";
  if (!dates.length) return;

  const W = Math.max(host.clientWidth, 280);
  const H = Math.round(Math.min(340, Math.max(220, W * 0.55)));
  const m = { top: 12, right: W < 420 ? 58 : 70, bottom: 26, left: 52 };
  const iw = W - m.left - m.right;
  const ih = H - m.top - m.bottom;

  // Y scale: a line chart reads change, so it zooms to the data range.
  const vals = rows.map((r) => r.received);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi - lo < 50) { const c = (hi + lo) / 2; lo = c - 25; hi = c + 25; }
  const step = niceStep(hi - lo, ih < 200 ? 4 : 5);
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const y = (v) => m.top + ih - ((v - lo) / (hi - lo)) * ih;

  // X scale: by calendar time; a single date sits in the middle.
  const t0 = dates[0], t1 = dates[dates.length - 1];
  const x = (t) => (t1 === t0 ? m.left + iw / 2 : m.left + ((t - t0) / (t1 - t0)) * iw);

  const root = svg("svg", {
    viewBox: `0 0 ${W} ${H}`, width: W, height: H, tabindex: "0", role: "img",
    "aria-label": `Line chart of rand received for £1,000 from ${longDate(t0)} to ${longDate(t1)}. Use the left and right arrow keys to read values.`,
  });

  // Gridlines and y ticks
  for (let v = lo; v <= hi + step / 2; v += step) {
    const yy = Math.round(y(v)) + 0.5;
    root.append(svg("line", { class: v === lo ? "axis" : "grid", x1: m.left, x2: m.left + iw, y1: yy, y2: yy }));
    root.append(svg("text", { x: m.left - 8, y: yy + 4, "text-anchor": "end" }, nf0.format(v)));
  }

  // X ticks: evenly spaced dates that fit without colliding
  const maxTicks = Math.max(2, Math.floor(iw / 70));
  const span = t1 - t0;
  const fmt = span > 300 * dayMs ? { month: "short", year: "2-digit" } : { day: "numeric", month: "short" };
  const every = Math.ceil(dates.length / maxTicks);
  dates.forEach((t, i) => {
    if (i % every !== 0 && i !== dates.length - 1) return;
    if (i !== dates.length - 1 && dates.length - 1 - i < every / 2) return; // keep the last tick clear
    root.append(svg("text", { x: x(t), y: H - 6, "text-anchor": dates.length === 1 ? "middle" : i === 0 ? "start" : i === dates.length - 1 ? "end" : "middle" }, fmtDate(t, fmt)));
  });

  // Lines and end dots
  for (const s of series) {
    if (s.points.length > 1) {
      const d = s.points.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.received).toFixed(1)}`).join("");
      root.append(svg("path", { class: "line", d, stroke: s.color }));
    }
    const last = s.points[s.points.length - 1];
    root.append(svg("circle", { class: "dot", cx: x(last.t), cy: y(last.received), r: 4.5, fill: s.color }));
  }

  // Direct end labels (provider name). If any two would collide, drop them all
  // and let the legend + tooltip carry identity rather than nudging labels away.
  const ends = series
    .map((s) => { const p = s.points[s.points.length - 1]; return { s, x: x(p.t), y: y(p.received) }; })
    .sort((a, b) => a.y - b.y);
  const collide = ends.some((e, i) => i && e.y - ends[i - 1].y < 13);
  if (!collide) {
    for (const e of ends) {
      root.append(svg("text", { class: "end-label", x: e.x + 9, y: e.y + 4 }, e.s.provider));
    }
  }

  // Hover layer: crosshair snaps to the nearest date, one tooltip lists every provider.
  const cross = svg("line", { class: "crosshair", y1: m.top, y2: m.top + ih, visibility: "hidden" });
  const hoverDots = svg("g");
  root.append(cross, hoverDots);
  const hit = svg("rect", { x: m.left - 10, y: 0, width: iw + 20, height: H, fill: "transparent" });
  root.append(hit);

  let current = -1;
  const show = (i, clientX, clientY) => {
    current = i;
    const t = dates[i];
    const cx = x(t);
    cross.setAttribute("x1", cx); cross.setAttribute("x2", cx);
    cross.setAttribute("visibility", "visible");
    hoverDots.replaceChildren();
    const at = series
      .map((s) => ({ s, p: s.points.find((p) => p.t === t) }))
      .filter((a) => a.p)
      .sort((a, b) => b.p.received - a.p.received);
    for (const a of at) {
      hoverDots.append(svg("circle", { class: "dot", cx, cy: y(a.p.received), r: 5, fill: a.s.color }));
    }
    const box = root.getBoundingClientRect();
    const px = clientX ?? box.left + (cx / W) * box.width;
    const py = clientY ?? box.top + (m.top / H) * box.height;
    showTooltip(t, at, px, py);
  };
  const nearest = (clientX) => {
    const box = root.getBoundingClientRect();
    const sx = ((clientX - box.left) / box.width) * W;
    let best = 0;
    dates.forEach((t, i) => { if (Math.abs(x(t) - sx) < Math.abs(x(dates[best]) - sx)) best = i; });
    return best;
  };
  const clear = () => {
    current = -1;
    cross.setAttribute("visibility", "hidden");
    hoverDots.replaceChildren();
    hideTooltip();
  };
  hit.addEventListener("pointermove", (e) => show(nearest(e.clientX), e.clientX, e.clientY));
  hit.addEventListener("pointerdown", (e) => show(nearest(e.clientX), e.clientX, e.clientY));
  hit.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") clear(); });
  root.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const i = current < 0 ? dates.length - 1 : Math.max(0, Math.min(dates.length - 1, current + (e.key === "ArrowRight" ? 1 : -1)));
    show(i);
  });
  root.addEventListener("focus", () => show(current < 0 ? dates.length - 1 : current));
  root.addEventListener("blur", clear);

  host.append(root);
}

function showTooltip(t, at, px, py) {
  const tip = $("tooltip");
  tip.replaceChildren(el("div", { class: "tt-date" }, longDate(t)));
  for (const a of at) {
    const row = el("div", { class: "tt-row" });
    const key = el("span", { class: "key", "aria-hidden": "true" });
    key.style.background = a.s.color;
    row.append(key, el("b", {}, rand(a.p.received)), el("span", { class: "name" }, a.s.provider));
    tip.append(row);
  }
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  const pad = 8;
  let left = px + 14;
  if (left + r.width > window.innerWidth - pad) left = px - r.width - 14;
  left = Math.max(pad, left);
  let top = py - r.height - 12;
  if (top < pad) top = py + 16;
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}

function hideTooltip() { $("tooltip").hidden = true; }

function renderTable(series, dates) {
  const table = $("history-table");
  table.replaceChildren();
  const head = el("tr");
  head.append(el("th", { scope: "col" }, "Date"));
  series.forEach((s) => head.append(el("th", { scope: "col" }, s.provider)));
  table.append(el("thead"));
  table.tHead.append(head);
  const body = el("tbody");
  [...dates].reverse().forEach((t) => {
    const tr = el("tr");
    tr.append(el("th", { scope: "row" }, longDate(t)));
    series.forEach((s) => {
      const p = s.points.find((q) => q.t === t);
      tr.append(el("td", {}, p ? rand(p.received) : "–"));
    });
    body.append(tr);
  });
  table.append(body);
}

// ------------------------------------------------------------------ init
function setupRange() {
  document.querySelectorAll(".range button").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.days = Number(btn.dataset.days);
      document.querySelectorAll(".range button").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
      renderChart();
    });
  });
}

async function main() {
  try {
    state.rows = prepare(parseCsv(await loadCsv()));
    if (!state.rows.length) throw new Error("fx_prices.csv has no rows yet");
    const seen = [...new Set(state.rows.map((r) => r.provider))];
    state.providers = [...PROVIDER_ORDER.filter((p) => seen.includes(p)), ...seen.filter((p) => !PROVIDER_ORDER.includes(p))];
    $("status").hidden = true;
    renderToday();
    $("history").hidden = false;
    setupRange();
    renderChart();
    let frame = 0, lastW = $("chart").clientWidth;
    new ResizeObserver(() => {
      const w = $("chart").clientWidth;
      if (w === lastW) return;
      lastW = w;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(renderChart);
    }).observe($("chart"));
    document.addEventListener("pointerdown", (e) => { if (!$("chart").contains(e.target)) hideTooltip(); });
  } catch (err) {
    $("status").textContent = `Sorry, the price data couldn't be loaded (${err.message}).`;
  }
}

main();
