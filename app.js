"use strict";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

async function api(path, body) {
  if (window.LOCAL_API) return window.LOCAL_API.api(path, body);     // tablet version: everything runs in the page
  const opt = body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json", "X-App": "obd" }, body: JSON.stringify(body) };
  const r = await fetch(path, opt);
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
function toast(msg) {
  const t = $("toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.h); toast.h = setTimeout(() => (t.hidden = true), 3500);
}
function inr(x, dp = 0) {
  if (x == null || isNaN(x)) return "–";
  return "₹" + Number(x).toLocaleString("en-IN", { minimumFractionDigits: dp, maximumFractionDigits: dp });
}
function num(x, dp = 0) { return x == null || isNaN(x) ? "–" : Number(x).toLocaleString("en-IN", { minimumFractionDigits: dp, maximumFractionDigits: dp }); }
function dur(s) {
  if (s == null) return "–";
  s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h} h ${m} min` : m ? `${m} min` : `${s % 60} s`;
}
function when(ts) {
  const d = new Date(ts * 1000);
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short" }) + " " + d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
}
function setText(id, v) { const e = $(id); if (e && e.textContent !== String(v)) e.textContent = v; }
function setHTML(el, html) { if (typeof el === "string") el = $(el); if (el && el._h !== html) { el.innerHTML = html; el._h = html; } }

/* ---------- tabs ---------- */
let tab = "live";
function route() {
  tab = (location.hash || "#live").slice(1);
  if (!["live", "trips", "health", "hidden", "connection"].includes(tab)) tab = "live";
  document.querySelectorAll(".tab").forEach((s) => (s.hidden = s.id !== "tab-" + tab));
  document.querySelectorAll("#tabs a").forEach((a) => a.classList.toggle("on", a.dataset.tab === tab));
  refreshTab(true);
}
window.addEventListener("hashchange", route);

/* ---------- gauges ---------- */
function gauge(el, value, max, unit, ticks, warnFrom) {
  const a0 = -225, a1 = 45, r = 80, cx = 100, cy = 100;
  const pt = (deg, rr) => [cx + rr * Math.cos((deg * Math.PI) / 180), cy + rr * Math.sin((deg * Math.PI) / 180)];
  const arc = (from, to, rr) => {
    const [x0, y0] = pt(from, rr), [x1, y1] = pt(to, rr);
    return `M${x0.toFixed(1)} ${y0.toFixed(1)} A${rr} ${rr} 0 ${to - from > 180 ? 1 : 0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  };
  const f = value == null ? 0 : Math.max(0, Math.min(1, value / max));
  const ang = a0 + (a1 - a0) * f;
  const col = warnFrom && value >= warnFrom ? css("--bad") : css("--accent");
  let t = "";
  ticks.forEach((v) => {
    const d = a0 + ((a1 - a0) * v) / max, [x, y] = pt(d, 62);
    t += `<text class="gt" x="${x.toFixed(1)}" y="${(y + 3).toFixed(1)}" text-anchor="middle">${v >= 1000 ? v / 1000 : v}</text>`;
  });
  const redzone = warnFrom ? `<path d="${arc(a0 + ((a1 - a0) * warnFrom) / max, a1, r)}" stroke="${css("--bad-bg")}" stroke-width="12" fill="none"/>` : "";
  el.innerHTML = `<svg viewBox="0 0 200 170" role="img" aria-label="${unit} ${value ?? ""}">
    <path d="${arc(a0, a1, r)}" stroke="${css("--track")}" stroke-width="12" fill="none" stroke-linecap="round"/>${redzone}
    ${f > 0.002 ? `<path d="${arc(a0, ang, r)}" stroke="${col}" stroke-width="12" fill="none" stroke-linecap="round"/>` : ""}
    ${t}<text class="gv" x="100" y="112" text-anchor="middle">${value == null ? "–" : Math.round(value).toLocaleString("en-IN")}</text>
    <text class="gu" x="100" y="132" text-anchor="middle">${unit}</text></svg>`;
}

/* ---------- canvas charts ---------- */
function prep(canvas) {
  const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
  const g = canvas.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
  return [g, w, h];
}
function lineChart(canvas, series, opt = {}) {
  const [g, w, h] = prep(canvas);
  const pad = { l: 38, r: 8, t: 8, b: 18 };
  const xs = series.flatMap((s) => s.pts.map((p) => p[0]));
  const inX = (x) => (opt.x0 == null || x >= opt.x0) && (opt.x1 == null || x <= opt.x1);
  const ys = series.flatMap((s) => s.pts.filter((p) => inX(p[0])).map((p) => p[1])).filter((v) => v != null);
  canvas._ch = { series, opt };
  g.font = "10.5px -apple-system, sans-serif"; g.fillStyle = css("--muted");
  if (!xs.length || !ys.length) { g.fillText("No data yet", pad.l, h / 2); return; }
  let x0 = opt.x0 ?? Math.min(...xs), x1 = opt.x1 ?? Math.max(...xs);
  if (x1 - x0 < 1) x1 = x0 + 1;
  let y0 = opt.min ?? Math.min(...ys), y1 = opt.max ?? Math.max(...ys);
  if (opt.min == null || opt.max == null) { const span = (y1 - y0) || Math.abs(y1) || 1; if (opt.min == null) y0 -= span * 0.08; if (opt.max == null) y1 += span * 0.08; }
  if (opt.zero) { y0 = Math.min(ys.every((v) => v >= 0) ? 0 : y0, 0); y1 = Math.max(y1, 0); }
  if (opt.minSpan && y1 - y0 < opt.minSpan) { const mid = opt.zero && y0 >= 0 ? opt.minSpan / 2 : (y0 + y1) / 2; y0 = mid - opt.minSpan / 2; y1 = mid + opt.minSpan / 2; }
  const X = (v) => pad.l + ((v - x0) / (x1 - x0)) * (w - pad.l - pad.r);
  const Y = (v) => pad.t + (1 - (v - y0) / (y1 - y0)) * (h - pad.t - pad.b);
  g.strokeStyle = css("--line"); g.lineWidth = 1;
  for (let i = 0; i <= 3; i++) {
    const v = y0 + ((y1 - y0) * i) / 3, y = Math.round(Y(v)) + 0.5;
    g.beginPath(); g.moveTo(pad.l, y); g.lineTo(w - pad.r, y); g.stroke();
    g.fillText(Math.abs(y1 - y0) < 5 ? v.toFixed(2) : Math.round(v).toLocaleString("en-IN"), 2, y + 3);
  }
  if (opt.band) { g.fillStyle = css("--ok-bg"); g.fillRect(pad.l, Y(opt.band[1]), w - pad.l - pad.r, Y(opt.band[0]) - Y(opt.band[1])); }
  if (opt.xlabels) { g.fillStyle = css("--muted"); g.fillText(opt.xlabels[0], pad.l, h - 4); const tw = g.measureText(opt.xlabels[1]).width; g.fillText(opt.xlabels[1], w - pad.r - tw, h - 4); }
  series.forEach((s) => {
    g.strokeStyle = s.color; g.lineWidth = 1.8; g.lineJoin = "round"; g.beginPath();
    let pen = false, last = null;
    s.pts.forEach(([x, y]) => {
      if (y == null || (last != null && x - last > (opt.gap || 6))) { pen = false; }
      if (y == null) return;
      pen ? g.lineTo(X(x), Y(y)) : g.moveTo(X(x), Y(y)); pen = true; last = x;
    });
    g.stroke();
  });
  Object.assign(canvas._ch, { x0, x1, y0, y1, pad, w, h, X, Y });
  if (canvas._sel) {                          // drag-to-zoom selection in the pop-up
    const [a, b] = canvas._sel.map((v) => Math.max(pad.l, Math.min(w - pad.r, v)));
    g.fillStyle = css("--info-bg"); g.globalAlpha = 0.6; g.fillRect(Math.min(a, b), pad.t, Math.abs(b - a), h - pad.t - pad.b); g.globalAlpha = 1;
  }
  if (canvas._cur != null && canvas._cur >= x0 && canvas._cur <= x1) drawCursor(g, canvas, canvas._cur);
}
const fmtT = (ts) => new Date(ts * 1000).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
function nearest(pts, ts) {
  let best = null, d = Infinity;
  for (const p of pts) { if (p[1] == null) continue; const e = Math.abs(p[0] - ts); if (e < d) { d = e; best = p; } }
  return best;
}
function fmtVal(v, opt) { return v == null ? "–" : num(v, opt.dp ?? (Math.abs(v) < 10 && v % 1 ? 2 : 0)) + (opt.unit ? " " + opt.unit : ""); }
function drawCursor(g, canvas, ts) {
  const c = canvas._ch, o = c.opt;
  const rows = c.series.map((s, i) => [s, nearest(s.pts, ts), (o.names || [])[i]]).filter((r) => r[1]);
  if (!rows.length) return;
  const x = c.X(rows[0][1][0]);
  g.strokeStyle = css("--muted"); g.lineWidth = 1; g.setLineDash([3, 3]);
  g.beginPath(); g.moveTo(Math.round(x) + 0.5, c.pad.t); g.lineTo(Math.round(x) + 0.5, c.h - c.pad.b); g.stroke(); g.setLineDash([]);
  const lines = [fmtT(rows[0][1][0])];
  rows.forEach(([s, p, name]) => {
    g.fillStyle = s.color; g.beginPath(); g.arc(c.X(p[0]), c.Y(p[1]), 4, 0, Math.PI * 2); g.fill();
    g.strokeStyle = css("--surface"); g.lineWidth = 1.5; g.stroke();
    lines.push((name ? name + ": " : "") + fmtVal(p[1], o));
  });
  g.font = "600 11.5px -apple-system, sans-serif";
  const bw = Math.max(...lines.map((l) => g.measureText(l).width)) + 16, bh = lines.length * 15 + 8;
  let bx = x + 10; if (bx + bw > c.w - c.pad.r) bx = x - 10 - bw; bx = Math.max(c.pad.l, bx);
  g.fillStyle = css("--ink"); g.globalAlpha = 0.92; g.fillRect(bx, c.pad.t + 2, bw, bh); g.globalAlpha = 1;
  g.fillStyle = css("--bg");
  lines.forEach((l, i) => g.fillText(l, bx + 8, c.pad.t + 17 + i * 15));
}
function redraw(canvas) { const c = canvas._ch; if (c) lineChart(canvas, c.series, c.opt); }
/* Small charts: hover (mouse) shows a readout; click or tap opens the pop-up. */
function interactive(canvas) {
  if (canvas._wired) return; canvas._wired = true;
  canvas.style.cursor = "zoom-in";
  canvas.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || !canvas._ch || !canvas._ch.X) return;
    const c = canvas._ch, r = canvas.getBoundingClientRect(), px = e.clientX - r.left;
    canvas._cur = c.x0 + ((px - c.pad.l) / (c.w - c.pad.l - c.pad.r)) * (c.x1 - c.x0); redraw(canvas);
  });
  canvas.addEventListener("pointerleave", () => { canvas._cur = null; redraw(canvas); });
  canvas.addEventListener("click", () => { if (canvas._ch && canvas._ch.series.some((s) => s.pts.some((p) => p[1] != null))) openChartModal(canvas._ch); });
}

