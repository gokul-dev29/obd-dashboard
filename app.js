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
  const t = $("toast"); t.textContent = msg; t.classList.add("on");
  clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("on"), 3500);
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
  if (!["live", "drive", "trips", "health", "hidden", "connection", "settings"].includes(tab)) tab = "live";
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
  // series: [{pts: [[x, y]], color, axis: "right"?, name?, unit?, dp?}]; right-axis series get their own scale
  const [g, w, h] = prep(canvas);
  const hasRight = series.some((s) => s.axis === "right");
  const pad = { l: 38, r: hasRight ? 42 : 8, t: 8, b: 18 };
  const xs = series.flatMap((s) => s.pts.map((p) => p[0]));
  const inX = (x) => (opt.x0 == null || x >= opt.x0) && (opt.x1 == null || x <= opt.x1);
  const yv = (list) => list.flatMap((s) => s.pts.filter((p) => inX(p[0])).map((p) => p[1])).filter((v) => v != null);
  let leftS = series.filter((s) => s.axis !== "right"), rightS = series.filter((s) => s.axis === "right");
  if (!yv(leftS).length && rightS.length) { leftS = rightS; rightS = []; }
  const ys = yv(leftS);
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
  let Yr = Y, r0 = y0, r1 = y1;
  const rys = yv(rightS);
  if (rys.length) {
    r0 = Math.min(...rys); r1 = Math.max(...rys); const sp = (r1 - r0) || Math.abs(r1) || 1; r0 -= sp * 0.08; r1 += sp * 0.08;
    if (rys.every((v) => v >= 0)) r0 = Math.max(r0, 0);
    Yr = (v) => pad.t + (1 - (v - r0) / (r1 - r0)) * (h - pad.t - pad.b);
  }
  const lab = (v, span) => (Math.abs(span) < 5 ? v.toFixed(2) : Math.round(v).toLocaleString("en-IN"));
  g.strokeStyle = css("--line"); g.lineWidth = 1;
  for (let i = 0; i <= 3; i++) {
    const v = y0 + ((y1 - y0) * i) / 3, y = Math.round(Y(v)) + 0.5;
    g.beginPath(); g.moveTo(pad.l, y); g.lineTo(w - pad.r, y); g.stroke();
    g.fillStyle = leftS !== series && rightS.length ? leftS[0].color : css("--muted");
    g.fillText(lab(v, y1 - y0), 2, y + 3);
    if (rys.length) { const rv = r0 + ((r1 - r0) * i) / 3, t = lab(rv, r1 - r0); g.fillStyle = rightS[0].color; g.fillText(t, w - g.measureText(t).width - 2, y + 3); }
  }
  g.fillStyle = css("--muted");
  if (opt.band) { g.fillStyle = css("--ok-bg"); g.fillRect(pad.l, Y(opt.band[1]), w - pad.l - pad.r, Y(opt.band[0]) - Y(opt.band[1])); }
  if (opt.xlabels) { g.fillStyle = css("--muted"); g.fillText(opt.xlabels[0], pad.l, h - 4); const tw = g.measureText(opt.xlabels[1]).width; g.fillText(opt.xlabels[1], w - pad.r - tw, h - 4); }
  series.forEach((s) => {
    const YY = s.axis === "right" && rys.length ? Yr : Y;
    g.strokeStyle = s.color; g.lineWidth = 1.8; g.lineJoin = "round"; g.setLineDash(s.dash || []); g.beginPath();
    let pen = false, last = null;
    s.pts.forEach(([x, y]) => {
      if (y == null || (last != null && x - last > (opt.gap || 6))) { pen = false; }
      if (y == null) return;
      pen ? g.lineTo(X(x), YY(y)) : g.moveTo(X(x), YY(y)); pen = true; last = x;
    });
    g.stroke(); g.setLineDash([]);
  });
  Object.assign(canvas._ch, { x0, x1, y0, y1, pad, w, h, X, Y, Yr: rys.length ? Yr : Y });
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
  const x = c.X(rows[0][1][0]), fx = o.fmtX || fmtT;
  g.strokeStyle = css("--muted"); g.lineWidth = 1; g.setLineDash([3, 3]);
  g.beginPath(); g.moveTo(Math.round(x) + 0.5, c.pad.t); g.lineTo(Math.round(x) + 0.5, c.h - c.pad.b); g.stroke(); g.setLineDash([]);
  const lines = [fx(rows[0][1][0])];
  rows.forEach(([s, p, name]) => {
    const YY = s.axis === "right" ? c.Yr : c.Y;
    g.fillStyle = s.color; g.beginPath(); g.arc(c.X(p[0]), YY(p[1]), 4, 0, Math.PI * 2); g.fill();
    g.strokeStyle = css("--surface"); g.lineWidth = 1.5; g.stroke();
    name = s.name || name;
    lines.push((name ? name + ": " : "") + fmtVal(p[1], { ...o, unit: s.unit ?? o.unit, dp: s.dp ?? o.dp }));
  });
  g.font = "600 11.5px -apple-system, sans-serif";
  const bw = Math.max(...lines.map((l) => g.measureText(l).width)) + 16, bh = lines.length * 15 + 8;
  let bx = x + 10; if (bx + bw > c.w - c.pad.r) bx = x - 10 - bw; bx = Math.max(c.pad.l, bx);
  g.fillStyle = css("--ink"); g.globalAlpha = 0.92; g.fillRect(bx, c.pad.t + 2, bw, bh); g.globalAlpha = 1;
  g.fillStyle = css("--bg");
  lines.forEach((l, i) => g.fillText(l, bx + 8, c.pad.t + 17 + i * 15));
}
/* pointer x inside a canvas, in the canvas's own CSS pixels (text size uses CSS zoom, which can make
   getBoundingClientRect and clientWidth disagree) */