/* ---------- chart pop-up: big chart, readout, drag to zoom, step, highest and lowest ---------- */
let CM = null;
function openChartModal(ch) {
  let m = $("chartmodal");
  if (!m) {
    m = document.createElement("div"); m.id = "chartmodal"; m.className = "modal"; m.hidden = true;
    m.innerHTML = `<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="cm-title">
      <div class="modal-head"><h3 id="cm-title"></h3><button class="btn ghost" id="cm-close" aria-label="Close">Close</button></div>
      <canvas class="chart big" id="cm-canvas"></canvas>
      <div class="row cm-ctrl">
        <button class="btn ghost" id="cm-prev" aria-label="Previous reading">◀</button>
        <button class="btn ghost" id="cm-next" aria-label="Next reading">▶</button>
        <button class="btn ghost" id="cm-max">Highest</button>
        <button class="btn ghost" id="cm-min">Lowest</button>
        <button class="btn ghost" id="cm-reset">Show all</button>
      </div>
      <div class="cm-stats" id="cm-stats"></div>
      <p class="small muted">Drag across the chart to zoom into that stretch. Tap or hover to read a value; ◀ ▶ (or the arrow keys) step through readings.</p></div>`;
    document.body.appendChild(m);
    const cv = $("cm-canvas");
    m.addEventListener("click", (e) => { if (e.target === m) closeChartModal(); });
    $("cm-close").onclick = closeChartModal;
    $("cm-prev").onclick = () => cmStep(-1);
    $("cm-next").onclick = () => cmStep(1);
    $("cm-max").onclick = () => cmExtreme(1);
    $("cm-min").onclick = () => cmExtreme(-1);
    $("cm-reset").onclick = () => { CM.x0 = CM.full[0]; CM.x1 = CM.full[1]; cmDraw(); };
    const tsAt = (e) => { const c = cv._ch, r = cv.getBoundingClientRect(); return c.x0 + ((e.clientX - r.left - c.pad.l) / (c.w - c.pad.l - c.pad.r)) * (c.x1 - c.x0); };
    let drag = null;
    cv.addEventListener("pointerdown", (e) => { cv.setPointerCapture(e.pointerId); const r = cv.getBoundingClientRect(); drag = { x: e.clientX - r.left, ts: tsAt(e) }; });
    cv.addEventListener("pointermove", (e) => {
      const r = cv.getBoundingClientRect(), px = e.clientX - r.left;
      if (drag && Math.abs(px - drag.x) > 8) { cv._sel = [drag.x, px]; cv._cur = null; }
      else if (!drag && e.pointerType !== "mouse") return;
      else if (!drag || Math.abs(px - drag.x) <= 8) cv._cur = tsAt(e);
      redraw(cv); cmStats();
    });
    cv.addEventListener("pointerup", (e) => {
      if (drag && cv._sel) {
        const a = drag.ts, b = tsAt(e);
        if (Math.abs(b - a) > 1) { CM.x0 = Math.max(CM.full[0], Math.min(a, b)); CM.x1 = Math.min(CM.full[1], Math.max(a, b)); }
        cv._sel = null; cmDraw();
      } else if (drag) { cv._cur = drag.ts; redraw(cv); cmStats(); }
      drag = null;
    });
    document.addEventListener("keydown", (e) => {
      if (m.hidden) return;
      if (e.key === "Escape") closeChartModal();
      if (e.key === "ArrowLeft") { e.preventDefault(); cmStep(-1); }
      if (e.key === "ArrowRight") { e.preventDefault(); cmStep(1); }
    });
  }
  const series = ch.series.map((s) => ({ ...s, pts: s.pts.slice() }));
  const xs = series.flatMap((s) => s.pts.filter((p) => p[1] != null).map((p) => p[0]));
  const o = { ...ch.opt }; delete o.xlabels;
  CM = { series, opt: o, full: [Math.min(...xs), Math.max(...xs)] };
  CM.x0 = CM.full[0]; CM.x1 = CM.full[1];
  setText("cm-title", (o.title || "Chart") + (o.unit ? ` (${o.unit})` : ""));
  m.hidden = false; document.body.style.overflow = "hidden";
  $("cm-canvas")._cur = null;
  requestAnimationFrame(cmDraw);
  $("cm-close").focus();
}
function closeChartModal() { const m = $("chartmodal"); if (m) m.hidden = true; document.body.style.overflow = ""; }
function cmDraw() {
  const cv = $("cm-canvas");
  lineChart(cv, CM.series, { ...CM.opt, x0: CM.x0, x1: CM.x1, xlabels: [fmtT(CM.x0), fmtT(CM.x1)], gap: Math.max(CM.opt.gap || 6, 6) });
  cmStats();
}
function cmVisible(s) { return s.pts.filter((p) => p[1] != null && p[0] >= CM.x0 && p[0] <= CM.x1); }
function cmStats() {
  const o = CM.opt, cv = $("cm-canvas");
  let html = CM.series.map((s, i) => {
    const v = cmVisible(s); if (!v.length) return "";
    let lo = v[0], hi = v[0], sum = 0; for (const p of v) { if (p[1] < lo[1]) lo = p; if (p[1] > hi[1]) hi = p; sum += p[1]; }
    const name = (o.names || [])[i];
    return `<div><span class="sw" style="background:${s.color}"></span>${name ? esc(name) + ": " : ""}lowest <b>${esc(fmtVal(lo[1], o))}</b> at ${fmtT(lo[0])}, highest <b>${esc(fmtVal(hi[1], o))}</b> at ${fmtT(hi[0])}, average <b>${esc(fmtVal(sum / v.length, o))}</b></div>`;
  }).join("");
  const span = CM.x1 - CM.x0;
  html += `<div class="muted">Showing ${fmtT(CM.x0)} to ${fmtT(CM.x1)} (${dur(span)})${span < CM.full[1] - CM.full[0] - 1 ? ", zoomed" : ""}</div>`;
  setHTML("cm-stats", html);
}
function cmStep(dir) {
  const cv = $("cm-canvas"), v = cmVisible(CM.series[0]); if (!v.length) return;
  let i;
  if (cv._cur == null) i = dir > 0 ? 0 : v.length - 1;
  else {
    const at = v.findIndex((p) => Math.abs(p[0] - cv._cur) < 1e-6);
    if (at >= 0) i = at + dir;                                         // on a reading: move one step
    else {                                                             // between readings: nearest one in that direction
      const after = v.findIndex((p) => p[0] > cv._cur);
      i = dir > 0 ? (after < 0 ? v.length - 1 : after) : (after < 0 ? v.length - 1 : after - 1);
    }
  }
  i = Math.max(0, Math.min(v.length - 1, i));
  cv._cur = v[i][0]; redraw(cv); cmStats();
}
function cmExtreme(sign) {
  const cv = $("cm-canvas"), v = cmVisible(CM.series[0]); if (!v.length) return;
  let best = v[0]; for (const p of v) if (sign > 0 ? p[1] > best[1] : p[1] < best[1]) best = p;
  cv._cur = best[0]; redraw(cv); cmStats();
}
function barChart(canvas, items, opt = {}) {
  const [g, w, h] = prep(canvas);
  const pad = { l: 44, r: 6, t: 8, b: 20 };
  g.font = "10.5px -apple-system, sans-serif"; g.fillStyle = css("--muted");
  if (!items.length) { g.fillText("No trips yet", pad.l, h / 2); return; }
  const max = Math.max(...items.map((i) => i.v)) * 1.1 || 1;
  const bw = (w - pad.l - pad.r) / items.length;
  g.strokeStyle = css("--line");
  for (let i = 0; i <= 3; i++) {
    const v = (max * i) / 3, y = Math.round(pad.t + (1 - v / max) * (h - pad.t - pad.b)) + 0.5;
    g.beginPath(); g.moveTo(pad.l, y); g.lineTo(w - pad.r, y); g.stroke(); g.fillText(opt.fmt ? opt.fmt(v) : Math.round(v), 2, y + 3);
  }
  items.forEach((it, i) => {
    const bh = (it.v / max) * (h - pad.t - pad.b);
    g.fillStyle = css("--accent");
    const bwid = Math.min(36, Math.max(1, bw * 0.7));
    g.fillRect(pad.l + i * bw + (bw - bwid) / 2, h - pad.b - bh, bwid, bh);
    if (items.length <= 12 || i % Math.ceil(items.length / 8) === 0) { g.fillStyle = css("--muted"); const tw = g.measureText(it.label).width; g.fillText(it.label, pad.l + i * bw + (bw - tw) / 2, h - 5); }
  });
}