function canvasX(canvas, clientX) {
  const r = canvas.getBoundingClientRect(), scale = canvas.clientWidth ? r.width / canvas.clientWidth : 1;
  return (clientX - r.left) / (scale || 1);
}
function redraw(canvas) { const c = canvas._ch; if (c) lineChart(canvas, c.series, c.opt); }
/* Small charts: hover (mouse) shows a readout; click or tap opens the pop-up. */
function interactive(canvas) {
  if (canvas._wired) return; canvas._wired = true;
  canvas.style.cursor = "zoom-in";
  canvas.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || !canvas._ch || !canvas._ch.X) return;
    const c = canvas._ch, px = canvasX(canvas, e.clientX);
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
        <button class="btn ghost" id="cm-zin" aria-label="Zoom in">Zoom +</button>
        <button class="btn ghost" id="cm-zout" aria-label="Zoom out">Zoom −</button>
        <button class="btn ghost" id="cm-reset">Show all</button>
      </div>
      <div class="row cm-ctrl2" id="cm-ctrl2">
        <label>Add a second signal <select id="cm-overlay" class="sel"></select></label>
        <label id="cm-cmp-wrap">Compare with another trip <select id="cm-compare" class="sel"></select></label>
      </div>
      <div class="cm-stats" id="cm-stats"></div>
      <p class="small muted" id="cm-help"></p></div>`;
    document.body.appendChild(m);
    const cv = $("cm-canvas");
    m.addEventListener("click", (e) => { if (e.target === m) closeChartModal(); });
    $("cm-close").onclick = closeChartModal;
    $("cm-prev").onclick = () => cmStep(-1);
    $("cm-next").onclick = () => cmStep(1);
    $("cm-max").onclick = () => cmExtreme(1);
    $("cm-min").onclick = () => cmExtreme(-1);
    $("cm-reset").onclick = () => { CM.x0 = CM.full[0]; CM.x1 = CM.full[1]; cmDraw(); };
    $("cm-overlay").onchange = () => { CM.overlay = $("cm-overlay").value || null; if (CM.overlay) { CM.compare = null; $("cm-compare").value = ""; } cmBuild(); };
    $("cm-compare").onchange = async () => {
      const id = $("cm-compare").value; CM.compare = null;
      if (id) { try { CM.compare = { id: +id, ...(await api("/api/trip?id=" + id)) }; } catch (e) { toast(e.message); } CM.overlay = null; $("cm-overlay").value = ""; }
      cmBuild();
    };
    const tsAt = (e) => { const c = cv._ch; return c.x0 + ((canvasX(cv, e.clientX) - c.pad.l) / (c.w - c.pad.l - c.pad.r)) * (c.x1 - c.x0); };
    const zoomTo = (center, span) => {           // keep the view inside the recorded range
      stopFling();
      const full = CM.full[1] - CM.full[0];
      span = Math.max(Math.min(span, full), Math.min(5, full));
      let a = center - span / 2, b = center + span / 2;
      if (a < CM.full[0]) { b += CM.full[0] - a; a = CM.full[0]; }
      if (b > CM.full[1]) { a -= b - CM.full[1]; b = CM.full[1]; }
      CM.x0 = Math.max(CM.full[0], a); CM.x1 = Math.min(CM.full[1], b); cmDraw();
    };
    /* Touch panning feels physical: past the ends of the data the chart resists more the further you pull
       (rubber band), a flick keeps gliding and slows like a scrolled list, and anything past an end springs
       back (critically damped, response 0.4 s). Touching again catches it wherever it is. */
    const rubber = (over, dim) => (over * dim * 0.55) / (dim + 0.55 * Math.abs(over));
    const centreLimits = (span) => {          // where the view centre may sit for this span
      const lo = CM.full[0] + span / 2, hi = CM.full[1] - span / 2;
      return lo <= hi ? [lo, hi] : [(CM.full[0] + CM.full[1]) / 2, (CM.full[0] + CM.full[1]) / 2];
    };
    const spanLimits = () => { const full = CM.full[1] - CM.full[0]; return [Math.min(5, full), full]; };
    const softView = (center, span) => {        // where the view sits while the fingers are down
      const [smin, smax] = spanLimits();
      if (span > smax) span = smax + rubber(span - smax, smax); else if (span < smin) span = smin - rubber(smin - span, smin);
      const [lo, hi] = centreLimits(span);
      if (center < lo) center = lo - rubber(lo - center, span); else if (center > hi) center = hi + rubber(center - hi, span);
      return [center, span];
    };
    const fling = { raf: 0, hist: [] };
    const stopFling = () => { cancelAnimationFrame(fling.raf); fling.raf = 0; };
    const startFling = (v) => {                 // v: how fast the view centre moves, in seconds of data per second
      stopFling();
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) {   // no glide or spring: settle at once
        const [smin, smax] = spanLimits(), s = Math.min(smax, Math.max(smin, CM.x1 - CM.x0));
        const [lo, hi] = centreLimits(s), c = Math.min(hi, Math.max(lo, (CM.x0 + CM.x1) / 2));
        CM.x0 = c - s / 2; CM.x1 = c + s / 2; cmDraw(); return;
      }
      let c = (CM.x0 + CM.x1) / 2, s = CM.x1 - CM.x0, vs = 0, last = performance.now();
      const w = 2 * Math.PI / 0.4, k = w * w, d = 2 * w;          // spring: damping ratio 1.0, response 0.4 s
      const step = (now) => {
        // stop if the pop-up closed or something else moved the view (reset, overlay, compare)
        if ($("chartmodal").hidden || CM.x0 !== fling.x0 || CM.x1 !== fling.x1) { fling.raf = 0; return; }
        const dt = Math.min(0.032, (now - last) / 1000); last = now;
        const [smin, smax] = spanLimits(), st = Math.min(smax, Math.max(smin, s));
        if (s !== st) { vs += (-k * (s - st) - d * vs) * dt; s += vs * dt; if (Math.abs(s - st) < st * 1e-4 && Math.abs(vs) < st * 1e-3) { s = st; vs = 0; } }
        const [lo, hi] = centreLimits(s), ct = Math.min(hi, Math.max(lo, c));
        const perPx = s / Math.max(1, cv._ch.w - cv._ch.pad.l - cv._ch.pad.r);
        if (c === ct) { v *= Math.pow(0.998, dt * 1000); c += v * dt; }       // glide, slowing like a scroll
        else { v += (-k * (c - ct) - d * v) * dt; c += v * dt; }               // past an end: spring back
        const settled = c === ct ? Math.abs(v) / perPx < 8 : Math.abs(c - ct) / perPx < 0.5 && Math.abs(v) / perPx < 8;
        if (settled && s === st) { c = Math.min(hi, Math.max(lo, c)); v = 0; }
        CM.x0 = fling.x0 = c - s / 2; CM.x1 = fling.x1 = c + s / 2; cmDraw();
        fling.raf = settled && s === st ? 0 : requestAnimationFrame(step);
      };
      fling.x0 = CM.x0; fling.x1 = CM.x1;
      fling.raf = requestAnimationFrame(step);
    };
    const zoomBy = (f) => zoomTo(cv._cur != null && cv._cur >= CM.x0 && cv._cur <= CM.x1 ? cv._cur : (CM.x0 + CM.x1) / 2, (CM.x1 - CM.x0) * f);
    $("cm-zin").onclick = () => zoomBy(0.5);
    $("cm-zout").onclick = () => zoomBy(2);
    /* Mouse: drag across to zoom into that stretch, hover to read.
       Touch: one finger moves the readout along the line; two fingers pinch to zoom and drag to pan. */
    const touches = new Map();
    let drag = null, pinch = null;
    cv.addEventListener("pointerdown", (e) => {
      try { cv.setPointerCapture(e.pointerId); } catch (err) { /* not capturable: fine, events still arrive */ }
      stopFling();                              // a touch catches a gliding chart where it is
      if (e.pointerType === "mouse") { drag = { x: canvasX(cv, e.clientX), ts: tsAt(e) }; return; }
      touches.set(e.pointerId, canvasX(cv, e.clientX));
      if (touches.size === 2) {
        const [x1, x2] = [...touches.values()], c = cv._ch;
        const toTs = (x) => c.x0 + ((x - c.pad.l) / (c.w - c.pad.l - c.pad.r)) * (c.x1 - c.x0);
        fling.hist = [];
        pinch = { dist: Math.max(20, Math.abs(x2 - x1)), mid: toTs((x1 + x2) / 2), span: CM.x1 - CM.x0, midPx: (x1 + x2) / 2 };
      } else if (touches.size === 1) { cv._cur = tsAt(e); redraw(cv); cmStats(); }
    });
    cv.addEventListener("pointermove", (e) => {
      if (e.pointerType === "mouse") {
        const px = canvasX(cv, e.clientX);
        if (drag && Math.abs(px - drag.x) > 8) { cv._sel = [drag.x, px]; cv._cur = null; } else cv._cur = tsAt(e);
        redraw(cv); cmStats(); return;
      }
      if (!touches.has(e.pointerId)) return;
      touches.set(e.pointerId, canvasX(cv, e.clientX));
      if (pinch && touches.size >= 2) {
        const [x1, x2] = [...touches.values()], c = cv._ch;
        const span = pinch.span * pinch.dist / Math.max(20, Math.abs(x2 - x1));
        const panTs = (((x1 + x2) / 2 - pinch.midPx) / (c.w - c.pad.l - c.pad.r)) * span;
        const [c2, s2] = softView(pinch.mid - panTs, span);
        CM.x0 = c2 - s2 / 2; CM.x1 = c2 + s2 / 2; cmDraw();
        const now = performance.now(); fling.hist.push([now, c2]);
        while (fling.hist.length > 2 && now - fling.hist[0][0] > 100) fling.hist.shift();
      } else if (touches.size === 1) { cv._cur = tsAt(e); redraw(cv); cmStats(); }
    });
    const endTouch = (e) => {
      if (e.pointerType === "mouse") {
        if (drag && cv._sel) {
          const a = drag.ts, b = tsAt(e);
          if (Math.abs(b - a) > 1) { CM.x0 = Math.max(CM.full[0], Math.min(a, b)); CM.x1 = Math.min(CM.full[1], Math.max(a, b)); }
          cv._sel = null; cmDraw();
        } else if (drag) { cv._cur = drag.ts; redraw(cv); cmStats(); }
        drag = null; return;
      }
      touches.delete(e.pointerId);
      if (touches.size < 2 && pinch) {
        // release speed from the last ~100 ms; fingers that had stopped moving give no glide
        const h = fling.hist, now = performance.now(), a = h[0], b = h[h.length - 1];
        const v = h.length >= 2 && now - b[0] < 50 && b[0] > a[0] ? ((b[1] - a[1]) / (b[0] - a[0])) * 1000 : 0;
        pinch = null; fling.hist = []; startFling(v);
      }
    };
    cv.addEventListener("pointerup", endTouch);
    cv.addEventListener("pointercancel", endTouch);
    cv.addEventListener("wheel", (e) => { e.preventDefault(); cv._cur = tsAt(e); zoomBy(e.deltaY < 0 ? 0.8 : 1.25); }, { passive: false });
    document.addEventListener("keydown", (e) => {
      if (m.hidden) return;
      if (e.key === "Escape") closeChartModal();
      if (e.key === "ArrowLeft") { e.preventDefault(); cmStep(-1); }
      if (e.key === "ArrowRight") { e.preventDefault(); cmStep(1); }
    });
  }
  const o = { ...ch.opt }; delete o.xlabels;
  CM = { base: ch.series.map((x) => ({ ...x, pts: x.pts.slice() })), opt: o, src: o.src || null, overlay: null, compare: null };
  setText("cm-title", (o.title || "Chart") + (o.unit ? ` (${o.unit})` : ""));
  // second-signal choices: everything recorded alongside this chart
  const rows = CM.src ? CM.src.rows : [];
  const opts = Object.entries(SIGNALS).filter(([k]) => k !== (CM.src && CM.src.key) && rows.some((r) => r[k] != null));
  $("cm-overlay").innerHTML = `<option value="">None</option>` + opts.map(([k, d]) => `<option value="${k}">${esc(d.t)}</option>`).join("");
  $("cm-ctrl2").hidden = !opts.length;
  $("cm-compare").innerHTML = `<option value="">None</option>`;
  $("cm-cmp-wrap").hidden = true;
  if (CM.src && SIGNALS[CM.src.key]) api("/api/trips").then((T) => {
    const list = T.trips.filter((t) => t.id !== CM.src.tripId && t.distance_km > 0.3).slice(0, 30);
    $("cm-compare").innerHTML = `<option value="">None</option>` + list.map((t) => `<option value="${t.id}">${esc(when(t.start))} · ${num(t.distance_km, 1)} km</option>`).join("");
    $("cm-cmp-wrap").hidden = !list.length;
  }).catch(() => {});
  setText("cm-help", matchMedia("(pointer: coarse)").matches
    ? "Slide one finger along the chart to read values. Pinch with two fingers to zoom, and drag with two fingers to move along. ◀ ▶ step through readings."
    : "Drag across the chart to zoom into that stretch, or use the mouse wheel. Hover to read a value; ◀ ▶ (or the arrow keys) step through readings.");
  clearTimeout(closeChartModal.t); m.classList.remove("closing");
  m.hidden = false; document.body.style.overflow = "hidden";
  $("cm-canvas")._cur = null;
  cmBuild();
  $("cm-close").focus();
}
const SIGNALS = {
  speed: { t: "Speed", u: "km/h", dp: 0 }, rpm: { t: "Engine speed", u: "rpm", dp: 0 }, coolant: { t: "Coolant", u: "°C", dp: 0 },
  fuel_lph: { t: "Fuel flow", u: "L/h", dp: 2 }, torque: { t: "Torque (estimated)", u: "Nm", dp: 0 }, power: { t: "Power (estimated)", u: "kW", dp: 0 },
  accel: { t: "Acceleration", u: "g", dp: 2 }, stft: { t: "Short term fuel trim", u: "%", dp: 1 }, ltft: { t: "Long term fuel trim", u: "%", dp: 1 },
  o2s1: { t: "Front O2 sensor", u: "V", dp: 2 }, o2s2: { t: "Rear O2 sensor", u: "V", dp: 2 }, load: { t: "Engine load", u: "%", dp: 0 },
  throttle: { t: "Throttle", u: "%", dp: 0 }, maf: { t: "Air flow", u: "g/s", dp: 1 }, map: { t: "Manifold pressure", u: "kPa", dp: 0 },
  timing: { t: "Ignition advance", u: "°", dp: 1 }, iat: { t: "Intake air", u: "°C", dp: 0 }, volt: { t: "Battery", u: "V", dp: 1 }, gear: { t: "Gear", u: "", dp: 0 },
};
const fmtEl = (s) => { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
function cmBuild() {
  let series = CM.base.map((x) => ({ ...x }));
  const o = { ...CM.opt, fmtX: null };
  if (CM.compare && CM.src) {
    // both trips from their own start: x is seconds since the trip began
    const k = CM.src.key, a0 = CM.src.rows.length ? CM.src.rows[0].ts : 0, other = CM.compare.samples || [], b0 = other.length ? other[0].ts : 0;
    series = [{ pts: CM.src.rows.map((r) => [r.ts - a0, r[k]]), color: css("--accent"), name: "This trip" },
      { pts: other.map((r) => [r.ts - b0, r[k]]), color: css("--series2"), name: "Trip on " + when(CM.compare.trip.start), dash: [5, 4] }];
    o.fmtX = (x) => "+" + fmtEl(x) + " min"; o.gap = 30;
  } else if (CM.overlay && CM.src) {
    const d = SIGNALS[CM.overlay];
    series.push({ pts: CM.src.rows.map((r) => [r.ts, r[CM.overlay]]), color: css("--series2"), axis: "right", name: d.t, unit: d.u, dp: d.dp });
    if (series.length === 2 && !series[0].name) series[0].name = CM.opt.title;
  }
  CM.series = series;
  const xs = series.flatMap((x) => x.pts.filter((p) => p[1] != null).map((p) => p[0]));
  CM.full = xs.length ? [Math.min(...xs), Math.max(...xs)] : [0, 1];
  CM.x0 = CM.full[0]; CM.x1 = CM.full[1]; CM.view = o;
  $("cm-canvas")._cur = null;
  requestAnimationFrame(cmDraw);
}
function closeChartModal() {
  const m = $("chartmodal"); if (!m || m.hidden) return;
  m.classList.add("closing"); document.body.style.overflow = "";
  clearTimeout(closeChartModal.t);
  closeChartModal.t = setTimeout(() => { m.hidden = true; m.classList.remove("closing"); }, 150);
}
function cmDraw() {
  const cv = $("cm-canvas"), o = CM.view || CM.opt, fx = o.fmtX || fmtT;
  lineChart(cv, CM.series, { ...o, x0: CM.x0, x1: CM.x1, xlabels: [fx(CM.x0), fx(CM.x1)], gap: Math.max(o.gap || 6, 6) });
  cmStats();
}
function cmVisible(s) { return s.pts.filter((p) => p[1] != null && p[0] >= CM.x0 && p[0] <= CM.x1); }
function cmStats() {
  const o = CM.view || CM.opt, cv = $("cm-canvas"), fx = o.fmtX || fmtT;
  let html = CM.series.map((s, i) => {
    const v = cmVisible(s); if (!v.length) return "";
    let lo = v[0], hi = v[0], sum = 0; for (const p of v) { if (p[1] < lo[1]) lo = p; if (p[1] > hi[1]) hi = p; sum += p[1]; }
    const name = s.name || (o.names || [])[i], so = { ...o, unit: s.unit ?? o.unit, dp: s.dp ?? o.dp };
    return `<div><span class="sw" style="background:${s.color}"></span>${name ? esc(name) + ": " : ""}lowest <b>${esc(fmtVal(lo[1], so))}</b> at ${fx(lo[0])}, highest <b>${esc(fmtVal(hi[1], so))}</b> at ${fx(hi[0])}, average <b>${esc(fmtVal(sum / v.length, so))}</b></div>`;
  }).join("");
  const span = CM.x1 - CM.x0;
  html += `<div class="muted">Showing ${fx(CM.x0)} to ${fx(CM.x1)} (${dur(span)})${span < CM.full[1] - CM.full[0] - 1 ? ", zoomed" : ""}</div>`;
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
  const hint = shiftHint(L, D); $("ecohint").hidden = !hint; setText("ecohint", hint);
  const nudge = idleNudge(L, D); $("idlenudge").hidden = !nudge; setText("idlenudge", nudge);
  const tiles = $("tiles"), cfg = tileCfg();
  if (!tiles.childElementCount) tiles.innerHTML = cfg.order.map((k) => tileHTML(TILES.find((d) => d.k === k))).join("");
  const extra = { _volt: S.voltage, _lph: D.fuel_lph, _kmpl: D.inst_kmpl, _cpk: D.cost_per_km };
  TILES.forEach((d) => {
    const has = d.k.startsWith("_") || L[d.k];
    $("tile-" + d.k).hidden = !has || cfg.hidden.has(d.k);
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
  setText("t-score", scoreText(tripScore(t)));
  setText("t-note", t ? `Trip started ${when(t.start)}. Petrol at ${inr(S.settings.fuel_price, 2)}/L. Fuel from ${D.fuel_method || "air flow"}.` : "A trip starts when the engine starts.");
  renderAllTable();
}
function renderDrive() {
  if (!S) return;
  const L = S.live, D = S.derived || {}, v = (k) => (L[k] && !L[k].stale ? L[k].value : null), t = S.trip;
  const rpm = v("rpm"), cool = v("coolant"), redline = 6200, max = 7000;
  setText("d-speed", v("speed") ?? "–");
  setText("d-rpm", rpm == null ? "– rpm" : num(rpm) + " rpm");
  setText("d-fuel", D.fuel_lph != null ? num(D.fuel_lph, 1) + " L/h" : "");
  const bar = $("d-rpmbar"); bar.style.width = Math.min(100, ((rpm || 0) / max) * 100) + "%"; bar.className = (rpm || 0) >= redline ? "hi" : "";
  setText("d-gear", D.gear || "–");
  setText("d-hint", shiftHint(L, D) || (D.gear ? "" : D.gear_note || ""));
  setText("d-cool", cool == null ? "–" : cool + " °C");
  setText("d-cool2", cool == null ? "" : cool >= 105 ? "Overheating" : cool >= 101 ? "Running hot" : cool < 80 ? "Warming up" : "Normal");
  $("d-coolbox").classList.toggle("hot", cool != null && cool >= 101);
  setText("d-trip", t ? num(t.distance_km, 1) + " km" : "–");
  setText("d-trip2", t ? `${inr(t.cost)} · ${dur(t.end - t.start)}` : "Starts with the engine");
  setText("d-kmpl", D.inst_kmpl ? num(D.inst_kmpl, 1) + " km/l" : "–");
  setText("d-kmpl2", t && t.kmpl ? `Trip ${num(t.kmpl, 1)} km/l` : "");
  const nudge = idleNudge(L, D); $("d-idle").hidden = !nudge; setText("d-idle", nudge);
}
$("d-full").onclick = () => {
  const el = document.documentElement;
  if (document.fullscreenElement) document.exitFullscreen(); else if (el.requestFullscreen) el.requestFullscreen().catch(() => toast("Full screen is not available here"));
};
/* tiles: the owner chooses which readings show and in what order (saved on this device) */
function tileCfg() {
  const c = lsGet("sx4.tiles", null), keys = TILES.map((d) => d.k);
  const order = c && Array.isArray(c.order) ? c.order.filter((k) => keys.includes(k)).concat(keys.filter((k) => !c.order.includes(k))) : keys;
  return { order, hidden: new Set((c && c.hidden) || []) };
}
function saveTileCfg(cfg) { lsSet("sx4.tiles", { order: cfg.order, hidden: [...cfg.hidden] }); $("tiles").innerHTML = ""; renderTileCfg(); if (S) renderLive(); }
function renderTileCfg() {
  const cfg = tileCfg(), name = (k) => TILES.find((d) => d.k === k).t;
  $("tilecfg").innerHTML = `<div class="card-head"><h3>Choose readings</h3><span class="row" style="margin:0"><button class="btn ghost" id="tc-reset">Reset</button><button class="btn" id="tc-done">Done</button></span></div>
    <div class="cfggrid">${cfg.order.map((k, i) => `<div class="cfgrow"><label><input type="checkbox" data-k="${k}" ${cfg.hidden.has(k) ? "" : "checked"}> ${esc(name(k))}</label>
    <button class="btn ghost" data-up="${i}" aria-label="Move ${esc(name(k))} up" ${i ? "" : "disabled"}>▲</button><button class="btn ghost" data-down="${i}" aria-label="Move ${esc(name(k))} down" ${i < cfg.order.length - 1 ? "" : "disabled"}>▼</button></div>`).join("")}</div>`;
  $("tc-done").onclick = () => ($("tilecfg").hidden = true);
  $("tc-reset").onclick = () => { lsSet("sx4.tiles", null); $("tiles").innerHTML = ""; renderTileCfg(); if (S) renderLive(); };
}
$("tilecfg").addEventListener("change", (e) => {
  const k = e.target.dataset.k; if (!k) return;
  const cfg = tileCfg(); e.target.checked ? cfg.hidden.delete(k) : cfg.hidden.add(k); saveTileCfg(cfg);
});
$("tilecfg").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-up],button[data-down]"); if (!b) return;
  const cfg = tileCfg(), i = +(b.dataset.up ?? b.dataset.down), j = b.dataset.up != null ? i - 1 : i + 1;
  [cfg.order[i], cfg.order[j]] = [cfg.order[j], cfg.order[i]]; saveTileCfg(cfg);
});
$("edittiles").onclick = () => { const p = $("tilecfg"); p.hidden = !p.hidden; if (!p.hidden) renderTileCfg(); };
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
  { k: "torque", t: "Torque (estimated)", u: "Nm", c: "--accent", zero: true, span: 40 },
  { k: "accel", t: "Acceleration", u: "g", c: "--accent", span: 0.4 },
];
/* add estimated torque, power and acceleration to recorded rows (computed, not stored) */
function addDerived(rows) {
  const curve = TBL && TBL.profile.torque_curve;
  let prev = null;
  return rows.map((r) => {
    const o = { ...r };
    o.torque = curve ? estTorque(r.load, r.rpm, curve) : null;
    o.power = powerKw(o.torque, r.rpm);
    o.accel = null;
    if (prev && r.speed != null && prev.speed != null) { const dt = r.ts - prev.ts; if (dt >= 0.4 && dt <= 5) o.accel = (r.speed - prev.speed) / 3.6 / dt / 9.81; }
    if (r.speed != null) prev = r;
    return o;
  });
}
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
let historyToken = 0;
async function renderHistory() {
  const token = ++historyToken, src = chartSrc;
  let H, opt0;
  if (src === "live") {
    H = addDerived(await api("/api/history?sec=300"));
    if (token !== historyToken || src !== chartSrc) return;      // a newer request (or a trip) took over
    const now = Date.now() / 1000;
    opt0 = { x0: now - 300, x1: now, xlabels: ["5 min ago", "now"], gap: 6 };
    setText("charttitle", "Last 5 minutes");
  } else {
    const r = await api("/api/trip?id=" + src);
    if (token !== historyToken || src !== chartSrc) return;
    H = addDerived(r.samples || []);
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
      lineChart(cv, [{ pts: H.map((p) => [p.ts, p.stft]), color: css("--accent") }, { pts: H.map((p) => [p.ts, p.ltft]), color: css("--series2") }], { ...opt, zero: true, title: c.t, unit: c.u, dp: 1, names: ["Short term", "Long term"], src: { rows: H, key: "trims", tripId: chartSrc === "live" ? null : chartSrc } });
      interactive(cv);
      const l = H[H.length - 1]; setText("cl-trims", l ? `${num(l.stft, 1)} / ${num(l.ltft, 1)} %` : "");
    } else {
      lineChart(cv, [{ pts: H.map((p) => [p.ts, p[c.k]]), color: css(c.c) }], { ...opt, title: c.t, unit: c.u, dp: c.u === "V" || c.u === "L/h" || c.u === "g" ? 2 : 0, src: { rows: H, key: c.k, tripId: chartSrc === "live" ? null : chartSrc } });
      interactive(cv);
      let l = H.length ? H[H.length - 1][c.k] : null;
      if (chartSrc !== "live" && c.k === "speed") l = Math.max(0, ...H.map((p) => p.speed || 0));
      setText("cl-" + c.k, l == null ? "" : `${chartSrc !== "live" && c.k === "speed" ? "top " : ""}${num(l, c.u === "V" || c.u === "L/h" || c.u === "g" ? 2 : 0)} ${c.u}`);
    }
  });
}

/* ---------- header ---------- */
function renderHeader() {
  const p = $("pill"), st = S.state;
  p.className = "pill " + (st === "live" ? "live" : st === "connecting" || st === "starting" ? "connecting" : "down");
  setText("pilltext", { live: S.sim ? "Live (simulated car)" : "Live", connecting: "Connecting", starting: "Starting", no_link: "Scanner not answering", no_car: "Car not answering", stopped: "Stopped" }[st] || st);
  const pb = $("pausebtn"); if (pb) pb.hidden = st === "stopped";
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
  if (document.activeElement !== $("autoprice")) $("autoprice").checked = !!st.auto_price;
  setText("fillinfo", st.fuel_factor ? `Fuel correction factor: ${num(st.fuel_factor, 3)} (1.000 means no correction yet).` : "");
  const rows = T.trips.map((t) => `<tr data-id="${t.id}" class="${t.id === selTrip ? "sel" : ""}"><td>${when(t.start)}${t.open ? ' <span class="chip v-ok">now</span>' : ""}</td><td class="num">${num(t.distance_km, 1)} km</td><td class="num">${num(t.fuel_l, 2)} L</td><td class="num">${t.kmpl ? num(t.kmpl, 1) : "–"}</td><td class="num">${inr(t.cost)}</td><td class="num score">${tripScore(t) ? tripScore(t).score : "–"}</td></tr>`);
  setHTML("triptbl", `<thead><tr><th>Started</th><th class="num">Distance</th><th class="num">Fuel</th><th class="num">km/l</th><th class="num">Cost</th><th class="num">Score</th></tr></thead><tbody>${rows.join("") || '<tr><td colspan="6" class="muted">No trips yet. A trip is logged each time you drive with the app running.</td></tr>'}</tbody>`);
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
    <dt>Driving score</dt><dd>${(() => { const sc = tripScore(t); return sc ? esc(scoreText(sc)) + Object.entries(sc.parts).filter(([, v]) => v >= 1).map(([k, v]) => ` · ${esc(k)} −${Math.round(v)}`).join("") : "–"; })()}</dd>
    <dt>Petrol price</dt><dd>${inr(t.fuel_price, 2)}/L</dd><dt>Fuel method</dt><dd>${esc(t.method || "")}</dd></dl>
    <div class="chartbox mt"><div class="lbl"><span>Speed</span></div><canvas class="chart" id="tc-speed"></canvas></div>
    <div class="chartbox mt"><div class="lbl"><span>Engine speed</span></div><canvas class="chart" id="tc-rpm"></canvas></div>`;
  if (!quiet || box._id !== id) { box.innerHTML = html; box._id = id; }
  const lab = samples.length ? [new Date(samples[0].ts * 1000).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }), new Date(samples[samples.length - 1].ts * 1000).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })] : null;
  lineChart($("tc-speed"), [{ pts: samples.map((p) => [p.ts, p.speed]), color: css("--accent") }], { zero: true, xlabels: lab, gap: 30, title: "Speed", unit: "km/h", dp: 0, src: { rows: samples, key: "speed", tripId: id } });
  lineChart($("tc-rpm"), [{ pts: samples.map((p) => [p.ts, p.rpm]), color: css("--accent") }], { zero: true, xlabels: lab, gap: 30, title: "Engine speed", unit: "rpm", dp: 0, src: { rows: samples, key: "rpm", tripId: id } });
  interactive($("tc-speed")); interactive($("tc-rpm"));
}
$("triptbl").addEventListener("click", (e) => { const r = e.target.closest("tr[data-id]"); if (r) showTrip(+r.dataset.id); });
$("priceform").addEventListener("submit", async (e) => {
  e.preventDefault();
  try { await api("/api/settings", { fuel_price: $("price").value }); toast("Fuel price saved"); $("price").blur(); poll(); renderTrips(); } catch (err) { toast(err.message); }
});
$("autoprice").onchange = async (e) => { try { await api("/api/settings", { auto_price: e.target.checked }); if (e.target.checked) await api("/api/price/refresh", {}); await poll(); renderTrips(); toast(e.target.checked ? "Daily price updates on" : "Daily price updates off"); } catch (err) { toast(err.message); } };
$("pricenow").onclick = async () => { try { const s2 = await api("/api/price/refresh", {}); await poll(); renderTrips(); toast(`Petrol ${inr(s2.fuel_price, 2)} per litre (${s2.price_date})`); } catch (err) { toast(err.message); } };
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
  renderLean();
}