/* ---------- live ---------- */
let S = null;
const TILES = [
  { k: "coolant", t: "Coolant", u: "°C", max: 120, warn: 105, sub: "Normal 80 to 104 °C" },
  { k: "iat", t: "Intake air", u: "°C", max: 80 },
  { k: "load", t: "Engine load", u: "%", max: 100, dp: 0 },
  { k: "throttle", t: "Throttle", u: "%", max: 100, dp: 0 },
  { k: "map", t: "Manifold pressure", u: "kPa", max: 105, sub: "Idle vacuum 25 to 40 kPa" },
  { k: "maf", t: "Air flow", u: "g/s", max: 100, dp: 1 },
  { k: "timing", t: "Ignition advance", u: "°", dp: 1 },
  { k: "stft1", t: "Short term fuel trim", u: "%", dp: 1, trim: true },
  { k: "ltft1", t: "Long term fuel trim", u: "%", dp: 1, trim: true },
  { k: "o2_b1s1", t: "Front O2 sensor", u: "V", max: 1, dp: 2, sub: "Should swing 0.1 to 0.9 V" },
  { k: "o2_b1s2", t: "Rear O2 sensor", u: "V", max: 1, dp: 2, sub: "Steady 0.5 to 0.8 V is good" },
  { k: "fuel_status", t: "Fuel control", text: true },
  { k: "_volt", t: "Battery", u: "V", dp: 1, sub: "Running 13.4 to 14.8 V" },
  { k: "_lph", t: "Fuel flow", u: "L/h", dp: 2 },
  { k: "_kmpl", t: "Instant mileage", u: "km/l", dp: 1 },
  { k: "_cpk", t: "Cost per km", u: "", dp: 2, money: true },
  { k: "ambient", t: "Outside air", u: "°C" },
  { k: "baro", t: "Air pressure", u: "kPa" },
  { k: "evap_purge", t: "Evap purge", u: "%", max: 100, dp: 0 },
  { k: "lambda_cmd", t: "Target lambda", u: "λ", dp: 3 },
];
function tileHTML(def) {
  return `<div class="tile" id="tile-${def.k}"><div class="lbl">${esc(def.t)}</div><div class="val" id="tv-${def.k}">–</div>
    ${def.max || def.trim ? `<div class="bar"><i id="tb-${def.k}" style="width:0"></i></div>` : ""}<div class="sub2" id="ts-${def.k}">${esc(def.sub || "")}</div></div>`;
}
function renderLive() {
  if (!S) return;
  const L = S.live, D = S.derived || {};
  const v = (k) => (L[k] && !L[k].stale ? L[k].value : null);
  gauge($("g-speed"), v("speed"), 180, "km/h", [0, 40, 80, 120, 160]);
  gauge($("g-rpm"), v("rpm"), 7000, "rpm", [0, 2000, 4000, 6000], 6200);
  setText("gear", D.gear || "–");
  setText("gearnote", D.gear_note || "");
  const tiles = $("tiles");
  if (!tiles.childElementCount) tiles.innerHTML = TILES.map(tileHTML).join("");
  const extra = { _volt: S.voltage, _lph: D.fuel_lph, _kmpl: D.inst_kmpl, _cpk: D.cost_per_km };
  TILES.forEach((d) => {
    const has = d.k.startsWith("_") || L[d.k];
    $("tile-" + d.k).hidden = !has || (d.k === "_kmpl" && false);
    if (!has) return;
    const val = d.k.startsWith("_") ? extra[d.k] : v(d.k);
    $("tile-" + d.k).classList.toggle("stale", val == null);
    let txt;
    if (d.text) txt = val == null ? "–" : String(val);
    else if (d.money) txt = val == null ? "–" : inr(val, 2);
    else txt = val == null ? "–" : num(val, d.dp || 0);
    const html = d.text || d.money || val == null ? esc(txt) : `${esc(txt)}<small>${esc(d.u)}</small>`;
    setHTML($("tv-" + d.k), html);
    const b = $("tb-" + d.k);
    if (b && val != null) {
      let pct, cls = "";
      if (d.trim) { pct = Math.min(100, Math.abs(val) * 4); cls = Math.abs(val) > 20 ? "bad" : Math.abs(val) > 10 ? "warn" : ""; }
      else { pct = Math.max(0, Math.min(100, (val / d.max) * 100)); cls = d.warn && val >= d.warn ? "bad" : ""; }
      b.style.width = pct + "%"; b.className = cls;
    }
    if (d.k === "_lph") setText("ts-_lph", D.fuel_method ? "From " + D.fuel_method : "");
    if (d.k === "fuel_status" && L.fuel_status) setText("ts-fuel_status", "");
  });
  const t = S.trip;
  setText("t-km", t ? num(t.distance_km, 1) + " km" : "–");
  setText("t-fuel", t ? num(t.fuel_l, 2) + " L" : "–");
  setText("t-cost", t ? inr(t.cost, 0) : "–");
  setText("t-kmpl", t && t.kmpl ? num(t.kmpl, 1) + " km/l" : "–");
  setText("t-time", t ? dur(t.end - t.start) : "–");
  setText("t-idle", t ? dur(t.idle_s) : "–");
  setText("t-top", t ? num(t.max_speed) + " km/h" : "–");
  const hrs = t ? (t.end - t.start) / 3600 : 0;
  setText("t-avg", t && hrs > 0.005 ? num(t.distance_km / hrs) + " km/h" : "–");
  const rec = S.record;
  setText("t-record", rec && rec.max_speed ? num(rec.max_speed) + " km/h" : "–");
  setText("t-note", t ? `Trip started ${when(t.start)}. Petrol at ${inr(S.settings.fuel_price, 2)}/L. Fuel from ${D.fuel_method || "air flow"}.` : "A trip starts when the engine starts.");
  renderAllTable();
}
function renderAllTable() {
  const L = S.live;
  const rows = Object.keys(L).sort((a, b) => (L[a].pid + a).localeCompare(L[b].pid + b)).map((k) => {
    const r = L[k], age = Math.max(0, S.ts - r.ts);
    return `<tr><td class="mono">${esc(r.pid)}</td><td>${esc(r.name)}</td><td class="num"><b>${esc(typeof r.value === "number" ? num(r.value, r.value % 1 ? 2 : 0) : r.value)}</b> ${esc(r.unit)}</td><td class="num muted">${r.stale ? "stale" : age < 2 ? "now" : Math.round(age) + " s ago"}</td></tr>`;
  });
  setHTML("alltbl", `<thead><tr><th>PID</th><th>Reading</th><th class="num">Value</th><th class="num">Updated</th></tr></thead><tbody>${rows.join("") || '<tr><td colspan="4" class="muted">No data yet</td></tr>'}</tbody>`);
}
const CHARTS = [
  { k: "speed", t: "Speed", u: "km/h", c: "--accent", zero: true, span: 40 },
  { k: "rpm", t: "Engine speed", u: "rpm", c: "--accent", zero: true, span: 2000 },
  { k: "coolant", t: "Coolant", u: "°C", c: "--accent", band: [80, 104], span: 20 },
  { k: "fuel_lph", t: "Fuel flow", u: "L/h", c: "--accent", zero: true, span: 4 },
  { k: "trims", t: "Fuel trims (short, long)", u: "%", trims: true, span: 20 },
  { k: "o2s1", t: "Front O2 sensor", u: "V", c: "--accent", min: 0, max: 1 },
  { k: "map", t: "Manifold pressure", u: "kPa", c: "--accent", zero: true, span: 40 },
  { k: "load", t: "Engine load", u: "%", c: "--accent", min: 0, max: 100 },
];
let chartSrc = "live";
let recentTrips = [];
async function renderChartSources() {
  try { recentTrips = (await api("/api/trips")).trips.slice(0, 3); } catch (e) { return; }
  const btn = (id, label) => `<button data-src="${id}" class="${String(chartSrc) === String(id) ? "on" : ""}">${esc(label)}</button>`;
  setHTML("chartsrc", btn("live", "Last 5 minutes") + recentTrips.map((t, i) => btn(t.id,
    `${t.open ? "This trip" : i === 0 ? "Last trip" : when(t.start)} · ${num(t.distance_km, 1)} km`)).join(""));
}
$("chartsrc").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-src]"); if (!b) return;
  chartSrc = b.dataset.src === "live" ? "live" : +b.dataset.src;
  document.querySelectorAll("#chartsrc button").forEach((x) => x.classList.toggle("on", x === b));
  renderHistory();
});
async function renderHistory() {
  let H, opt0;
  if (chartSrc === "live") {
    H = await api("/api/history?sec=300");
    const now = Date.now() / 1000;
    opt0 = { x0: now - 300, x1: now, xlabels: ["5 min ago", "now"], gap: 6 };
    setText("charttitle", "Last 5 minutes");
  } else {
    const r = await api("/api/trip?id=" + chartSrc);
    H = r.samples || [];
    const t = r.trip || {};
    const fmt = (x) => new Date(x * 1000).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
    opt0 = H.length ? { x0: H[0].ts, x1: H[H.length - 1].ts, xlabels: [fmt(H[0].ts), fmt(H[H.length - 1].ts)], gap: 30 } : {};
    setText("charttitle", t.start ? `Trip on ${when(t.start)}: ${num(t.distance_km, 1)} km, top ${num(t.max_speed)} km/h` : "Trip");
  }
  const box = $("charts");
  if (!box.childElementCount) box.innerHTML = CHARTS.map((c) => `<div class="chartbox"><div class="lbl"><span>${c.t}</span><b id="cl-${c.k}"></b></div><canvas class="chart" id="cc-${c.k}"></canvas></div>`).join("");
  setText("histnote", H.length ? `${H.length} points${chartSrc === "live" ? "" : ", saved every 2 s"}` : chartSrc === "live" ? "Waiting for data" : "No samples saved for this trip");
  CHARTS.forEach((c) => {
    const cv = $("cc-" + c.k);
    const has = c.trims ? H.some((p) => p.stft != null) : H.some((p) => p[c.k] != null);
    cv.parentElement.hidden = !has && H.length > 0;
    const opt = { ...opt0, min: c.min, max: c.max, zero: c.zero, band: c.band, minSpan: c.span };
    if (c.trims) {
      lineChart(cv, [{ pts: H.map((p) => [p.ts, p.stft]), color: css("--accent") }, { pts: H.map((p) => [p.ts, p.ltft]), color: css("--series2") }], { ...opt, zero: true, title: c.t, unit: c.u, dp: 1, names: ["Short term", "Long term"] });
      interactive(cv);
      const l = H[H.length - 1]; setText("cl-trims", l ? `${num(l.stft, 1)} / ${num(l.ltft, 1)} %` : "");
    } else {
      lineChart(cv, [{ pts: H.map((p) => [p.ts, p[c.k]]), color: css(c.c) }], { ...opt, title: c.t, unit: c.u, dp: c.u === "V" || c.u === "L/h" ? 2 : 0 });
      interactive(cv);
      let l = H.length ? H[H.length - 1][c.k] : null;
      if (chartSrc !== "live" && c.k === "speed") l = Math.max(0, ...H.map((p) => p.speed || 0));
      setText("cl-" + c.k, l == null ? "" : `${chartSrc !== "live" && c.k === "speed" ? "top " : ""}${num(l, c.u === "V" || c.u === "L/h" ? 2 : 0)} ${c.u}`);
    }
  });
}

/* ---------- header ---------- */
function renderHeader() {
  const p = $("pill"), st = S.state;
  p.className = "pill " + (st === "live" ? "live" : st === "connecting" || st === "starting" ? "connecting" : "down");
  setText("pilltext", { live: S.sim ? "Live (simulated car)" : "Live", connecting: "Connecting", starting: "Starting", no_link: "Scanner not answering", no_car: "Car not answering" }[st] || st);
  $("mil").hidden = !S.mil;
  setText("hdrvolt", S.voltage ? `Battery ${num(S.voltage, 1)} V` : "");
  setText("hdrproto", S.info && S.info.protocol_name ? S.info.protocol_name : "");
  setText("carname", S.profile_name);
  const b = $("banner");
  if (S.sim) { b.className = "banner sim"; b.textContent = S.local ? "Demo mode with a simulated car. Open the page without ?sim to use your scanner." : "Simulated car: these numbers are made up for testing. Start the app without --sim to read your SX4."; b.hidden = false; }
  else if (st !== "live") { b.className = "banner"; b.textContent = S.state_msg || "Not connected"; b.hidden = false; }
  else b.hidden = true;
}

/* ---------- trips ---------- */
let selTrip = null;
async function renderTrips() {
  const T = await api("/api/trips");
  const k = (t, x) => `<div class="tile"><div class="lbl">${t}</div><div class="val">${inr(x.cost)}</div>
    <div class="sub2">${num(x.km, 1)} km · ${num(x.fuel_l, 2)} L</div>
    <div class="sub2">Running ${x.run_kmpl ? num(x.run_kmpl, 1) + " km/l" : "–"}</div>
    <div class="sub2">Idling ${num(x.idle_l, 2)} L · ${inr(x.idle_cost)}</div></div>`;
  const A = T.all;
  setHTML("trip-kpis", k("Last 7 days", T.week) + k("Last 30 days", T.month) + k("All time", T.all) +
    `<div class="tile"><div class="lbl">Top speed ever</div><div class="val">${T.record && T.record.max_speed ? num(T.record.max_speed) + " km/h" : "–"}</div><div class="sub2">${T.record && T.record.start ? "On " + when(T.record.start) : "No trips yet"}</div></div>` +
    `<div class="tile" title="Distance divided by the fuel burnt while moving. Idling is left out."><div class="lbl">Running mileage</div><div class="val">${A.run_kmpl ? num(A.run_kmpl, 1) + " km/l" : "–"}</div>
      <div class="sub2">Driving only · ${A.kmpl ? "with idling " + num(A.kmpl, 1) + " km/l" : "all time"}</div></div>` +
    `<div class="tile" title="Fuel burnt with the engine running and the car stopped."><div class="lbl">Idling</div><div class="val">${num(A.idle_l, 2)} L · ${inr(A.idle_cost)}</div>
      <div class="sub2">${dur(A.idle_s)} idle · ${A.idle_lph ? num(A.idle_lph, 2) + " L/h" : "– L/h"}</div></div>` +
    `<div class="tile"><div class="lbl">Trips logged</div><div class="val">${T.all.trips}</div><div class="sub2">Claimed mileage about 15 km/l</div></div>`);
  barChart($("dailychart"), T.daily.map((d) => ({ v: d.cost, label: d.date.slice(8) + "/" + d.date.slice(5, 7) })), { fmt: (v) => "₹" + Math.round(v) });
  const st = S ? S.settings : {};
  setText("pricenote", st.fuel_price ? `Petrol ${inr(st.fuel_price, 2)}/L` : "");
  setText("pricesrc", st.fuel_price ? `Now ${inr(st.fuel_price, 2)} per litre. Source: ${st.fuel_price_note || ""}.` : "");
  if (document.activeElement !== $("price") && st.fuel_price) $("price").value = st.fuel_price;
  setText("fillinfo", st.fuel_factor ? `Fuel correction factor: ${num(st.fuel_factor, 3)} (1.000 means no correction yet).` : "");
  const rows = T.trips.map((t) => `<tr data-id="${t.id}" class="${t.id === selTrip ? "sel" : ""}"><td>${when(t.start)}${t.open ? ' <span class="chip v-ok">now</span>' : ""}</td><td class="num">${num(t.distance_km, 1)} km</td><td class="num">${num(t.fuel_l, 2)} L</td><td class="num">${t.kmpl ? num(t.kmpl, 1) : "–"}</td><td class="num">${inr(t.cost)}</td></tr>`);
  setHTML("triptbl", `<thead><tr><th>Started</th><th class="num">Distance</th><th class="num">Fuel</th><th class="num">km/l</th><th class="num">Cost</th></tr></thead><tbody>${rows.join("") || '<tr><td colspan="5" class="muted">No trips yet. A trip is logged each time you drive with the app running.</td></tr>'}</tbody>`);
  if (selTrip) showTrip(selTrip, true);
}
async function showTrip(id, quiet) {
  selTrip = id;
  document.querySelectorAll("#triptbl tr[data-id]").forEach((r) => r.classList.toggle("sel", +r.dataset.id === id));
  const { trip: t, samples } = await api("/api/trip?id=" + id);
  if (!t) return;
  const kmpl = t.fuel_l > 0.05 ? t.distance_km / t.fuel_l : null;
  const box = $("tripdetail");
  const html = `<h3>Trip on ${when(t.start)}</h3>
    <div class="kv4"><div><div class="lbl">Distance</div><div class="val">${num(t.distance_km, 1)} km</div></div>
    <div><div class="lbl">Fuel</div><div class="val">${num(t.fuel_l, 2)} L</div></div>
    <div><div class="lbl">Cost</div><div class="val">${inr(t.cost)}</div></div>
    <div><div class="lbl">Mileage</div><div class="val">${kmpl ? num(kmpl, 1) + " km/l" : "–"}</div></div>
    <div><div class="lbl">Duration</div><div class="val">${dur(t.end - t.start)}</div></div>
    <div><div class="lbl">Average speed</div><div class="val">${t.moving_s > 0 ? num(t.distance_km / ((t.moving_s + t.idle_s) / 3600), 0) + " km/h" : "–"}</div></div></div>
    <dl class="kv mt"><dt>Top speed</dt><dd>${num(t.max_speed)} km/h</dd><dt>Highest rpm</dt><dd>${num(t.max_rpm)}</dd>
    <dt>Idling</dt><dd>${dur(t.idle_s)}, ${num(t.idle_fuel_l, 2)} L (${inr((t.idle_fuel_l || 0) * t.fuel_price)})</dd>
    <dt>Hottest coolant</dt><dd>${t.max_coolant != null ? num(t.max_coolant) + " °C" : "–"}</dd>
    <dt>Hard acceleration</dt><dd>${t.harsh_accel}</dd><dt>Hard braking</dt><dd>${t.harsh_brake}</dd><dt>Over 5,500 rpm</dt><dd>${t.over_rev}</dd>
    <dt>Petrol price</dt><dd>${inr(t.fuel_price, 2)}/L</dd><dt>Fuel method</dt><dd>${esc(t.method || "")}</dd></dl>
    <div class="chartbox mt"><div class="lbl"><span>Speed</span></div><canvas class="chart" id="tc-speed"></canvas></div>
    <div class="chartbox mt"><div class="lbl"><span>Engine speed</span></div><canvas class="chart" id="tc-rpm"></canvas></div>`;
  if (!quiet || box._id !== id) { box.innerHTML = html; box._id = id; }
  const lab = samples.length ? [new Date(samples[0].ts * 1000).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }), new Date(samples[samples.length - 1].ts * 1000).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })] : null;
  lineChart($("tc-speed"), [{ pts: samples.map((p) => [p.ts, p.speed]), color: css("--accent") }], { zero: true, xlabels: lab, gap: 30, title: "Speed", unit: "km/h", dp: 0 });
  lineChart($("tc-rpm"), [{ pts: samples.map((p) => [p.ts, p.rpm]), color: css("--accent") }], { zero: true, xlabels: lab, gap: 30, title: "Engine speed", unit: "rpm", dp: 0 });
  interactive($("tc-speed")); interactive($("tc-rpm"));
}
$("triptbl").addEventListener("click", (e) => { const r = e.target.closest("tr[data-id]"); if (r) showTrip(+r.dataset.id); });
$("priceform").addEventListener("submit", async (e) => {
  e.preventDefault();
  try { await api("/api/settings", { fuel_price: $("price").value }); toast("Fuel price saved"); $("price").blur(); poll(); renderTrips(); } catch (err) { toast(err.message); }
});
$("fillform").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const r = await api("/api/fillup", { litres: $("fill-l").value, price: $("fill-p").value || 0 });
    $("fill-l").value = ""; $("fill-p").value = "";
    toast(r.factor ? `Saved. Estimate was ${num(r.estimated_l, 1)} L for ${num(r.km, 0)} km; correction updated.` : "Saved. The next full-tank fill-up will calibrate the estimate.");
    renderTrips();
  } catch (err) { toast(err.message); }
});