/* ---------- performance: estimated torque and power, acceleration, g-force, launch timer ---------- */
const PERF = { lastV: null, lastT: null, acc: null, trip: null, peakA: 0, peakB: 0, launch: makeLaunchTimer(), launchMsg: "", motion: null, zero: null, trail: [] };
function perfUpdate() {
  if (!S || !TBL) return null;
  const L = S.live, v = (k) => (L[k] && !L[k].stale ? L[k].value : null), sp = L.speed && !L.speed.stale ? L.speed : null;
  const curve = TBL.profile.torque_curve, rpm = v("rpm"), tq = estTorque(v("load"), rpm, curve), kw = powerKw(tq, rpm);
  const tripId = S.trip ? S.trip.id : null;
  if (tripId !== PERF.trip) { PERF.trip = tripId; PERF.peakA = 0; PERF.peakB = 0; }
  if (sp && sp.ts !== PERF.lastT) {
    if (PERF.lastT != null) {
      const dt = sp.ts - PERF.lastT;
      if (dt >= 0.25 && dt <= 3) {
        const a = (sp.value - PERF.lastV) / 3.6 / dt / 9.81;
        PERF.acc = PERF.acc == null ? a : PERF.acc * 0.5 + a * 0.5;
        if (S.trip) { PERF.peakA = Math.max(PERF.peakA, PERF.acc); PERF.peakB = Math.min(PERF.peakB, PERF.acc); }
      }
    }
    PERF.lastT = sp.ts; PERF.lastV = sp.value;
    const r = PERF.launch(sp.ts, sp.value);
    if (r.done) {
      const best = lsGet("sx4.best100", null);
      if (!best || r.done.t100 < best) lsSet("sx4.best100", r.done.t100);
      PERF.launchMsg = `${r.done.t100.toFixed(1)} s` + (r.done.t60 ? ` (0 to 60 in ${r.done.t60.toFixed(1)} s)` : "");
      toast("0 to 100 km/h in " + r.done.t100.toFixed(1) + " s");
    }
    PERF.launchState = r;
  }
  if (S.state !== "live" || !sp) PERF.acc = null;
  return { tq, kw, rpm };
}
function launchText() {
  const r = PERF.launchState, best = lsGet("sx4.best100", null);
  const now = r && r.phase === "running" ? `timing ${r.elapsed.toFixed(1)} s` : r && r.phase === "armed" ? "ready: pull away" : PERF.launchMsg || "–";
  return [now, best ? `best ${best.toFixed(1)} s` : "starts from a full stop"];
}
/* the tablet's own motion sensor: real g-forces, including cornering, which OBD cannot report */
window.addEventListener("devicemotion", (e) => {
  const a = e.acceleration; if (!a || a.x == null) return;
  const ang = (screen.orientation && screen.orientation.angle) || 0;
  // screen facing the driver: sideways is the screen's horizontal axis, forward is into the screen
  let side = ang === 90 ? -a.y : ang === 270 ? a.y : ang === 180 ? -a.x : a.x;
  let fwd = -(a.z || 0);
  const m = PERF.motion || { side: 0, fwd: 0 };
  PERF.motion = { side: m.side * 0.8 + (side / 9.81) * 0.2, fwd: m.fwd * 0.8 + (fwd / 9.81) * 0.2, ts: Date.now() };
});
function gNow() {
  const z = PERF.zero || { side: 0, fwd: 0 };
  if (PERF.motion && Date.now() - PERF.motion.ts < 2000) return { side: PERF.motion.side - z.side, fwd: PERF.motion.fwd - z.fwd, src: "sensor" };
  return PERF.acc == null ? null : { side: 0, fwd: PERF.acc, src: "speed" };
}
function renderPerf(p) {
  if (!p) return;
  const peakT = TBL.profile.peak_torque_nm, peakP = TBL.profile.peak_power_kw;
  gauge($("g-torque"), p.tq, 160, "Nm torque (estimated)", [0, 40, 80, 120, 160]);
  gauge($("g-power"), p.kw, 90, p.kw != null ? `kW power (${Math.round(p.kw * 1.341)} hp, est.)` : "kW power (estimated)", [0, 30, 60, 90]);
  const a = PERF.acc, bar = $("accbar");
  if (a == null) { bar.style.width = "0"; setText("accval", "–"); }
  else {
    const w = Math.min(50, (Math.abs(a) / 0.6) * 50);
    bar.style.left = a >= 0 ? "50%" : 50 - w + "%"; bar.style.width = w + "%"; bar.className = a < 0 ? "brake" : "";
    setText("accval", (a >= 0 ? "+" : "−") + Math.abs(a).toFixed(2) + " g");
  }
  setText("accpeak", S.trip ? `peak this trip +${PERF.peakA.toFixed(2)} g / −${Math.abs(PERF.peakB).toFixed(2)} g` : "");
  const [lt, lb] = launchText(); setText("launchval", lt); setText("launchbest", lb);
}
function renderDrivePerf(p) {
  if (!p) return;
  const peakT = TBL.profile.peak_torque_nm, peakP = TBL.profile.peak_power_kw;
  $("d-tqbar").style.width = p.tq == null ? "0" : Math.min(100, (p.tq / peakT) * 100) + "%";
  $("d-pwbar").style.width = p.kw == null ? "0" : Math.min(100, (p.kw / peakP) * 100) + "%";
  setText("d-tq", p.tq == null ? "–" : `${Math.round(p.tq)} Nm of ${peakT}`);
  setText("d-pw", p.kw == null ? "–" : `${p.kw.toFixed(0)} kW (${Math.round(p.kw * 1.341)} hp) of ${peakP}`);
  const g = gNow(), dot = $("gdot");
  $("gzero").hidden = !(PERF.motion && Date.now() - PERF.motion.ts < 2000);
  if (!g) { dot.setAttribute("cx", 75); dot.setAttribute("cy", 75); setText("d-gtext", "–"); }
  else {
    const k = 45 / 0.5, x = 75 + Math.max(-68, Math.min(68, g.side * k)), y = 75 - Math.max(-68, Math.min(68, g.fwd * k));
    dot.setAttribute("cx", x.toFixed(1)); dot.setAttribute("cy", y.toFixed(1));
    PERF.trail.push(`${x.toFixed(1)},${y.toFixed(1)}`); if (PERF.trail.length > 12) PERF.trail.shift();
    $("gtrail").setAttribute("points", PERF.trail.join(" "));
    setText("d-gtext", `Forward ${g.fwd >= 0 ? "+" : "−"}${Math.abs(g.fwd).toFixed(2)} g` + (g.src === "sensor" ? ` · Side ${Math.abs(g.side).toFixed(2)} g ${g.side < 0 ? "(left)" : g.side > 0 ? "(right)" : ""}` : ""));
    setText("gsrc", g.src === "sensor" ? "From the tablet's motion sensor" : "Forward and braking from road speed");
  }
  setText("d-launch", launchText().join(" · "));
}
$("gzero").onclick = () => { if (PERF.motion) { PERF.zero = { side: PERF.motion.side, fwd: PERF.motion.fwd }; toast("Level set. Do this with the car stopped."); } };

/* ---------- themes and the Settings page ---------- */
const SKINS = [
  { k: "graphite", t: "Graphite", d: "Charcoal and green; follows light or dark", c: ["#111413", "#f4f5f3", "#2bb394"] },
  { k: "navy", t: "Midnight blue", d: "Deep navy with cyan", c: ["#0b1320", "#121d2e", "#35b6e8"] },
  { k: "amber", t: "Racing amber", d: "Near-black with amber", c: ["#0d0d0c", "#171614", "#f39c12"] },
  { k: "night", t: "Night drive", d: "Black with dim red, for dark roads", c: ["#000000", "#0a0a0a", "#e0473a"] },
  { k: "sun", t: "Sunlight", d: "High contrast for bright sun", c: ["#ffffff", "#000000", "#0047ab"] },
];
function applyTheme() {
  const r = document.documentElement, h = new Date().getHours();
  let skin = lsGetEarly("sx4.skin", "graphite");
  if (lsGetEarly("sx4.night", "off") === "on" && (h >= 19 || h < 6)) skin = "night";
  const mode = lsGetEarly("sx4.mode", "auto");
  const before = r.dataset.skin + (r.dataset.theme || "") + r.style.zoom;
  r.dataset.skin = skin;
  if (mode === "auto") delete r.dataset.theme; else r.dataset.theme = mode;
  r.style.zoom = lsGetEarly("sx4.size", "1");
  if (before !== r.dataset.skin + (r.dataset.theme || "") + r.style.zoom) {   // colours changed: redraw canvases
    const ch = $("charts"); if (ch) ch.innerHTML = "";
    if (S) { refreshTab(true); if (tab === "live") renderLive(); }
  }
}
function renderSettings() {
  const skin = lsGetEarly("sx4.skin", "graphite");
  setHTML("themepick", SKINS.map((x) => `<button class="tp ${x.k === skin ? "on" : ""}" data-skin="${x.k}" aria-pressed="${x.k === skin}">
    <span class="chip3">${x.c.map((c) => `<i style="background:${c}"></i>`).join("")}</span><b>${x.t}</b><small>${x.d}</small></button>`).join(""));
  const seg = (id, val) => document.querySelectorAll(`#${id} button`).forEach((b) => b.classList.toggle("on", b.dataset.v === String(val)));
  seg("seg-mode", lsGetEarly("sx4.mode", "auto")); seg("seg-night", lsGetEarly("sx4.night", "off"));
  seg("seg-size", lsGetEarly("sx4.size", "1")); seg("seg-sound", soundOn ? "on" : "off");
  if (S) renderFuelSettings();
}
function renderFuelSettings() {
  const st = S.settings || {};
  setText("pricesrc", st.fuel_price ? `Now ${inr(st.fuel_price, 2)} per litre. Source: ${st.fuel_price_note || ""}.` : "");
  if (document.activeElement !== $("price") && st.fuel_price) $("price").value = st.fuel_price;
  if (document.activeElement !== $("autoprice")) $("autoprice").checked = !!st.auto_price;
  setText("fillinfo", st.fuel_factor ? `Fuel correction factor: ${num(st.fuel_factor, 3)} (1.000 means no correction yet).` : "");
  if (document.activeElement !== $("port") && st.port) $("port").value = st.port;
}
$("themepick").addEventListener("click", (e) => { const b = e.target.closest("[data-skin]"); if (!b) return; lsSet("sx4.skin", b.dataset.skin); applyTheme(); renderSettings(); });
for (const [id, key] of [["seg-mode", "sx4.mode"], ["seg-night", "sx4.night"], ["seg-size", "sx4.size"]])
  $(id).addEventListener("click", (e) => { const b = e.target.closest("button[data-v]"); if (!b) return; lsSet(key, b.dataset.v); applyTheme(); renderSettings(); });