/* ---------- health ---------- */
const VWORD = { ok: "Good", warn: "Watch", bad: "Problem", info: "Info", unknown: "Unknown" };
async function renderHealth() {
  const H = await api("/api/health");
  const col = ["--bad", "--warn", "--info", "--info", "--ok"][H.worst];
  setHTML("h-summary", `<span class="bigdot" style="background:var(${col})"></span><span class="word">${esc(H.summary)}</span>
    <span class="muted">${H.checked ? "Codes read " + when(H.checked) : "Codes not read yet"}</span>
    <button class="btn ghost" id="hrefresh" style="margin-left:auto">Read codes again</button>`);
  $("hrefresh").onclick = async () => { try { await api("/api/refresh_codes", {}); toast("Codes read"); renderHealth(); } catch (e) { toast(e.message); } };
  setHTML("h-codes", H.codes.map((c) => `<div class="card codecard ${c.kind}" style="margin-top:14px"><span class="code">${esc(c.code)}</span>
    <span class="chip ${c.kind === "pending" ? "v-warn" : "v-bad"}">${esc(c.kind)}</span><div style="margin-top:6px;font-weight:600">${esc(c.desc)}</div>
    ${c.advice ? `<div class="muted" style="margin-top:4px">${esc(c.advice)}</div>` : ""}</div>`).join(""));
  setText("h-data", H.warm_samples ? `${H.warm_samples} warm-engine readings in the last 15 minutes` : "Most checks need a warm engine and a few minutes of driving");
  setHTML("h-checks", `<thead><tr><th>Area</th><th>Check</th><th>Reading</th><th>Normal</th><th>Result</th><th>What it means</th></tr></thead><tbody>${H.checks.map((c) =>
    `<tr><td class="muted">${esc(c.area)}</td><td>${esc(c.name)}</td><td><b>${esc(c.value)}</b></td><td class="muted">${esc(c.normal)}</td><td><span class="chip v-${c.verdict}">${VWORD[c.verdict]}</span></td><td>${esc(c.explain)}</td></tr>`).join("")}</tbody>`);
  const M = H.monitors;
  setHTML("h-mon", M ? `<p class="small muted">Ignition: ${esc(M.ignition)}. Codes counted by the ECU: ${M.dtc_count}.</p><div class="mons">${M.monitors.map((m) =>
    `<div class="mon"><span>${esc(m.name)}</span>${!m.supported ? '<span class="muted">n/a</span>' : m.complete ? '<span class="chip v-ok">Done</span>' : '<span class="chip v-warn">Not yet</span>'}</div>`).join("")}</div>` : '<p class="muted">Not read yet.</p>');
  const F = H.freeze || {};
  const fk = Object.keys(F).filter((k) => k !== "dtc");
  setHTML("h-freeze", fk.length ? `<dl class="kv">${F.dtc ? `<dt>Caused by</dt><dd><b>${esc(F.dtc)}</b></dd>` : ""}${fk.map((k) => `<dt>${esc(F[k].name)}</dt><dd>${esc(F[k].value)} ${esc(F[k].unit)}</dd>`).join("")}</dl>` : '<p class="muted">No freeze frame stored.</p>');
  setHTML("h-notes", H.notes.map((n) => `<li>${esc(n)}</li>`).join(""));
}

/* ---------- hidden ---------- */
async function renderHidden() {
  const X = await api("/api/hidden");
  const vi = X.vehicle_info || {}, ad = X.adapter || {}, live = S ? S.live : {};
  const row = (k, v) => (v ? `<dt>${k}</dt><dd>${esc(v)}</dd>` : "");
  setHTML("x-info", `<dl class="kv">${row("VIN", vi.vin || "Not reported (common on Indian cars of this age)")}${row("Calibration ID", vi.calibration_id)}${row("Calibration check (CVN)", vi.cvn)}${row("ECU name", vi.ecu_name)}
    ${row("OBD standard", live.obd_standard && live.obd_standard.value)}${row("O2 sensors", live.o2_present && live.o2_present.value)}${row("Protocol", ad.protocol_name)}${row("Scanner", ad.version)}
    ${row("Engine", X.profile.engine)}${row("Gearbox", X.profile.gearbox)}${row("Distance since codes cleared", live.dist_clear && live.dist_clear.value + " km")}
    ${row("Warm-ups since codes cleared", live.warmups && String(live.warmups.value))}${row("Distance with warning light on", live.dist_mil && live.dist_mil.value + " km")}</dl>`);
  setText("x-pidcount", `${X.supported.length} PIDs supported`);
  setHTML("x-pids", `<thead><tr><th>PID</th><th>Name</th><th>Raw bytes</th><th class="num">Decoded</th></tr></thead><tbody>${X.all_pids.map((p) =>
    `<tr><td>${p.pid}</td><td style="font-family:inherit">${esc(p.name)}</td><td>${esc(p.raw || "")}</td><td class="num">${esc(p.value == null ? "" : p.value)} ${esc(p.unit)}</td></tr>`).join("")}</tbody>`);
  if (X.mode06 && X.mode06.length) {
    setHTML("x-m06", `<table class="tbl mono mt"><thead><tr><th>Test</th><th class="num">Value</th><th class="num">Min</th><th class="num">Max</th><th>Result</th></tr></thead><tbody>${X.mode06.map((r) =>
      `<tr><td>${r.mid ? "MID " + r.mid + " TID " + r.tid : "TID " + r.tid + " comp " + r.comp}</td><td class="num">${r.value}</td><td class="num">${r.min ?? ""}</td><td class="num">${r.max ?? ""}</td><td><span class="chip ${r.pass ? "v-ok" : "v-bad"}">${r.pass ? "Pass" : "Fail"}</span></td></tr>`).join("")}</tbody></table>`);
  }
  const sc = X.scan;
  $("scanprog").hidden = !sc.running;
  $("scanbar").style.width = sc.total ? (100 * sc.done) / sc.total + "%" : "0";
  $("scan").disabled = $("scan22").disabled = sc.running;
  if (document.activeElement !== $("watch")) $("watch").checked = X.watch_mfr;
  const names = { rpm: "engine speed", speed: "speed", coolant: "coolant temperature", throttle: "throttle", map: "manifold pressure", iat: "intake air", load: "load", volt: "battery voltage" };
  setHTML("x-mfr", (sc.running ? `<p class="small muted">Scanning service ${sc.service}: ${sc.done} of ${sc.total}, ${sc.found} blocks answered.</p>` : "") +
    (X.mfr.length ? X.mfr.map((b) => `<div class="block"><h4 class="mono">${esc(b.req)} <span class="muted" style="font-family:inherit;font-weight:500">from ECU ${esc(b.ecu)}, ${b.bytes.length} bytes, ${b.n_samples} reads</span></h4>
      <div class="bytes">${b.bytes.map((x) => `<div class="byte ${x.guess ? "guess" : x.changing ? "chg" : ""}" title="byte ${x.i}: ${x.dec} (min ${x.min}, max ${x.max})${x.guess ? ", follows " + names[x.guess.signal] + " r=" + x.guess.r : ""}"><span class="ix">${x.i}</span>${x.hex}</div>`).join("")}</div>
      ${b.bytes.filter((x) => x.guess).map((x) => `<div class="small" style="margin-top:4px">${x.guess.pair ? `Bytes ${x.i} and ${x.i + 1} together follow` : `Byte ${x.i} follows`} <b>${names[x.guess.signal]}</b> (match ${Math.round(Math.abs(x.guess.r) * 100)}%)</div>`).join("")}</div>`).join("")
      : `<p class="muted small">${sc.total && !sc.running ? "No manufacturer blocks answered. This ECU may only share standard OBD data." : "Not scanned yet. Takes 1 to 2 minutes with the ignition on."}</p>`));
}
$("scan").onclick = () => api("/api/scan", { service: "21" }).then(() => { toast("Scan started"); renderHidden(); }).catch((e) => toast(e.message));
$("scan22").onclick = () => api("/api/scan", { service: "22" }).then(() => { toast("Scan started"); renderHidden(); }).catch((e) => toast(e.message));
$("scanstop").onclick = () => api("/api/scan/stop", {}).then(renderHidden);
$("watch").onchange = (e) => api("/api/watch", { on: e.target.checked }).catch((er) => toast(er.message));
$("m06").onclick = async () => { $("m06").disabled = true; try { const r = await api("/api/mode06", {}); toast(r.length ? `${r.length} test results read` : "The ECU did not share test results"); renderHidden(); } catch (e) { toast(e.message); } $("m06").disabled = false; };
$("rawform").addEventListener("submit", async (e) => {
  e.preventDefault();
  const cmd = $("rawcmd").value.trim(); if (!cmd) return;
  const out = $("rawout");
  try { const r = await api("/api/raw", { cmd }); out.textContent = `> ${cmd}\n${r.lines.join("\n") || "(empty)"}\n\n` + out.textContent; }
  catch (err) { out.textContent = `> ${cmd}\n${err.message}\n\n` + out.textContent; }
});