$("seg-sound").addEventListener("click", (e) => { const b = e.target.closest("button[data-v]"); if (!b) return; soundOn = b.dataset.v === "on"; lsSet("sx4.sound", soundOn); paintSound(); renderSettings(); if (soundOn) beep("info"); });
$("setnav").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-set]"); if (!b) return;
  document.querySelectorAll("#setnav button").forEach((x) => x.classList.toggle("on", x === b));
  document.querySelectorAll(".setpanel").forEach((p) => (p.hidden = p.dataset.panel !== b.dataset.set));
});
setInterval(applyTheme, 60000);           // night drive switches on at 7 pm by itself

/* ---------- eco tips: shift hint, idling cost, driving score ---------- */
let TBL = null;
fetch("obd-tables.json", { cache: "no-cache" }).then((r) => r.json()).then((t) => (TBL = t)).catch(() => {});
function shiftHint(L, D) {
  const v = (k) => (L[k] && !L[k].stale ? L[k].value : null);
  return shiftAdvice(D.gear, v("rpm"), v("throttle"), v("speed"), TBL && TBL.profile.gear_ratios);
}
const IDLE = { since: null };
function idleTrack() {               // runs on every poll, whatever tab is open
  if (!S) return;
  const L = S.live, v = (k) => (L[k] && !L[k].stale ? L[k].value : null);
  if (S.state === "live" && (v("speed") ?? 1) === 0 && (v("rpm") || 0) > 300) { if (IDLE.since == null) IDLE.since = Date.now() / 1000; }
  else IDLE.since = null;
}
function idleNudge(L, D) {
  if (IDLE.since == null) return "";
  const secs = Date.now() / 1000 - IDLE.since;
  if (secs < 60) return "";
  const cost = (D.fuel_lph || 0.8) * secs / 3600 * (S.settings.fuel_price || 0);
  return `Idling ${dur(secs)}: ${inr(cost, 2)} so far. Switch off if you will wait more than a minute.`;
}
const scoreText = (sc) => (sc == null ? "–" : `${sc.score}${sc.score >= 85 ? " (smooth)" : sc.score >= 65 ? " (fair)" : " (harsh)"}`);