/* ---------- connection ---------- */
async function renderConnection() {
  const log = await api("/api/log");
  const L = S.link || {};
  const t = (a, b, c) => `<div class="tile"><div class="lbl">${a}</div><div class="val">${b}</div><div class="sub2">${c || ""}</div></div>`;
  setHTML("c-tiles", t("Status", esc({ live: "Live", connecting: "Connecting", no_link: "No scanner", no_car: "No car", starting: "Starting" }[S.state] || S.state), esc(S.state_msg)) +
    t("Connected for", L.since ? dur(S.ts - L.since) : "–", `${L.connects || 0} connections this session`) +
    t("Response time", L.avg_ms ? num(L.avg_ms) + " ms" : "–", "Average per request") +
    t("Requests", num(L.requests || 0), `${num(L.no_data || 0)} no data, ${num(L.timeouts || 0)} timeouts`) +
    t("Scanner reboots", num(L.resets || 0), "Usually voltage dips while cranking") +
    t("Protocol", esc((S.info && S.info.protocol) || "–"), esc((S.info && S.info.protocol_name) || "")));
  setHTML("c-log", `<tbody>${log.slice(0, 200).map((e) => `<tr><td class="muted" style="white-space:nowrap">${when(e.ts)}</td><td><span class="chip ${e.kind === "warn" ? "v-warn" : e.kind === "error" ? "v-bad" : "v-info"}">${esc(e.kind)}</span></td><td>${esc(e.msg)}</td></tr>`).join("")}</tbody>`);
  if (document.activeElement !== $("port")) $("port").value = S.settings.port;
}
$("portform").addEventListener("submit", async (e) => { e.preventDefault(); try { await api("/api/settings", { port: $("port").value.trim() }); await api("/api/reconnect", {}); toast("Saved, reconnecting"); } catch (err) { toast(err.message); } });
$("stopapp").onclick = async () => {
  if (!confirm("Stop the dashboard and the Bluetooth bridge? Start it again with start.command.")) return;
  try { await api("/api/stop", {}); } catch (e) { /* server is going away */ }
  stopped = true;
  $("pill").className = "pill down"; setText("pilltext", "Stopped");
  const b = $("banner"); b.className = "banner"; b.textContent = "The dashboard is stopped. Double-click start.command to start it again."; b.hidden = false;
};
let stopped = false;
$("reconnect").onclick = () => api("/api/reconnect", {}).then(() => toast("Reconnecting")).catch((e) => toast(e.message));

/* ---------- loop ---------- */
async function poll() {
  try { S = await api("/api/state"); renderHeader(); if (tab === "live") renderLive(); }
  catch (e) { $("pill").className = "pill down"; setText("pilltext", "App server stopped"); }
}
let ticks = 0;
async function refreshTab(force) {
  try {
    if (tab === "live" && (force || ticks % 10 === 0)) await renderChartSources();
    if (tab === "live" && (force || (chartSrc === "live" && ticks % 2 === 0) || (chartSrc !== "live" && ticks % 15 === 0))) await renderHistory();
    if (tab === "trips" && (force || ticks % 10 === 0)) await renderTrips();
    if (tab === "health" && (force || ticks % 10 === 0)) await renderHealth();
    if (tab === "hidden" && (force || ticks % 3 === 0)) await renderHidden();
    if (tab === "connection" && (force || ticks % 3 === 0)) await renderConnection();
  } catch (e) { console.warn(e); }
}
async function loop() { if (stopped) return; ticks++; await poll(); await refreshTab(false); setTimeout(loop, 1000); }
window.addEventListener("resize", () => { clearTimeout(loop.r); loop.r = setTimeout(() => { $("charts").innerHTML = ""; refreshTab(true); }, 200); });
function setupLocal() {
  // Tablet version: the Stop button becomes Connect scanner (Chrome needs a tap to pick a Bluetooth device),
  // and the port box becomes scanner and backup controls.
  const L = window.LOCAL_API;
  const btn = $("stopapp");
  btn.textContent = "Connect scanner"; btn.title = "Choose your paired OBDII scanner";
  btn.onclick = async () => { try { await L.choosePort(); toast("Scanner chosen, connecting"); } catch (e) { if (e.name !== "NotFoundError") toast(e.message); } };
  const form = $("portform");
  form.outerHTML = `<div class="row"><button class="btn" id="pickport">Choose scanner</button><button class="btn ghost" id="exportdata">Download my data</button></div>
    <p class="small muted">Data is stored on this tablet only. Download it now and then as a backup.</p>`;
  $("pickport").onclick = btn.onclick;
  $("exportdata").onclick = () => L.exportData();
  $("c-tips").innerHTML = `<li>Pair the scanner once in Android Settings, Connections, Bluetooth (PIN 1234 or 0000), then tap Connect scanner here.</li>
    <li>Use Chrome. Samsung Internet cannot reach Bluetooth scanners.</li>
    <li>Keep this page on screen, for example in split screen next to navigation. Android pauses pages in the background and logging stops.</li>
    <li>Only one device can use the scanner at a time: close the Mac app or other OBD apps.</li>
    <li>The app reconnects by itself. A drop while cranking the engine is normal.</li>`;
}
(async () => {
  if (window.LOCAL_API) { try { await window.LOCAL_API.ready; } catch (e) { toast("Storage error: " + e.message); } setupLocal(); }
  await poll(); route(); setTimeout(loop, 1000);
})();