/* ---------- alerts: banner + sound + vibration ---------- */
let audioCtx = null, soundOn = lsGetEarly("sx4.sound", true);
function lsGetEarly(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
function unlockAudio() {          // browsers only allow sound after a tap; any tap on the page unlocks it
  try { if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)(); if (audioCtx.state === "suspended") audioCtx.resume(); } catch (e) {}
}
document.addEventListener("pointerdown", unlockAudio, { capture: true });
function beep(kind) {
  if (!soundOn) return;
  unlockAudio(); if (!audioCtx) return;
  const notes = kind === "critical" ? [[880, 0], [660, 0.22], [880, 0.44], [660, 0.66]] : kind === "warn" ? [[740, 0], [990, 0.18]] : [[660, 0]];
  for (const [f, at] of notes) {
    const o = audioCtx.createOscillator(), g = audioCtx.createGain(), t0 = audioCtx.currentTime + at;
    o.type = "square"; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.35, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.18);
    o.connect(g).connect(audioCtx.destination); o.start(t0); o.stop(t0 + 0.2);
  }
  if (navigator.vibrate && (!navigator.userActivation || navigator.userActivation.hasBeenActive)) navigator.vibrate(kind === "critical" ? [300, 150, 300, 150, 300] : [200]);
}
const AL = { active: null, acked: {}, since: {}, known: null, fresh: new Set(), milSeen: false, milOn: false, lastBeep: 0 };
function alertRules() {
  const L = S.live, v = (k) => (L[k] && !L[k].stale ? L[k].value : null);
  const out = [], rpm = v("rpm") || 0, cool = v("coolant"), volt = S.voltage, t = Date.now() / 1000;
  const held = (id, cond, secs) => { if (!cond) { delete AL.since[id]; return false; } AL.since[id] = AL.since[id] || t; return t - AL.since[id] >= secs; };
  if (S.state !== "live") AL.since = {};
  if (S.state === "live") {
    if (cool != null && cool >= 105) out.push({ id: "hot", kind: "critical", text: `Engine overheating: coolant ${cool} °C. Pull over safely, switch off and let it cool. Do not open the radiator cap hot.` });
    else if (cool != null && cool >= 101) out.push({ id: "warm", kind: "warn", text: `Engine running hot: coolant ${cool} °C. Ease off and watch the temperature.` });
    if (held("lowv", rpm > 400 && volt && volt < 12.8, 30)) out.push({ id: "lowv", kind: "warn", text: `Battery not charging: ${volt.toFixed(1)} V with the engine running. Check the alternator belt and the battery light.` });
    if (held("highv", volt && volt > 15.2, 10)) out.push({ id: "highv", kind: "warn", text: `Charging voltage too high: ${volt.toFixed(1)} V. The voltage regulator may be faulty.` });
    if (rpm > 6000) out.push({ id: "rev", kind: "info", text: `Over-revving: ${num(rpm)} rpm. Change up.` });
    const lt = v("ltft1");
    if (held("lean", lt != null && lt > 25 && (cool || 0) >= 75, 20)) out.push({ id: "lean", kind: "info", text: `Fuel trim very lean (${lt.toFixed(1)}%). A P0171 code may follow; run the lean test on the Health page.` });
  }
  // New fault codes: compare code sets, and only after the first read of this session, so codes that
  // were already stored never raise an alert. The alert stays until OK is tapped.
  const codes = S.dtc_codes || [];
  if (S.dtc_checked != null) {
    if (AL.known == null) { AL.known = new Set(codes); AL.milSeen = !!S.mil; }
    else {
      for (const c of codes) if (!AL.known.has(c)) AL.fresh.add(c);
      if (S.mil && !AL.milSeen) AL.milOn = true;
    }
  }
  if (AL.fresh.size || AL.milOn) {
    const list = [...AL.fresh];
    out.push({ id: "dtc:" + list.join(",") + (AL.milOn ? ":mil" : ""), kind: "warn", sticky: true,
      text: (list.length ? `New fault code ${list.join(", ")}` : "The check engine light came on") + ". Open the Health page for details." });
  }
  return out;
}
function runAlerts() {
  if (!S) return;
  const list = alertRules(), ids = new Set(list.map((a) => a.id));
  for (const id of Object.keys(AL.acked)) if (!ids.has(id)) delete AL.acked[id];      // re-arm once a condition clears
  const order = { critical: 0, warn: 1, info: 2 };
  const top = list.filter((a) => !AL.acked[a.id]).sort((a, b) => order[a.kind] - order[b.kind])[0] || null;
  const bar = $("alertbar"), t = Date.now() / 1000;
  if (!top) { bar.classList.remove("on"); bar.setAttribute("aria-hidden", "true"); AL.active = null; return; }
  const isNew = !AL.active || AL.active.id !== top.id;
  AL.active = top;
  bar.classList.add("on"); bar.removeAttribute("aria-hidden"); bar.classList.toggle("critical", top.kind === "critical");
  setText("alerttext", top.text);
  if (isNew || (top.kind === "critical" && t - AL.lastBeep > 3)) { beep(top.kind); AL.lastBeep = t; }
}
$("alertok").onclick = () => {
  if (AL.active && AL.active.sticky) { for (const c of AL.fresh) AL.known.add(c); AL.fresh.clear(); if (AL.milOn) { AL.milOn = false; AL.milSeen = true; } }
  else if (AL.active) AL.acked[AL.active.id] = true;
  runAlerts();
};
function paintSound() { const b = $("soundbtn"); b.textContent = soundOn ? "Sound on" : "Sound off"; b.classList.toggle("off", !soundOn); }
$("soundbtn").onclick = () => { soundOn = !soundOn; lsSet("sx4.sound", soundOn); paintSound(); if (soundOn) beep("info"); };
paintSound();

/* ---------- lean test: compares fuel trims at idle and at 2,500 rpm ---------- */
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
const LT = { phase: null, idle: [], high: [], t0: 0, inBand: 0, lastTs: 0, msg: "" };
const LT_IDLE_S = 45, LT_HIGH_S = 30, LT_TIMEOUT_S = 150;
function leanTick() {
  if (!LT.phase || !S) return;
  const L = S.live, v = (k) => (L[k] && !L[k].stale ? L[k].value : null), t = Date.now() / 1000, el = t - LT.t0;
  const rpm = v("rpm"), st = v("stft1"), lt = v("ltft1"), ts = L.stft1 ? L.stft1.ts : 0;
  if (S.state !== "live") { LT.msg = "Waiting for the car to answer..."; return; }
  if (LT.phase === "check") {
    const miss = [];
    if ((v("coolant") ?? 0) < 75) miss.push(`warm the engine (coolant ${v("coolant") ?? "?"} °C, needs 75 °C)`);
    if ((v("speed") ?? 1) > 0) miss.push("stop the car");
    if (!String(v("fuel_status") || "").includes("Closed loop")) miss.push("let it idle until fuel control is closed loop");
    if (st == null || lt == null) miss.push("waiting for fuel trim readings");
    LT.msg = miss.length ? "Before starting: " + miss.join(", ") + "." : "";
    if (!miss.length) { LT.phase = "idle"; LT.t0 = t; LT.idle = []; }
    return;
  }
  const fresh = ts && ts !== LT.lastTs && st != null && lt != null;
  if (fresh) LT.lastTs = ts;
  if (LT.phase === "idle") {
    if (fresh && rpm != null && rpm < 1100) LT.idle.push(st + lt);
    LT.msg = `Step 1 of 2: let it idle, do not touch the accelerator. ${Math.max(0, Math.ceil(LT_IDLE_S - el))} s left.`;
    if (el >= LT_IDLE_S) {
      if (LT.idle.length < 8) { LT.phase = null; LT.msg = "Not enough idle readings. Try again."; return; }
      LT.phase = "high"; LT.t0 = t; LT.high = []; LT.inBand = 0; LT.bandTs = t;
    }
    return;
  }
  if (LT.phase === "high") {
    const inBand = rpm != null && rpm >= 2200 && rpm <= 2800;
    if (inBand) LT.inBand += Math.min(t - (LT.bandTs || t), 2);
    LT.bandTs = t;
    if (fresh && inBand) LT.high.push(st + lt);
    LT.msg = `Step 2 of 2: hold the engine at about 2,500 rpm with the accelerator (now ${rpm ?? "?"} rpm). ${Math.max(0, Math.ceil(LT_HIGH_S - LT.inBand))} s left.`;
    if (LT.inBand >= LT_HIGH_S && LT.high.length >= 8) {
      const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
      const res = { ts: t, idleT: mean(LT.idle), highT: mean(LT.high), ...leanVerdict(mean(LT.idle), mean(LT.high)) };
      lsSet("sx4.leanResult", res); LT.phase = null; LT.msg = "";
      toast("Lean test finished: " + res.title);
      if (tab === "health") renderLean();
    } else if (el > LT_TIMEOUT_S) { LT.phase = null; LT.msg = "Stopped: rpm was not held near 2,500 long enough. Try again."; }
  }
}
function renderLean() {
  const res = lsGet("sx4.leanResult", null);
  setText("lt-last", res ? "Last run " + when(res.ts) : "");
  let html;
  let pct = null;
  if (LT.phase) {
    pct = LT.phase === "idle" ? Math.min(100, ((Date.now() / 1000 - LT.t0) / LT_IDLE_S) * 50) : LT.phase === "high" ? 50 + Math.min(50, (LT.inBand / LT_HIGH_S) * 50) : 0;
    // fixed markup while the test runs: only the text and the bar's transform change, so the bar glides
    html = `<div class="progress"><div id="lt-bar"></div></div><p><b id="lt-msg"></b></p>
      <button class="btn ghost" id="lt-cancel">Cancel</button>`;
  } else {
    html = `<p class="small muted">With the car parked, in neutral and the handbrake on: the app reads the fuel trims at idle, then while you hold about 2,500 rpm for 30 seconds. A leak shows up lean at idle but nearly normal at 2,500 rpm; a weak air flow sensor or fuel supply stays lean at both. Takes about 2 minutes.</p>
      ${LT.msg ? `<p><b>${esc(LT.msg)}</b></p>` : ""}
      ${res ? `<div class="block"><span class="chip v-${res.verdict}">${esc(res.title)}</span><p style="margin:8px 0 0">${esc(res.text)}</p></div>` : ""}
      <div class="row"><button class="btn" id="lt-start">${res ? "Run the test again" : "Start lean test"}</button></div>`;
  }
  setHTML("lt-body", html);
  if (pct != null) { $("lt-bar").style.transform = `scaleX(${pct / 100})`; setText("lt-msg", LT.msg || "Checking the engine..."); }
  const b = $("lt-start"); if (b) b.onclick = () => { LT.phase = "check"; LT.msg = ""; LT.t0 = Date.now() / 1000; leanTick(); renderLean(); };
  const c = $("lt-cancel"); if (c) c.onclick = () => { LT.phase = null; LT.msg = "Cancelled."; renderLean(); };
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
  $("scanbar").style.transform = `scaleX(${sc.total ? sc.done / sc.total : 0})`;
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
  setHTML("c-tiles", t("Status", esc({ live: "Live", connecting: "Connecting", no_link: "No scanner", no_car: "No car", starting: "Starting", stopped: "Stopped" }[S.state] || S.state), esc(S.state_msg)) +
    t("Connected for", L.since ? dur(S.ts - L.since) : "–", `${L.connects || 0} connections this session`) +
    t("Response time", L.avg_ms ? num(L.avg_ms) + " ms" : "–", "Average per request") +
    t("Requests", num(L.requests || 0), `${num(L.no_data || 0)} no data, ${num(L.timeouts || 0)} timeouts`) +
    t("Scanner reboots", num(L.resets || 0), "Usually voltage dips while cranking") +
    t("Protocol", esc((S.info && S.info.protocol) || "–"), esc((S.info && S.info.protocol_name) || "")));
  setHTML("c-log", `<tbody>${log.slice(0, 200).map((e) => `<tr><td class="muted" style="white-space:nowrap">${when(e.ts)}</td><td><span class="chip ${e.kind === "warn" ? "v-warn" : e.kind === "error" ? "v-bad" : "v-info"}">${esc(e.kind)}</span></td><td>${esc(e.msg)}${e.count > 1 ? ` <span class="muted">(×${e.count})</span>` : ""}</td></tr>`).join("")}</tbody>`);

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
$("bk-save").onclick = async () => {
  try {
    const pass = $("bk-pass").value, data = await api("/api/export");
    const text = await encryptBackup(data, pass);
    const d = new Date(), day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const name = `sx4-obd-${data.device}-${day}.sx4backup`;           // local date, not UTC
    if (window.AndroidSerial && window.AndroidSerial.saveFile) {        // Android app: WebViews cannot download blob links
      const r = window.AndroidSerial.saveFile(name, text);
      if (r.startsWith("ERROR")) throw new Error("Could not save the backup: " + r.slice(6));
      toast(`${r} (${data.trips.length} trips). Keep the password; it cannot be recovered.`);
      return;
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "application/octet-stream" }));
    a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast(`Backup saved: ${data.trips.length} trips. Keep the password; it cannot be recovered.`);
  } catch (e) { toast(e.message); }
};
$("bk-file").onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  toast("Reading " + f.name + "...");
  try {
    const data = await decryptBackup(await f.text(), $("bk-pass").value);
    const r = await api("/api/import", data);
    toast(`Merged: ${r.trips_added} new trips, ${r.trips_skipped} already here, ${r.fillups_added} fill-ups.`);
    if (tab === "trips") renderTrips();
  } catch (err) { toast(err.message); }
};
$("testsound").onclick = () => { const was = soundOn; soundOn = true; beep("critical"); soundOn = was; toast(was ? "That is the overheating alarm." : "That is the overheating alarm. Sound is off: tap Sound off in the header to turn it on."); };
$("reconnect").onclick = () => api("/api/reconnect", {}).then(() => { toast("Reconnecting"); poll(); }).catch((e) => toast(e.message));

/* ---------- loop ---------- */
async function poll() {
  try { S = await api("/api/state"); }
  catch (e) { $("pill").className = "pill down"; setText("pilltext", window.LOCAL_API ? "App error: " + e.message : "App server stopped"); return; }
  try {
    renderHeader(); runAlerts(); idleTrack(); const pf = perfUpdate();
    if (tab === "live") { renderLive(); renderPerf(pf); }
    if (tab === "drive") { renderDrive(); renderDrivePerf(pf); }
    leanTick(); if (LT.phase && tab === "health") renderLean();
  } catch (e) { console.error("render error", e); }      // a drawing bug must not look like a dead server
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
    if (tab === "settings" && force) renderSettings();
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
  // Stop: no more connection attempts until Reconnect (saves battery when the car is not around)
  const pause = document.createElement("button");
  pause.className = "btn ghost"; pause.id = "pausebtn"; pause.textContent = "Stop"; pause.title = "Stop trying to connect to the scanner";
  pause.onclick = async () => {
    pause.hidden = true; $("pill").className = "pill down"; setText("pilltext", "Stopped");     // show it at once
    try { await api("/api/pause", {}); toast("Stopped. Tap Reconnect to start again."); poll(); } catch (e) { toast(e.message); }
  };
  $("reconnect").after(pause);
  btn.onclick = async () => { try { await L.choosePort(); toast("Scanner chosen, connecting"); } catch (e) { if (e.name !== "NotFoundError") toast(e.message); } };
  const form = $("portform");
  form.outerHTML = `<div class="row"><button class="btn" id="pickport">Choose scanner</button></div>
    <p class="small muted">Data is stored on this tablet only. Download an encrypted backup now and then (below).</p>`;
  $("pickport").onclick = btn.onclick;
  const native = !!window.AndroidSerial;
  $("c-tips").innerHTML = `<li>Pair the scanner once in Android Settings, Connections, Bluetooth (PIN 1234 or 0000), then tap Connect scanner here.</li>
    ${native ? `<li>The SX4 OBD app keeps logging with the screen off or navigation in front; a notification shows while it does. Back hides the app without stopping it.</li>
    <li>If Android asks, allow Nearby devices (for Bluetooth) and notifications. In Battery settings, set SX4 OBD to Unrestricted so Android never stops it during a drive.</li>`
    : `<li>Use Chrome. Samsung Internet cannot reach Bluetooth scanners.</li>
    <li>Keep this page on screen, for example in split screen next to navigation. Android pauses pages in the background and logging stops. The SX4 OBD Android app does not have this limit.</li>`}
    <li>Only one device can use the scanner at a time: close the Mac app or other OBD apps.</li>
    <li>The app reconnects by itself. A drop while cranking the engine is normal.</li>`;
}
(async () => {
  if (window.LOCAL_API) { try { await window.LOCAL_API.ready; } catch (e) { toast("Storage error: " + e.message); } setupLocal(); }
  await poll(); route(); setTimeout(loop, 1000);
})();
