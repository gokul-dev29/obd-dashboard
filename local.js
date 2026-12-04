"use strict";
/* SX4 OBD: the whole dashboard engine running inside the browser (tablet version).

   It talks to the ELM327 scanner directly with Web Serial over Bluetooth RFCOMM (Chrome 138+ on
   Android, Chrome 117+ on desktop), stores everything on the device in IndexedDB, and answers the
   same /api/* calls the Mac server answers, so the shared UI (app.js) runs unchanged.

   Read-only: the same allowlist as the Mac version refuses clearing codes and any write. */
(function () {
  const SPP = "00001101-0000-1000-8000-00805f9b34fb";
  const now = () => Date.now() / 1000;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  class LinkError extends Error {}
  class BusError extends Error {}
  class UnsafeCommand extends Error {}

  /* ---------------- shared tables (static/obd-tables.json, same file the Mac app uses) ---------------- */
  let T = null, PROFILE = null, GEAR_REF = [], M = {}, LEN = {}, DTC = {}, ADVICE = {}, CATS = {};

  /* ---------------- safety allowlist (same as obd/elm.py) ---------------- */
  const SAFE_SERVICES = new Set(["01", "02", "03", "05", "06", "07", "09", "0A", "21", "22", "1A", "3E"]);
  const SAFE_AT = new Set(["Z", "WS", "D", "E0", "E1", "L0", "L1", "S0", "S1", "H0", "H1", "I", "@1", "@2", "RV", "SP", "TP",
    "DP", "DPN", "AT0", "AT1", "AT2", "ST", "CAF", "SH", "SW", "IB", "KW", "CS", "R0", "R1", "M0", "FE", "PC", "AL", "NL", "BI"]);
  function checkSafe(cmd) {
    const c = cmd.trim().toUpperCase().replace(/\s+/g, "");
    if (!c) return c;
    if (c.startsWith("AT")) {
      const b = c.slice(2);
      if (/^[ST]P/.test(b)) { if (/^[ST]PA?[0-9A-C]$/.test(b)) return c; throw new UnsafeCommand("Unknown protocol: " + cmd); }
      if (b.startsWith("SH")) { if (/^SH([0-9A-F]{3}|[0-9A-F]{6}|[0-9A-F]{8})$/.test(b)) return c; throw new UnsafeCommand("Bad header: " + cmd); }
      if (/^ST[0-9A-F]{2}$/.test(b) || SAFE_AT.has(b)) return c;
      throw new UnsafeCommand("AT command not allowed: " + cmd);
    }
    if (!/^[0-9A-F]+$/.test(c) || (c.length % 2 && !/^(?:[0-9A-F]{2})+[1-9]$/.test(c))) throw new UnsafeCommand("Not a hex OBD request: " + cmd);
    if (!SAFE_SERVICES.has(c.slice(0, 2))) throw new UnsafeCommand(`Service ${c.slice(0, 2)} is not read-only, refused`);
    return c;
  }

  /* ---------------- transports ---------------- */
  const enc = new TextEncoder(), dec = new TextDecoder();
  class SerialLink {               // Web Serial port (Bluetooth RFCOMM to the scanner)
    constructor(port) { this.port = port; this.buf = ""; this.waiter = null; this.closed = true; }
    async open() {
      try { await this.port.open({ baudRate: 38400 }); }
      catch (e) { if (!/already open/i.test(e.message)) throw new LinkError("Could not open the scanner: " + e.message); }
      this.closed = false;
      this.writer = this.port.writable.getWriter();
      this.reader = this.port.readable.getReader();
      this.loop();
    }
    async loop() {
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          this.buf += dec.decode(value);
          if (this.waiter) this.waiter();
        }
      } catch (e) { this.err = e; }
      this.closed = true;
      if (this.waiter) this.waiter();
    }
    async write(s) {
      if (this.closed) throw new LinkError("Bluetooth link closed");
      try { await this.writer.write(enc.encode(s)); } catch (e) { this.closed = true; throw new LinkError("Write failed: " + e.message); }
    }
    take() { const b = this.buf; this.buf = ""; return b; }
    async read(timeoutMs) {           // whatever arrives within timeout
      if (!this.buf && !this.closed) await new Promise((r) => { this.waiter = r; setTimeout(r, timeoutMs); });
      this.waiter = null;
      if (this.closed && !this.buf) throw new LinkError("Bluetooth link to the scanner was lost");
      return this.take();
    }
    async close() {
      this.closed = true;
      try { await this.reader.cancel(); } catch (e) {}
      try { this.reader.releaseLock(); } catch (e) {}
      try { this.writer.releaseLock(); } catch (e) {}
      try { await this.port.close(); } catch (e) {}
    }
  }

  class AndroidLink {              // the Android app's Bluetooth serial link (window.AndroidSerial, see android/)
    constructor(address) { this.address = address; this.buf = ""; this.waiter = null; this.closed = true; }
    open() {
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => { window.__androidSerial = null; reject(new LinkError("The scanner did not answer the Bluetooth connection")); }, 45000);
        this.abort = () => { clearTimeout(t); reject(new LinkError("Stopped")); };
        window.__androidSerial = {
          onOpen: () => { clearTimeout(t); this.abort = null; this.closed = false; resolve(); },
          onData: (s) => { this.buf += s; if (this.waiter) this.waiter(); },
          onClose: (why) => { clearTimeout(t); if (this.stopped) return; const was = this.closed; this.closed = true; this.why = why; if (this.waiter) this.waiter(); if (was) reject(new LinkError(why)); },
        };
        window.AndroidSerial.connect(this.address);
      });
    }
    async write(s) { if (this.closed || !window.AndroidSerial.write(s)) { this.closed = true; throw new LinkError(this.why || "Bluetooth link closed"); } }
    take() { const b = this.buf; this.buf = ""; return b; }
    async read(timeoutMs) {
      if (!this.buf && !this.closed) await new Promise((r) => { this.waiter = r; setTimeout(r, timeoutMs); });
      this.waiter = null;
      if (this.closed && !this.buf) throw new LinkError(this.why || "Bluetooth link to the scanner was lost");
      return this.take();
    }
    async close() {
      this.closed = true; this.stopped = true;
      if (this.abort) { this.abort(); this.abort = null; }     // a pending connect ends now, not after its timeout
      if (this.waiter) this.waiter();
      try { window.AndroidSerial.close(); } catch (e) {}
    }
  }
  const IS_ANDROID = typeof window !== "undefined" && !!window.AndroidSerial;

  class SimLink {                   // simulated SX4 (CAN 11/500, same PIDs and quirks as the real one)
    constructor() { this.t0 = now() - 400; this.out = ""; this.closed = true; this.h = true; }
    async open() { this.closed = false; }
    async close() { this.closed = true; }
    take() { const b = this.out; this.out = ""; return b; }
    async write(s) { for (const l of s.split("\r").slice(0, -1)) this.out += this.reply(l.trim().toUpperCase()) + "\r\r>"; }
    async read(ms) { if (!this.out) await sleep(Math.min(ms, 15)); else await sleep(25); return this.take(); }
    st() {
      const t = now() - this.t0, c = t % 240, warm = Math.min(1, t / 300);
      let speed = 0, rpm = 780 + 15 * Math.sin(t * 3), thr = 0;
      if (c >= 40 && c < 70) { const p = (c - 40) / 30; speed = 60 * p; rpm = 1500 + 2200 * ((p * 4) % 1); thr = 35; }
      else if (c >= 70 && c < 170) { speed = 62 + 8 * Math.sin(t / 9); rpm = speed / 31.5 * 1000; thr = 14; }
      else if (c >= 170 && c < 190) { speed = 62 * (1 - (c - 170) / 20); rpm = Math.max(800, speed / 23 * 1000); }
      const closed = warm > 0.5 && !(thr === 0 && rpm > 1200);
      return { t, speed, rpm, thr, coolant: 32 + 58 * warm, maf: 2.6 + thr * 0.9 + rpm / 1500, closed, o2: closed ? 0.45 + 0.38 * Math.sin(t * 6.5) : 0.1, ltft: 8.6, stft: 3 * Math.sin(t * 1.3) };
    }
    frame(bytes) { return "7E8" + [bytes.length, ...bytes].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase(); }
    pid(p, s) {
      const r4 = Math.round(s.rpm * 4), maf = Math.round(s.maf * 100);
      const m = { 0x00: [0xBE, 0x1F, 0xB8, 0x13], 0x20: [0x80, 0x05, 0xA0, 0x01], 0x40: [0x6A, 0xD0, 0x00, 0x00], 0x01: [0, 4, 0x60, 0],
        0x03: [s.closed ? 2 : (s.thr === 0 && s.rpm > 1200 ? 4 : 1), 0], 0x04: [Math.round((18 + s.thr * 1.3) * 2.55)], 0x05: [Math.round(s.coolant + 40)],
        0x06: [Math.round(128 + s.stft * 1.28)], 0x07: [Math.round(128 + s.ltft * 1.28)], 0x0C: [r4 >> 8, r4 & 255], 0x0D: [Math.round(s.speed)],
        0x0E: [Math.round((10 + s.thr * 0.3 + 64) * 2)], 0x0F: [74], 0x10: [maf >> 8, maf & 255], 0x11: [Math.round(s.thr * 2.55 + 30)],
        0x13: [0x03], 0x14: [Math.round(s.o2 * 200), Math.round(128 + s.stft * 1.28)], 0x15: [130, 0xFF], 0x1C: [6], 0x1F: [Math.round(s.t) >> 8, Math.round(s.t) & 255],
        0x21: [0, 0], 0x2E: [20], 0x30: [255], 0x31: [0x21, 0x39], 0x33: [101], 0x42: [0x36, 0x6E], 0x43: [0, 80], 0x45: [Math.round(s.thr * 2.55)],
        0x47: [Math.round(s.thr * 2.55 + 30)], 0x49: [Math.round(s.thr * 2.55 + 38)], 0x4A: [Math.round(s.thr * 1.27 + 19)], 0x4C: [Math.round(s.thr * 2.55)] };
      return m[p];
    }
    reply(cmd) {
      if (!cmd) return "";
      if (cmd.startsWith("AT")) {
        const c = cmd.slice(2);
        if (c === "Z" || c === "WS") return "\rELM327 v2.1";
        if (c === "I") return "ELM327 v2.1";
        if (c === "RV") return (this.st().rpm > 300 ? 13.9 : 12.5).toFixed(1) + "V";
        if (c === "DPN") return "A6";
        if (c === "DP") return "AUTO, ISO 15765-4 (CAN 11/500)";
        return "OK";
      }
      const s = this.st(), svc = cmd.slice(0, 2);
      if (svc === "01") {
        const body = cmd.slice(2).replace(/[1-9]$/, (m) => (cmd.slice(2).length % 2 ? "" : m));
        const pids = body.match(/../g).map((x) => parseInt(x, 16));
        if (pids.length > 2) return "";                     // like the real clone: big batches hang
        const out = [0x41];
        for (const p of pids) { const d = this.pid(p, s); if (d) out.push(p, ...d); }
        return out.length > 1 ? this.frame(out) : "NO DATA";
      }
      if (svc === "03") return this.frame([0x43, 0x00]);
      if (svc === "07") return this.frame([0x47, 0x00]);
      if (cmd === "0904") return ["7E81013490401333339", "7E82132302D35354B31", "7E8222A303030303000"].join("\r");
      return "NO DATA";
    }
  }

  /* ---------------- ELM327 ---------------- */
  const PROTOCOLS = { 1: "SAE J1850 PWM", 2: "SAE J1850 VPW", 3: "ISO 9141-2", 4: "ISO 14230-4 KWP (5 baud init)", 5: "ISO 14230-4 KWP (fast init)",
    6: "ISO 15765-4 CAN (11 bit, 500 kbaud)", 7: "ISO 15765-4 CAN (29 bit, 500 kbaud)", 8: "ISO 15765-4 CAN (11 bit, 250 kbaud)",
    9: "ISO 15765-4 CAN (29 bit, 250 kbaud)", A: "SAE J1939 CAN", B: "User1 CAN", C: "User2 CAN" };
  const BANNER = /ELM327\s*v?[\d.]+/i;
  class ELM {
    constructor(link) { this.t = link; this.connected = false; this.isCan = false; this.protocol = ""; this.version = "";
      this.stats = { requests: 0, no_data: 0, timeouts: 0, resets: 0, last_ms: 0, avg_ms: 0 }; this.busy = Promise.resolve(); }
    async raw(cmd, timeout) {
      this.t.take();
      await this.t.write(cmd + "\r");
      let buf = ""; const end = Date.now() + timeout * 1000;
      while (!buf.includes(">")) {
        const left = end - Date.now();
        if (left <= 0) { this.stats.timeouts++; throw new LinkError(`No reply to ${cmd} within ${timeout}s`); }
        buf += await this.t.read(Math.min(left, 250));
      }
      return buf.split(">")[0];
    }
    send(cmd, timeout = 3, retry = true) {        // serialised: one request on the wire at a time
      const job = this.busy.then(() => this._send(cmd, timeout, retry));
      this.busy = job.catch(() => {});
      return job;
    }
    async _send(cmd, timeout, retry) {
      cmd = checkSafe(cmd);
      const t0 = performance.now();
      const text = await this.raw(cmd, timeout);
      const ms = performance.now() - t0;
      this.stats.requests++; this.stats.last_ms = ms; this.stats.avg_ms = this.stats.avg_ms ? this.stats.avg_ms * 0.9 + ms * 0.1 : ms;
      let lines = text.split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean);
      if (lines.length && lines[0].replace(/\s/g, "").toUpperCase() === cmd) lines = lines.slice(1);
      const joined = lines.join(" ").toUpperCase();
      if (!cmd.startsWith("AT") && BANNER.test(joined)) { this.stats.resets++; this.connected = false; throw new LinkError("Scanner rebooted by itself (voltage dip?)"); }
      if (joined.includes("STOPPED") && retry) return this._send(cmd, timeout, false);
      return lines;
    }
    async connect(preferred) {
      // Any failure after the transport opened must close it, or a Web Serial port stays open with
      // locked streams and every later attempt fails until the page is reloaded.
      try { return await this._connect(preferred); }
      catch (e) { try { await this.t.close(); } catch (e2) {} throw e; }
    }
    async _connect(preferred) {
      this.connected = false;
      await this.t.open();
      let alive = false;
      for (let i = 0; i < 8 && !alive; i++) {             // ATI, not a bare CR: this clone ignores a bare CR
        await this.t.write("ATI\r");
        let got = ""; const end = Date.now() + 1000;
        while (Date.now() < end && !got.includes(">")) got += await this.t.read(200);
        alive = got.includes(">") || /ELM/i.test(got);
      }
      if (!alive) { await this.t.close(); throw new LinkError("Scanner did not answer. Is the ignition on and the scanner's light on?"); }
      await sleep(200); this.t.take();
      let reply;
      try { reply = (await this.send("ATZ", 6)).join(" "); } catch (e) { reply = (await this.send("ATWS", 4)).join(" "); }
      const m = reply.match(BANNER); this.version = m ? m[0] : reply.trim();
      for (const c of ["ATE0", "ATL0", "ATS0", "ATH1", "ATAT1"]) await this.send(c, 2);
      if (!(await this.tryProtocol(preferred)) && !(await this.tryProtocol(null))) {
        await this.t.close(); throw new BusError("Scanner is fine but the car did not answer (ignition off?)");
      }
      this.connected = true;
      return this.info();
    }
    async tryProtocol(p) {
      await this.send("ATSP" + (p || "0"), 2);
      let lines;
      try { lines = await this.send("0100", 25); } catch (e) { return false; }
      const j = lines.join(" ").toUpperCase();
      if (!lines.length || /UNABLE|ERROR|NO DATA/.test(j)) return false;
      const dpn = (await this.send("ATDPN", 2)).join(" ").trim().toUpperCase().replace(/^A/, "");
      this.protocol = dpn.slice(0, 1) || p || "";
      this.isCan = "6789ABC".includes(this.protocol) && !!this.protocol;
      if (this.protocol) await this.send("ATSP" + this.protocol, 2);
      return true;
    }
    info() { return { version: this.version, protocol: this.protocol, protocol_name: PROTOCOLS[this.protocol] || "Unknown", is_can: this.isCan }; }
    async voltage() { const m = (await this.send("ATRV", 2)).join(" ").toUpperCase().match(/(\d+(\.\d+)?)\s*V/); return m ? +m[1] : null; }
    async request(cmd, timeout = 3) {
      const lines = await this.send(cmd, timeout);
      const j = lines.join(" ").toUpperCase();
      if (!lines.length || j.includes("NO DATA")) { this.stats.no_data++; return []; }
      if (/UNABLE TO CONNECT|BUS INIT|BUS ERROR|CAN ERROR|FB ERROR|DATA ERROR|LV RESET|BUS BUSY/.test(j)) throw new BusError(j);
      if (j.trim() === "?") return [];
      return parseFrames(lines, this.isCan);
    }
    async close() { this.connected = false; await this.t.close(); }
  }
  const hex = (s) => { const out = []; for (let i = 0; i + 1 < s.length; i += 2) out.push(parseInt(s.slice(i, i + 2), 16)); return out; };
  function parseFrames(lines, isCan) {
    const out = [], cb = {};
    for (const raw of lines) {
      const ln = raw.replace(/\s/g, "").toUpperCase();
      if (!/^[0-9A-F]+$/.test(ln)) continue;
      if (isCan) {
        const hl = ln.length % 2 ? 3 : 8;
        if (ln.length <= hl) continue;
        const ecu = ln.slice(0, hl), d = hex(ln.slice(hl));
        const pci = d[0] >> 4;
        if (pci === 0) out.push([ecu, d.slice(1, 1 + (d[0] & 15))]);
        else if (pci === 1) cb[ecu] = [((d[0] & 15) << 8) | d[1], d.slice(2)];
        else if (pci === 2 && cb[ecu]) { cb[ecu][1].push(...d.slice(1)); if (cb[ecu][1].length >= cb[ecu][0]) { out.push([ecu, cb[ecu][1].slice(0, cb[ecu][0])]); delete cb[ecu]; } }
      } else {
        if (ln.length < 8) continue;
        const b = hex(ln); out.push([b[2].toString(16).padStart(2, "0").toUpperCase(), b.slice(3, -1)]);
      }
    }
    for (const e in cb) out.push([e, cb[e][1]]);
    return out;
  }
  function engine(msgs) {
    for (const pref of ["7E8", "18DAF110", "10"]) for (const m of msgs) if (m[0] === pref) return m;
    return msgs[0] || [null, []];
  }

  /* ---------------- decoders (same as obd/pids.py) ---------------- */
  const u16 = (d, i = 0) => (d[i] << 8) | d[i + 1];
  const s16 = (d, i = 0) => { const v = u16(d, i); return v > 32767 ? v - 65536 : v; };
  const trim = (a) => rnd(((a - 128) * 100) / 128, 1);      // half to even, like the Mac app
  const r = (x, n = 1) => Math.round(x * 10 ** n) / 10 ** n;
  const pct = (d) => r((d[0] * 100) / 255);
  // round half to even, like Python's round(), so both apps print identical numbers
  const rnd = (x, dp) => {
    // Same as Python's round(): decide on the exact binary value (toFixed does that), and only an
    // exact half goes to the even neighbour.
    const t = Math.abs(x).toFixed(Math.min(100, dp + 60)), tail = t.slice(t.indexOf(".") + 1 + dp);
    if (/^50*$/.test(tail)) {
      const f = Math.floor(Math.abs(x) * 10 ** dp), n = f % 2 === 0 ? f : f + 1;
      return Math.sign(x) * n / 10 ** dp;
    }
    return Number(x.toFixed(dp));
  };
  const u32 = (a, b, c, d) => a * 2 ** 24 + (b << 16) + (c << 8) + d;
  function exprDecoder(expr, dp) {
    const fn = new Function("A", "B", "C", "D", "s16", "u32", "return (" + expr + ");");   // formulas come only from our own tables file
    const s16h = (a, b) => s16([a, b]);
    return (d) => { const v = fn(d[0] || 0, d[1] || 0, d[2] || 0, d[3] || 0, s16h, u32); return dp == null ? v : rnd(v, dp); };
  }
  function loadTables(t) {
    T = t; PROFILE = t.profile; DTC = t.dtc; ADVICE = t.advice; CATS = t.dtc_categories;
    GEAR_REF = PROFILE.gear_ratios.map((x) => (1000 / 60) / (x * PROFILE.final_drive) * PROFILE.tyre_circ_m * 3.6);
    M = {}; LEN = {};
    for (const [h, d] of Object.entries(t.pids)) {
      let fn;
      if (d.enum) { const e = t.enums[d.enum]; fn = (b) => e[String(b[0])] || "Code " + b[0]; }
      else if (d.special === "o2_bits") fn = (b) => [0, 1, 2, 3, 4, 5, 6, 7].filter((i) => b[0] & (1 << i)).map((i) => `B${1 + (i >> 2)}S${1 + (i % 4)}`).join(" ");
      else if (d.special === "pto") fn = (b) => (b[0] & 1 ? "On" : "Off");
      else if (d.special) fn = (b) => "0x" + b[0].toString(16).padStart(2, "0").toUpperCase();
      else fn = exprDecoder(d.expr, d.dp);
      M[parseInt(h, 16)] = [d.key, d.name, d.unit, fn];
    }
    for (const [h, n] of Object.entries(t.lengths)) LEN[parseInt(h, 16)] = n;
  }
  const bitmap = (base, d) => { const o = []; for (let i = 0; i < 32; i++) if (d[i >> 3] & (0x80 >> (i % 8))) o.push(base + i + 1); return o; };
  const dtcCode = (hi, lo) => "PCBU"[hi >> 6] + ((hi >> 4) & 3) + (hi & 15).toString(16).toUpperCase() + lo.toString(16).padStart(2, "0").toUpperCase();
  function parseDtcs(msgs, isCan) {
    const codes = new Set();
    for (const [, d] of msgs) {
      let body = d.slice(1); if (isCan) body = body.slice(1);
      for (let i = 0; i + 1 < body.length; i += 2) if (body[i] || body[i + 1]) codes.add(dtcCode(body[i], body[i + 1]));
    }
    return [...codes].sort();
  }
  const SPARK = ["Catalyst", "Heated catalyst", "Evaporative system", "Secondary air system", "A/C refrigerant", "Oxygen sensor", "Oxygen sensor heater", "EGR system"];
  function monitors(d) {
    const [a, b, c, dd] = d, mons = [];
    ["Misfire", "Fuel system", "Comprehensive components"].forEach((n, i) => { const s = !!(b & (1 << i)); mons.push({ name: n, supported: s, complete: s && !(b & (0x10 << i)) }); });
    if (!(b & 8)) SPARK.forEach((n, i) => { const s = !!(c & (1 << i)); mons.push({ name: n, supported: s, complete: s && !(dd & (1 << i)) }); });
    return { mil: !!(a & 0x80), dtc_count: a & 0x7F, ignition: b & 8 ? "Compression (diesel)" : "Spark (petrol)", monitors: mons };
  }
  function describe(c) {          // same rules as obd/dtc.py describe()
    if (DTC[c]) return DTC[c];
    for (const k of [c.slice(0, 3), c.slice(0, 2), c.slice(0, 1)]) if (CATS[k]) return CATS[k] + " (no exact description stored for this code)";
    return "Unknown code";
  }

  /* ---------------- IndexedDB ---------------- */
  const DB = {
    db: null,
    open() {
      return new Promise((res, rej) => {
        // demo mode (?sim) keeps its own database so made-up trips never mix with real ones
        const q = indexedDB.open(new URLSearchParams(location.search).has("sim") ? "sx4-obd-demo" : "sx4-obd", 1);
        q.onupgradeneeded = () => {
          const d = q.result;
          d.createObjectStore("trips", { keyPath: "id", autoIncrement: true });
          const s = d.createObjectStore("samples", { autoIncrement: true }); s.createIndex("trip", "trip_id"); s.createIndex("ts", "ts");
          d.createObjectStore("events", { autoIncrement: true });
          d.createObjectStore("fillups", { keyPath: "id", autoIncrement: true });
          d.createObjectStore("kv");
        };
        q.onsuccess = () => { this.db = q.result; res(); };
        q.onerror = () => rej(q.error);
      });
    },
    req(store, mode, fn) {
      return new Promise((res, rej) => { const tx = this.db.transaction(store, mode); const q = fn(tx.objectStore(store)); tx.oncomplete = () => res(q && q.result); tx.onerror = () => rej(tx.error); });
    },
    put: (s, v, k) => DB.req(s, "readwrite", (o) => (k === undefined ? o.put(v) : o.put(v, k))),
    add: (s, v) => DB.req(s, "readwrite", (o) => o.add(v)),
    get: (s, k) => DB.req(s, "readonly", (o) => o.get(k)),
    all: (s) => DB.req(s, "readonly", (o) => o.getAll()),
    byIndex: (s, idx, range) => DB.req(s, "readonly", (o) => o.index(idx).getAll(range)),
  };
  const PRICE_URL = "https://raw.githubusercontent.com/gokul-dev29/obd-dashboard/main/price/chennai-petrol.json";
  const DEFAULTS = { fuel_price: 107.77, fuel_price_note: "Chennai petrol, 27 Nov 2026 (DTNext)", auto_price: true, price_date: "27 Nov 2026", fuel_factor: 1.0, volumetric_eff: 0.85, port: "bridge", protocol: "" };
  let SETTINGS = { ...DEFAULTS };
  const saveSettings = async (ch) => { SETTINGS = { ...SETTINGS, ...ch }; await DB.put("kv", SETTINGS, "settings"); return SETTINGS; };

  /* ---------------- gears ---------------- */
  class Gears {
    constructor(h) { this.h = h || {}; this.prev = null; this.refs = null; this.refresh(); }
    add(sp, rpm) {
      if (!sp || !rpm || sp < 8 || rpm < 1100) { this.prev = null; return; }
      const x = sp / (rpm / 1000);
      if (this.prev && Math.abs(x - this.prev) / this.prev < 0.03) { const b = (Math.round(x / 0.25) * 0.25).toFixed(2); this.h[b] = (this.h[b] || 0) + 1; }
      this.prev = x;
    }
    refresh() {
      const tot = Object.values(this.h).reduce((a, b) => a + b, 0);
      this.refs = null;
      if (tot < 60) return null;
      const keys = Object.keys(this.h).map(Number).sort((a, b) => a - b), g = (k) => this.h[k.toFixed(2)] || 0;
      const sm = (k) => g(k - 0.25) + g(k) + g(k + 0.25);
      const peaks = keys.filter((k) => sm(k) >= 8 && [-0.5, -0.25, 0.25, 0.5].every((d) => sm(k) >= sm(k + d)));
      const merged = [];
      for (const k of peaks) { const l = merged[merged.length - 1]; if (l && (k - l) / l < 0.15) { if (sm(k) > sm(l)) merged[merged.length - 1] = k; } else merged.push(k); }
      if (merged.length < 5) return null;
      this.refs = GEAR_REF.map((ref) => { const n = merged.reduce((a, b) => (Math.abs(b - ref) < Math.abs(a - ref) ? b : a)); return Math.abs(n - ref) / ref < 0.2 ? n : ref; });
      return this.refs;
    }
  }
  function gearOf(sp, rpm, refs) {
    if (!sp || !rpm || sp < 4 || rpm < 650) return null;
    const x = sp / (rpm / 1000); let best = null, err = 1e9;
    (refs || GEAR_REF).forEach((ref, i) => { const e = Math.abs(x - ref) / ref; if (e < err) { best = i + 1; err = e; } });
    return err < 0.1 ? best : null;
  }

  /* ---------------- collector ---------------- */
  const FAST = [0x0C, 0x0D, 0x0B, 0x10, 0x11, 0x04], MEDIUM = [0x03, 0x05, 0x0F, 0x06, 0x07, 0x0E, 0x14, 0x15, 0x44, 0x5E];
  const STATIC = new Set([0x13, 0x1C, 0x1D, 0x51, 0x50, 0x63]), BITMAPS = new Set([0, 0x20, 0x40, 0x60, 0x80, 0xA0, 0xC0]);
  const C = {
    sim: false, port: null, elm: null, state: "no_link", state_msg: "Tap Connect scanner to choose your OBDII scanner", info: {}, supported: [], live: {}, raw: {},
    log: [], hist: [], dtcs: { stored: [], pending: [], permanent: [], checked: null }, mon: null, freeze: {}, vinfo: {}, mode06: [], mfr: {},
    scan: { running: false, done: 0, total: 0, service: "", found: 0 }, watch: false, voltage: null, trip: null, lastEngine: 0, lastSpeed: null,
    connects: 0, since: null, cycle: 0, multiOk: true, crankBuf: [], crankPending: null, cranks: [], derived: {}, running: false, gears: null, lastDb: 0, gearSaved: 0, wakeLock: null,
  };
  function note(kind, msg) {
    const top = C.log[0];
    if (top && top.kind === kind && top.msg === msg) { top.count = (top.count || 1) + 1; top.ts = now(); return; }   // same line again: count it
    const e = { ts: now(), kind, msg }; C.log.unshift(e); C.log.length = Math.min(C.log.length, 300); DB.add("events", e).catch(() => {});
  }
  const val = (k) => { const v = C.live[k]; return !v || v.stale ? null : v.value; };

  function storePid(pid, body, ecu) {
    C.raw["01" + pid.toString(16).padStart(2, "0").toUpperCase()] = { hex: body.map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase(), ecu, ts: now() };
    if (pid === 1) { C.mon = monitors(body); return C.mon; }
    const s = M[pid]; if (!s) return null;
    let v; try { v = s[3](body); } catch (e) { return null; }
    C.live[s[0]] = { pid: pid.toString(16).padStart(2, "0").toUpperCase(), name: s[1], unit: s[2], value: v, ts: now(), stale: false };
    if (pid >= 0x14 && pid <= 0x1B && body.length > 1 && body[1] !== 0xFF)
      C.live[s[0] + "_trim"] = { pid: C.live[s[0]].pid, name: s[1].replace("voltage", "trim"), unit: "%", value: trim(body[1]), ts: now(), stale: false };
    return v;
  }
  async function readPid(pid) {
    const [ecu, d] = engine(await C.elm.request("01" + pid.toString(16).padStart(2, "0").toUpperCase() + (C.elm.isCan ? "1" : "")));
    if (!d || d.length < 3 || d[0] !== 0x41 || d[1] !== pid) return null;
    return storePid(pid, d.slice(2), ecu);
  }
  async function readPids(pids) {
    let n = 0;
    if (!(C.elm.isCan && C.multiOk)) { for (const p of pids) if ((await readPid(p)) != null) n++; return n; }
    const single = pids.filter((p) => !(p in LEN) || p === 1), multi = pids.filter((p) => !single.includes(p));
    for (const p of single) if ((await readPid(p)) != null) n++;
    const batches = []; let cur = [], size = 0;
    for (const p of multi) { const need = 1 + LEN[p]; if (cur.length && (size + need > 5 || cur.length === 2)) { batches.push(cur); cur = []; size = 0; } cur.push(p); size += need; }
    if (cur.length) batches.push(cur);
    for (let i = 0; i < batches.length; i++) {
      let msgs;
      try { msgs = await C.elm.request("01" + batches[i].map((p) => p.toString(16).padStart(2, "0").toUpperCase()).join("") + "1", 1.5); }
      catch (e) {
        if (!(e instanceof LinkError)) throw e;
        C.multiOk = false; note("info", "Batched requests time out on this car; reading one PID at a time");
        C.elm.t.take(); await C.elm.send("ATI", 3);
        for (const p of batches.slice(i).flat()) if ((await readPid(p)) != null) n++;
        return n;
      }
      const [ecu, d] = engine(msgs);
      if (!d || d[0] !== 0x41) continue;
      let j = 1;
      while (j < d.length) { const p = d[j], L = LEN[p]; if (L == null || j + 1 + L > d.length) break; if (storePid(p, d.slice(j + 1, j + 1 + L), ecu) != null) n++; j += 1 + L; }
    }
    return n;
  }
  async function discover() {
    let sup = [];
    for (let base = 0; base <= 0xC0; base += 0x20) {
      const [, d] = engine(await C.elm.request("01" + base.toString(16).padStart(2, "0").toUpperCase()));
      if (!d || d.length < 6) break;
      const got = bitmap(base, d.slice(2, 6)); sup = sup.concat(got);
      if (!got.includes(base + 0x20)) break;
    }
    C.supported = sup.filter((p) => !BITMAPS.has(p)).sort((a, b) => a - b);
    note("info", `Car supports ${C.supported.length} live PIDs`);
  }
  async function readDtcs() {
    C.dtcs.checked = now();
    await readPid(1);
    for (const [svc, kind] of [["03", "stored"], ["07", "pending"], ["0A", "permanent"]]) {
      let msgs = []; try { msgs = await C.elm.request(svc, 5); } catch (e) { if (!(e instanceof BusError)) throw e; }
      const codes = parseDtcs(msgs.filter(([, d]) => d.length && d[0] === parseInt(svc, 16) + 0x40), C.elm.isCan);
      for (const c of codes) if (!C.dtcs[kind].includes(c)) note("warn", `${kind[0].toUpperCase() + kind.slice(1)} fault code ${c}: ${describe(c)}`);
      C.dtcs[kind] = codes;
    }
    if (C.dtcs.stored.length) await readFreeze();
  }
  async function readFreeze() {
    const ff = {}; const [, d0] = engine(await C.elm.request("020200"));
    if (d0 && d0.length >= 5 && d0[0] === 0x42 && (d0[3] || d0[4])) ff.dtc = dtcCode(d0[3], d0[4]);
    for (const p of [3, 4, 5, 6, 7, 0xB, 0xC, 0xD, 0xE, 0xF, 0x10, 0x11]) {
      if (!C.supported.includes(p)) continue;
      const [, d] = engine(await C.elm.request("02" + p.toString(16).padStart(2, "0").toUpperCase() + "00"));
      if (d && d.length >= 4 && d[0] === 0x42 && d[1] === p) ff[M[p][0]] = { name: M[p][1], unit: M[p][2], value: M[p][3](d.slice(3)) };
    }
    C.freeze = ff;
  }
  async function readVehicleInfo() {
    const info = {};
    for (const [code, key, kind] of [["0902", "vin", "a"], ["0904", "calibration_id", "a"], ["0906", "cvn", "h"], ["090A", "ecu_name", "a"]]) {
      let msgs; try { msgs = await C.elm.request(code, 5); } catch (e) { continue; }
      msgs = msgs.filter(([, d]) => d.length && d[0] === 0x49);
      let pl = [];
      if (C.elm.isCan) { const m = msgs.find(([, d]) => d.length > 3); if (m) pl = m[1].slice(3); }
      else pl = msgs.map(([, d]) => d).sort((a, b) => a[2] - b[2]).flatMap((d) => d.slice(3));
      if (pl.length) info[key] = kind === "a" ? String.fromCharCode(...pl.filter((x) => x >= 32 && x < 127)).trim() : pl.map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
    }
    C.vinfo = info;
  }

  function fuelRate(v) {
    const rpm = v.rpm || 0;
    if (rpm < 300) return [0, "engine off"];
    if ((v.fuel_status || "").includes("deceleration") && (v.throttle == null || v.throttle < 21) && rpm > 1100 && (v.load ?? 100) < 25) return [0, "fuel cut"];
    if (v.fuel_rate != null) return [v.fuel_rate, "ECU fuel rate"];
    const lam = v.lambda_cmd || 1; let air, method;
    if (v.maf != null) { air = v.maf; method = "MAF"; }
    else if (v.map != null && v.iat != null) { air = (v.map * 1000) * (PROFILE.displacement_l / 1000 * SETTINGS.volumetric_eff) * (rpm / 120) / (287.05 * (v.iat + 273.15)) * 1000; method = "MAP (speed-density)"; }
    else return [null, "not enough data"];
    return [r((air / (14.7 * lam)) * 3600 / 745 * SETTINGS.fuel_factor, 3), method];
  }
  async function saveTrip() { if (C.trip) { C.trip._saved = now(); const t = {}; for (const k in C.trip) if (!k.startsWith("_")) t[k] = C.trip[k]; await DB.put("trips", t); } }
  async function endTripIfIdle() {
    if (C.trip && now() - C.lastEngine > 180) {
      C.trip.open = 0; C.trip.end = C.lastEngine; await saveTrip();
      note("info", `Trip ${C.trip.id} ended: ${C.trip.distance_km.toFixed(1)} km, ${C.trip.fuel_l.toFixed(2)} L`); C.trip = null;
    }
  }
  async function derive() {
    const t0 = now(), v = {};
    for (const k of ["rpm", "speed", "map", "maf", "iat", "throttle", "load", "coolant", "fuel_status", "lambda_cmd", "fuel_rate", "stft1", "ltft1", "timing", "o2_b1s1", "o2_b1s2"]) v[k] = val(k);
    const [lph, method] = fuelRate(v), rpm = v.rpm || 0, speed = v.speed || 0;
    C.gears.add(speed, rpm);
    if (t0 - C.gearSaved > 60) { C.gearSaved = t0; C.gears.refresh(); DB.put("kv", C.gears.h, "gear_hist"); }
    const gear = gearOf(speed, rpm, C.gears.refs);
    const gear_note = gear ? "From speed and rpm" + (C.gears.refs ? " (learned for this car)" : "") : rpm < 300 ? "Engine off" : speed < 4 ? "Stopped: the gear shows once the car moves" : "Clutch in or changing gear";
    const kmpl = lph && speed > 3 ? speed / lph : null;
    C.derived = { fuel_lph: lph, fuel_method: method, gear, gear_note, inst_kmpl: kmpl ? r(kmpl) : null, cost_per_km: kmpl ? r(SETTINGS.fuel_price / kmpl, 2) : null };
    if (rpm > 300) {
      C.lastEngine = t0;
      if (!C.trip) {
        const t = { start: t0, end: t0, distance_km: 0, fuel_l: 0, fuel_price: SETTINGS.fuel_price, cost: 0, max_speed: 0, max_rpm: 0, idle_s: 0, moving_s: 0, idle_fuel_l: 0,
          max_coolant: null, harsh_accel: 0, harsh_brake: 0, over_rev: 0, open: 1, method };
        t.id = await DB.add("trips", t);
        C.trip = { ...t, _last: t0, _saved: t0 }; note("info", `Trip ${t.id} started`);
      }
    }
    const t = C.trip;
    if (t) {
      const dt = Math.min(t0 - t._last, 5); t._last = t0;
      if (rpm > 300) {
        t.distance_km += speed * dt / 3600; t.fuel_l += (lph || 0) * dt / 3600;
        if (speed < 2) { t.idle_s += dt; t.idle_fuel_l += (lph || 0) * dt / 3600; } else t.moving_s += dt;
        t.max_speed = Math.max(t.max_speed, speed); t.max_rpm = Math.max(t.max_rpm, rpm);
        if (v.coolant != null) t.max_coolant = Math.max(t.max_coolant ?? -50, v.coolant);
        if (rpm > 5500 && !t._rev) t.over_rev++; t._rev = rpm > 5500;
        if (C.lastSpeed && t0 - C.lastSpeed[0] < 3) {
          const acc = (speed - C.lastSpeed[1]) / 3.6 / Math.max(t0 - C.lastSpeed[0], 0.2);
          if (acc > 3.5 && !t._acc) t.harsh_accel++; if (acc < -4 && !t._brk) t.harsh_brake++;
          t._acc = acc > 3.5; t._brk = acc < -4;
        }
        C.lastSpeed = [t0, speed];
      }
      t.cost = t.fuel_l * t.fuel_price; t.end = t0;
      if (t0 - t._saved > 15) await saveTrip();
      await endTripIfIdle();
    }
    const last = C.hist[C.hist.length - 1];
    if (!last || t0 - last.ts >= 0.5) {
      const pt = { ts: t0, rpm: v.rpm, speed: v.speed, coolant: v.coolant, iat: v.iat, load: v.load, throttle: v.throttle, map: v.map, maf: v.maf, stft: v.stft1, ltft: v.ltft1,
        timing: v.timing, o2s1: v.o2_b1s1, o2s2: v.o2_b1s2, volt: C.voltage, fuel_lph: lph, gear, closed: (v.fuel_status || "").includes("Closed loop") };
      C.hist.push(pt); if (C.hist.length > 1800) C.hist.shift();
      if (t0 - C.lastDb >= 2) { C.lastDb = t0; DB.add("samples", { ...pt, trip_id: C.trip ? C.trip.id : null }).catch(() => {}); }
    }
  }
  /* engine off, ignition on: sample battery voltage fast to catch the dip while cranking */
  async function pollCrank() {
    const v = await C.elm.voltage(), rpm = await readPid(0x0C), t0 = now();
    if (v) C.voltage = v;
    // The scanner runs off the battery and keeps answering ATRV with the ignition off; only the ECU's
    // answer shows the car is awake. Without it, give up so the scanner can sleep.
    if (rpm == null) {
      if (C.live.rpm) C.live.rpm.stale = true;
      C.misses = (C.misses || 0) + 1;
      if (C.misses >= 6) { C.misses = 0; throw new BusError("the car stopped answering with the engine off (ignition off?)"); }
    } else C.misses = 0;
    C.crankBuf.push([t0, v, rpm || 0]); if (C.crankBuf.length > 200) C.crankBuf.shift();
    if (rpm && rpm > 400) startCrank(t0, false);
    await derive();
    await sleep(C.sim ? 200 : 20);
  }
  function startCrank(t0, reset) {
    const win = C.crankBuf.filter((x) => t0 - x[0] <= 12 && x[1]);
    if (!win.length) return;
    const before = win.filter((x) => t0 - x[0] > 4).map((x) => x[1]).sort((a, b) => a - b), rest = before.length ? before[before.length >> 1] : win[0][1];
    C.crankPending = { ts: t0, rest_v: r(rest, 2), min_v: r(Math.min(...win.map((x) => x[1])), 2), samples: win.length, reset: reset ? 1 : 0 };
    C.crankBuf = [];
  }
  async function finishCrank() {
    const c = C.crankPending;
    if (c && now() - c.ts > 10) {
      c.run_v = C.voltage; C.cranks.unshift(c); C.cranks.length = Math.min(C.cranks.length, 20);
      await DB.put("kv", C.cranks, "cranks");
      note("info", `Engine start: battery ${c.rest_v.toFixed(1)} V at rest, lowest ${c.min_v.toFixed(1)} V while cranking`);
      C.crankPending = null;
    }
  }
  async function pollOnce() {
    const rpmNow = val("rpm");
    if (rpmNow != null && rpmNow < 300) return pollCrank();
    await finishCrank();
    C.cycle++;
    const sup = new Set(C.supported);
    let todo = FAST.filter((p) => sup.has(p));
    if (C.cycle % 3 === 0) todo = todo.concat(MEDIUM.filter((p) => sup.has(p)));
    if (C.cycle % 25 === 0) {
      todo = todo.concat(C.supported.filter((p) => !FAST.includes(p) && !MEDIUM.includes(p) && !STATIC.has(p) && p !== 1 && p !== 2));
      C.voltage = (await C.elm.voltage()) || C.voltage;
    }
    if (!todo.length) todo = [0x0C];
    const n = await readPids(todo);
    C.misses = n ? 0 : (C.misses || 0) + 1;
    if (C.misses >= 6) { C.misses = 0; throw new BusError("no PID answered six times in a row"); }
    if (C.watch && C.cycle % 4 === 0) for (const req of Object.keys(C.mfr).slice(0, 6)) await readMfr(req);
    if (now() - (C.dtcs.checked || 0) > 120) await readDtcs();
    await derive();
    await sleep(C.sim ? 200 : 20);
  }
  function markStale() { for (const k in C.live) C.live[k].stale = true; }
  async function drop(state, msg) { note("warn", msg); C.state = state; C.state_msg = msg; C.since = null; markStale(); try { await C.elm.close(); } catch (e) {} }
  async function connect() {
    if (C.paused) return false;
    C.state = "connecting"; C.state_msg = C.sim ? "Connecting to the simulated car" : "Connecting to the scanner";
    const link = C.sim ? new SimLink() : IS_ANDROID ? new AndroidLink(C.port) : new SerialLink(C.port);
    const prevStats = C.elm && C.elm.stats;
    if (C.elm) { try { await C.elm.close(); } catch (e) {} }        // never leave the previous link open
    C.elm = new ELM(link); if (prevStats) C.elm.stats = prevStats;
    try { C.info = await C.elm.connect(SETTINGS.protocol || null); }
    catch (e) {
      if (C.paused) return false;                     // Stop was pressed while this attempt ran: stay quiet
      C.state = e instanceof BusError ? "no_car" : "no_link"; C.state_msg = e.message; note("warn", e.message); return false;
    }
    if (C.paused) { try { await C.elm.close(); } catch (e) {} return false; }
    C.connects++; C.since = now();
    if (C.info.protocol && C.info.protocol !== SETTINGS.protocol) saveSettings({ protocol: C.info.protocol });
    note("info", `Connected: ${C.info.version}, ${C.info.protocol_name}`);
    C.state = "live"; C.state_msg = "Reading live data";
    try {
      C.voltage = (await C.elm.voltage()) || C.voltage;
      await discover();
      for (const p of C.supported) if (STATIC.has(p)) await readPid(p);
      await readVehicleInfo(); await readDtcs();
    } catch (e) {
      if (C.paused) return false;
      await drop(e instanceof BusError ? "no_car" : "no_link", "Lost during setup: " + e.message); return false;
    }
    return true;
  }
  function sleepUnlessWoken(ms) { return new Promise((r) => { C.wake = r; setTimeout(r, ms); }); }
  async function stopTrying(msg) {
    C.paused = true; C.pauseMsg = msg; C.failSince = null;
    C.state = "stopped"; C.state_msg = msg; C.since = null;      // the header shows it at once
    note("info", msg);
    if (C.wake) C.wake();
    try { if (C.elm) await C.elm.close(); } catch (e) {}
    try { if (typeof window !== "undefined" && window.AndroidSerial && window.AndroidSerial.stop) window.AndroidSerial.stop(); } catch (e) {}
    markStale();
  }
  async function run() {
    if (C.running) return; C.running = true;
    let backoff = 1;
    while (C.running) {
      if (C.paused) { C.state = "stopped"; C.state_msg = C.pauseMsg || "Stopped. Tap Reconnect to try again."; await sleep(1000); continue; }
      if (!C.sim && !C.port) { C.state = "no_link"; C.state_msg = "Tap Connect scanner to choose your OBDII scanner"; await sleep(1000); continue; }
      if (!(C.elm && C.elm.connected)) {
        if (await connect()) { backoff = 1; C.failSince = null; }
        else {
          if (C.paused) continue;                         // stopped: no retry message
          await endTripIfIdle();
          C.failSince = C.failSince || now();
          if (now() - C.failSince > 15 * 60) {           // scanner off or car away: stop draining the battery
            await stopTrying("Stopped trying after 15 minutes without an answer from the scanner. Tap Reconnect to try again.");
            continue;
          }
          C.state_msg += ` Trying again in ${Math.round(backoff)} s.`;
          await sleepUnlessWoken(backoff * 1000); backoff = Math.min(backoff * 2, 30);
        }
        continue;
      }
      try { await pollOnce(); }
      catch (e) {
        if (C.paused) continue;                         // stopped while polling: no "link lost" noise
        if (e instanceof LinkError) {
          if (/rebooted/.test(e.message) && C.crankBuf.length) startCrank(now(), true);   // scanner reset by the cranking dip
          await drop("no_link", "Link lost: " + e.message);
        }
        else if (e instanceof BusError) await drop("no_car", "Car stopped answering (" + e.message + "). Ignition off?");
        else { note("error", "Collector error: " + e.message); await sleep(1000); }
      }
    }
  }
  async function readMfr(req) {
    if (!(C.elm && C.elm.connected)) return;
    const [ecu, d] = engine(await C.elm.request(req, 2));
    if (!d || !d.length || d[0] === 0x7F || d[0] !== parseInt(req.slice(0, 2), 16) + 0x40) return;
    const body = d.slice(1 + (req.length - 2) / 2), snap = {};
    for (const k of ["rpm", "speed", "coolant", "throttle", "map", "iat", "load"]) snap[k] = val(k);
    snap.volt = C.voltage;
    const h = body.map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
    const b = C.mfr[req] || (C.mfr[req] = { req, ecu, first: h, samples: [] });
    b.last = h; b.samples.push([now(), body, snap]); if (b.samples.length > 120) b.samples.shift();
  }
  function corr(a, b) {
    const p = a.map((x, i) => [x, b[i]]).filter(([x, y]) => x != null && y != null);
    if (p.length < 8) return null;
    const mx = p.reduce((s, q) => s + q[0], 0) / p.length, my = p.reduce((s, q) => s + q[1], 0) / p.length;
    let sxy = 0, sx = 0, sy = 0; for (const [x, y] of p) { sxy += (x - mx) * (y - my); sx += (x - mx) ** 2; sy += (y - my) ** 2; }
    return sx && sy ? sxy / Math.sqrt(sx * sy) : null;
  }
  function mfrReport() {
    return Object.values(C.mfr).sort((a, b) => a.req.localeCompare(b.req)).map((b) => {
      const S = b.samples, n = Math.max(0, ...S.map((s) => s[1].length)), rows = [];
      for (let i = 0; i < n; i++) {
        const ser = S.filter((s) => s[1].length > i).map((s) => s[1][i]), changing = new Set(ser).size > 1;
        let guess = null;
        if (changing && ser.length >= 8) {
          let best = [0, null];
          for (const k of ["rpm", "speed", "coolant", "throttle", "map", "iat", "load", "volt"]) {
            const c = corr(ser, S.filter((s) => s[1].length > i).map((s) => s[2][k])); if (c != null && Math.abs(c) > Math.abs(best[0])) best = [c, k];
          }
          if (best[1] && Math.abs(best[0]) > 0.85) guess = { signal: best[1], r: r(best[0], 2) };
        }
        rows.push({ i, hex: ser[ser.length - 1].toString(16).padStart(2, "0").toUpperCase(), dec: ser[ser.length - 1], min: Math.min(...ser), max: Math.max(...ser), changing, guess });
      }
      return { req: b.req, ecu: b.ecu, last: b.last, first: b.first, n_samples: S.length, bytes: rows };
    });
  }

  /* ---------------- health ---------------- */
  function roughRunning(idle) {     // same rules as rough_running() in obd/collector.py
    if (idle.length < 20) return null;
    let ev = 0;
    for (let i = 1; i < idle.length; i++) {
      const a = idle[i - 1], b = idle[i];
      if (b.ts - a.ts > 3) continue;
      const steady = a.throttle == null || b.throttle == null || Math.abs(a.throttle - b.throttle) < 1.5;
      const drop = a.rpm != null && b.rpm != null && a.rpm - b.rpm >= 60 && steady;
      const lean = b.closed && b.o2s1 != null && b.o2s1 < 0.08 && (a.o2s1 || 0) > 0.3;
      if (drop || lean) ev++;
    }
    const per = ev / Math.max((idle[idle.length - 1].ts - idle[0].ts) / 60, 0.5);
    return { per_min: per, verdict: per < 1 ? "ok" : per < 4 ? "warn" : "bad" };
  }
  function crankVerdict(minV, reset) {
    if (reset) return ["warn", "The scanner rebooted while cranking, so the voltage dipped very low. Have the battery tested."];
    if (minV >= 10) return ["ok", "The battery holds up well while cranking."];
    if (minV >= 9.6) return ["warn", "The battery dips quite low while cranking: it is getting weak. Test it before it fails."];
    return ["bad", "The battery collapses while cranking: it is likely failing. Replace or test it soon."];
  }
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const sd = (a) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };
  function health() {
    const checks = [], add = (area, name, verdict, value, normal, explain) => checks.push({ area, name, verdict, value, normal, explain });
    const hist = C.hist, warm = hist.filter((p) => (p.coolant || 0) >= 75 && (p.rpm || 0) > 400);
    const idle = warm.filter((p) => (p.speed || 0) === 0 && (p.throttle == null || p.throttle < 22) && (p.rpm || 0) < 1200);
    const dt = C.dtcs, nb = dt.stored.length + dt.permanent.length;
    if (dt.checked == null) add("Fault codes", "Stored fault codes", "unknown", "Not read yet", "None", "Connect to the car to read codes.");
    else {
      add("Fault codes", "Stored fault codes", nb ? "bad" : "ok", [...dt.stored, ...dt.permanent].join(", ") || "None", "None", nb ? "Stored codes are faults the ECU confirmed." : "No confirmed faults.");
      add("Fault codes", "Pending fault codes", dt.pending.length ? "warn" : "ok", dt.pending.join(", ") || "None", "None", dt.pending.length ? "Pending codes were seen once; they become stored if they repeat." : "Nothing waiting to be confirmed.");
    }
    if (C.mon) {
      add("Fault codes", "Check engine light", C.mon.mil ? "bad" : "ok", C.mon.mil ? "On" : "Off", "Off", "The ECU's own warning light state.");
      const inc = C.mon.monitors.filter((m) => m.supported && !m.complete).map((m) => m.name);
      add("Emissions", "Readiness monitors", inc.length > 1 ? "warn" : "ok", inc.length ? inc.length + " incomplete" : "All complete", "All complete (one may be incomplete)",
        inc.length ? "Not finished yet: " + inc.join(", ") + "." : "Every self-test has run.");
    }
    const v = C.voltage, rpm = val("rpm") || 0;
    if (v) {
      if (rpm > 400) { const vd = v >= 13.4 && v <= 14.8 ? "ok" : v < 13 || v > 15.2 ? "bad" : "warn"; add("Electrical", "Charging voltage (engine running)", vd, v.toFixed(1) + " V", "13.4 to 14.8 V", vd === "ok" ? "The alternator is charging normally." : "Low means a weak alternator or loose belt; high means a faulty regulator."); }
      else { const vd = v >= 12.4 ? "ok" : v >= 12.1 ? "warn" : "bad"; add("Electrical", "Battery voltage (engine off)", vd, v.toFixed(1) + " V", "12.4 to 12.8 V", vd === "ok" ? "Battery charge looks good." : "Below 12.4 V at rest the battery is partly flat or ageing."); }
    }
    const cool = val("coolant");
    if (cool != null) {
      const [lo, hi] = PROFILE.normal_coolant_c;
      if (cool > hi + 4) add("Cooling", "Coolant temperature", "bad", cool + " °C", `${lo} to ${hi} °C`, "Running hot. Stop and check coolant level, radiator fan and thermostat.");
      else add("Cooling", "Coolant temperature", cool >= lo || rpm < 400 ? "ok" : "info", cool + " °C", `${lo} to ${hi} °C`, cool >= lo ? "Normal." : "Warming up.");
    }
    const lt = warm.map((p) => p.ltft).filter((x) => x != null), st = warm.map((p) => p.stft).filter((x) => x != null);
    if (lt.length) {
      const l = mean(lt), s = st.length ? mean(st) : 0, tot = l + s, vd = Math.abs(tot) <= 10 ? "ok" : Math.abs(tot) <= 20 ? "warn" : "bad";
      add("Fuel system", "Fuel trims (long + short, warm)", vd, `${tot >= 0 ? "+" : ""}${tot.toFixed(1)}% (LT ${l.toFixed(1)}, ST ${s.toFixed(1)})`, "Within ±10%",
        vd === "ok" ? "The engine's mixture is well balanced." : tot > 0 ? "Positive: the ECU is adding fuel, so air is getting in unmetered (vacuum or intake leak) or fuel delivery is weak." : "Negative: the ECU is removing fuel; look for a leaking injector or purge valve.");
    }
    if (idle.length >= 10) {
      const rp = idle.map((p) => p.rpm), m = mean(rp), s = sd(rp), [lo, hi] = PROFILE.idle_rpm;
      add("Engine", "Warm idle speed", m >= lo - 50 && m <= hi + 100 ? "ok" : "warn", Math.round(m) + " rpm", `${lo} to ${hi} rpm`, m >= lo - 50 && m <= hi + 100 ? "Normal idle." : "Idle is off target: a dirty throttle body or vacuum leak is the usual cause.");
      add("Engine", "Idle smoothness", s < 25 ? "ok" : s < 60 ? "warn" : "bad", "±" + Math.round(s) + " rpm", "Under ±25 rpm", s < 25 ? "Smooth." : "Hunting or rough idle: check plugs, coils and for vacuum leaks.");
    }
    const rr = roughRunning(idle);
    if (rr) add("Engine", "Rough running at idle", rr.verdict, rr.per_min.toFixed(1) + " events/min", "Under 1 per minute",
      rr.verdict === "ok" ? "Smooth: no sign of misfires." : "Sudden rpm drops with lean spikes on the front O2 sensor, the usual signature of a misfire. Check spark plugs and ignition coils; the scanner samples slowly, so treat this as a hint.");
    if (C.cranks.length) {
      const x = C.cranks[0], [vd, ex] = crankVerdict(x.min_v, !!x.reset);
      add("Electrical", "Battery at engine start", vd, `lowest ${x.min_v.toFixed(1)} V (rest ${x.rest_v.toFixed(1)} V)`, "Lowest 10.0 V or more", ex);
    }
    const order = { bad: 0, warn: 1, unknown: 2, info: 3, ok: 4 }, worst = Math.min(4, ...checks.map((c) => order[c.verdict]));
    const codes = []; for (const kind of ["stored", "pending", "permanent"]) for (const c of dt[kind]) codes.push({ code: c, kind, desc: describe(c), advice: ADVICE[c] || "" });
    return { summary: ["Needs attention", "Some things to watch", "Not enough data yet", "Looks fine", "Looks healthy"][worst], worst, checks, codes, monitors: C.mon, freeze: C.freeze, notes: PROFILE.notes, warm_samples: warm.length, checked: dt.checked };
  }

  /* ---------------- API router (same shapes as server.py) ---------------- */
  async function tripsSummary() {
    const trips = (await DB.all("trips")).filter((t) => t.distance_km > 0.05 || t.open || t.end - t.start > 60).sort((a, b) => b.start - a.start);
    if (C.trip) { const i = trips.findIndex((t) => t.id === C.trip.id); const live = {}; for (const k in C.trip) if (!k.startsWith("_")) live[k] = C.trip[k]; if (i >= 0) trips[i] = live; }
    const t0 = now(), day = 86400;
    const tot = (since) => {     // idling split out: running mileage counts only fuel burnt while moving
      const s = trips.filter((t) => t.start >= since), sum = (f) => s.reduce((a, t) => a + (f(t) || 0), 0);
      const km = sum((t) => t.distance_km), f = sum((t) => t.fuel_l), il = sum((t) => t.idle_fuel_l), is = sum((t) => t.idle_s), dl = Math.max(f - il, 0);
      return { trips: s.length, km: r(km), fuel_l: r(f, 2), cost: Math.round(sum((t) => t.cost)), kmpl: f > 0.2 ? r(km / f) : null,
        drive_l: r(dl, 2), run_kmpl: dl > 0.1 && km > 0.5 ? r(km / dl) : null, idle_l: r(il, 2), idle_s: Math.round(is),
        idle_cost: Math.round(sum((t) => (t.idle_fuel_l || 0) * (t.fuel_price || 0))), idle_lph: is > 60 ? r(il / (is / 3600), 2) : null };
    };
    const daily = {};
    for (const t of trips) if (t.start >= t0 - 30 * day) { const d = new Date(t.start * 1000), key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const e = daily[key] || (daily[key] = { date: key, km: 0, cost: 0, fuel_l: 0 }); e.km += t.distance_km || 0; e.cost += t.cost || 0; e.fuel_l += t.fuel_l || 0; }
    for (const t of trips) t.kmpl = t.fuel_l > 0.05 ? r(t.distance_km / t.fuel_l) : null;
    const rec = trips.reduce((a, t) => (!a || (t.max_speed || 0) > (a.max_speed || 0) ? t : a), null);
    return { trips, record: rec ? { max_speed: rec.max_speed, start: rec.start, id: rec.id } : null, week: tot(t0 - 7 * day), month: tot(t0 - 30 * day), all: tot(0),
      daily: Object.values(daily).sort((a, b) => a.date.localeCompare(b.date)) };
  }
  async function snapshot() {
    const trip = C.trip ? Object.fromEntries(Object.entries(C.trip).filter(([k]) => !k.startsWith("_"))) : null;
    if (trip) trip.kmpl = trip.fuel_l > 0.05 ? r(trip.distance_km / trip.fuel_l) : null;
    if (!C._rec || now() - C._recTs > 10) { C._rec = (await tripsSummary()).record; C._recTs = now(); }
    let rec = C._rec; if (C.trip && (!rec || C.trip.max_speed > (rec.max_speed || 0))) rec = { id: C.trip.id, start: C.trip.start, max_speed: C.trip.max_speed };
    return { state: C.state, state_msg: C.state_msg, sim: C.sim, info: C.info, voltage: C.voltage, live: JSON.parse(JSON.stringify(C.live)), derived: C.derived, trip,
      dtc_count: C.dtcs.stored.length + C.dtcs.pending.length, dtc_codes: [...C.dtcs.stored, ...C.dtcs.pending, ...C.dtcs.permanent],
      dtc_checked: C.dtcs.checked, mil: !!(C.mon && C.mon.mil), local: true, has_port: !!C.port,
      link: { connects: C.connects, since: C.since, ...(C.elm ? C.elm.stats : {}) }, bridge: null, settings: SETTINGS, profile_name: PROFILE.name, ts: now(), record: rec };
  }
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const todayStr = () => { const d = new Date(); return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`; };
  function nativePrice() {          // Android app: read the price site directly (no GitHub copy needed)
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { window.__androidPrice = null; reject(new Error("The price site did not answer")); }, 20000);
      window.__androidPrice = (d) => { clearTimeout(t); window.__androidPrice = null; d && !d.error ? resolve(d) : reject(new Error((d && d.error) || "No price")); };
      window.AndroidSerial.fetchPrice();
    });
  }
  async function sharedPrice() {     // Chrome version: the daily copy on GitHub (the browser cannot read the price site itself)
    const r = await fetch(PRICE_URL, { cache: "no-cache" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return { ...(await r.json()), source: "shared daily file" };
  }
  let priceInFlight = null;
  function pickPrice() {             // one check at a time: overlapping checks share the same result
    if (!priceInFlight) priceInFlight = pickPriceNow().finally(() => { priceInFlight = null; });
    return priceInFlight;
  }
  async function pickPriceNow() {    // native first (Android app), then the shared daily file
    let d = null;
    if (typeof window !== "undefined" && window.AndroidSerial && window.AndroidSerial.fetchPrice) { try { d = await nativePrice(); } catch (e) { d = null; } }
    if (!d) { try { d = await sharedPrice(); } catch (e) { d = null; } }
    return d && d.price >= 60 && d.price <= 200 ? d : null;
  }
  async function refreshPrice(force) {
    if (!force && (!SETTINGS.auto_price || SETTINGS.price_date === todayStr())) return SETTINGS;
    const d = await pickPrice();
    if (!d) {
      if (force) throw new Error("Could not get today's price; check the internet connection");
      return SETTINGS;
    }
    if (SETTINGS.fuel_price !== d.price) note("info", `Petrol price updated: ₹${d.price.toFixed(2)} (${d.date})`);
    return saveSettings({ fuel_price: d.price, price_date: d.date, auto_price: true, fuel_price_note: `Petrol ${d.date}, ${d.source || "Goodreturns, Chennai"} (updated daily)` });
  }
  async function importData(d) {      // same merge rules as import_data() in server.py
    if (!d || !Array.isArray(d.trips)) throw new Error("This backup has no trips");
    const have = (await DB.all("trips")).map((t) => t.start), byTrip = {};
    for (const x of d.samples || []) (byTrip[x.trip_id] = byTrip[x.trip_id] || []).push(x);
    let added = 0, skipped = 0;
    for (const t of d.trips) {
      if (typeof t.start !== "number" || have.some((h) => Math.abs(t.start - h) < 2)) { skipped++; continue; }
      const copy = { ...t, open: 0 }; delete copy.id; delete copy.kmpl;
      const id = await DB.add("trips", copy);
      for (const x of byTrip[t.id] || []) { const y = { ...x, trip_id: id }; delete y.rowid; await DB.add("samples", y); }
      have.push(t.start); added++;
    }
    const fh = (await DB.all("fillups")).map((f) => f.ts); let fAdded = 0;
    for (const f of d.fillups || []) if (typeof f.ts === "number" && !fh.some((h) => Math.abs(f.ts - h) < 60)) { const c = { ...f }; delete c.id; await DB.add("fillups", c); fAdded++; }
    for (const c of d.cranks || []) if (typeof c.ts === "number" && !C.cranks.some((h) => Math.abs(c.ts - h.ts) < 30)) C.cranks.push(c);
    C.cranks.sort((a, b) => b.ts - a.ts); await DB.put("kv", C.cranks, "cranks");
    C._recTs = 0;
    note("info", `Backup merged: ${added} trips added, ${skipped} already here`);
    return { ok: true, trips_added: added, trips_skipped: skipped, fillups_added: fAdded };
  }
  async function addFillup(litres, price) {
    if (!(litres >= 1 && litres <= 80)) throw new Error("Litres must be between 1 and 80");
    const fills = (await DB.all("fillups")).sort((a, b) => b.ts - a.ts), last = fills[0];
    let est = 0, km = 0, factor = null;
    if (last) {
      for (const t of await DB.all("trips")) if (t.start >= last.ts) { est += t.fuel_l || 0; km += t.distance_km || 0; }
      if (est > 3) { factor = r(litres / est, 3); await saveSettings({ fuel_factor: Math.min(2, Math.max(0.5, r(SETTINGS.fuel_factor * (0.5 + 0.5 * factor), 3))) }); }
    }
    await DB.add("fillups", { ts: now(), litres, price: price || SETTINGS.fuel_price, est_l: est, km, factor });
    if (price) await saveSettings({ fuel_price: price, fuel_price_note: "From your fill-up on " + new Date().toLocaleDateString("en-IN") });
    return { ok: true, estimated_l: r(est, 2), km: r(km), factor, settings: SETTINGS };
  }
  async function api(path, body) {
    const u = new URL(path, location.href), p = u.pathname.replace(/^.*\/api\//, "/api/"), q = Object.fromEntries(u.searchParams);
    if (body === undefined) {
      if (p === "/api/state") return snapshot();
      if (p === "/api/history") { const cut = now() - Math.min(+(q.sec || 300), 900); return C.hist.filter((x) => x.ts >= cut); }
      if (p === "/api/health") return health();
      if (p === "/api/log") return C.log;
      if (p === "/api/trips") return tripsSummary();
      if (p === "/api/trip") {
        const id = +q.id; let trip = await DB.get("trips", id);
        if (C.trip && C.trip.id === id) trip = Object.fromEntries(Object.entries(C.trip).filter(([k]) => !k.startsWith("_")));
        const rows = (await DB.byIndex("samples", "trip", id)).sort((a, b) => a.ts - b.ts), step = Math.max(1, Math.floor(rows.length / 600));
        return { trip, samples: rows.filter((_, i) => i % step === 0) };
      }
      if (p === "/api/fillups") return (await DB.all("fillups")).sort((a, b) => b.ts - a.ts);
      if (p === "/api/export") return { kind: "sx4-obd-data", version: 1, device: "tablet", exported: now(),
        trips: (await DB.all("trips")).filter((t) => !t.open), samples: (await DB.all("samples")).filter((x) => x.trip_id != null),
        fillups: await DB.all("fillups"), cranks: C.cranks };
      if (p === "/api/hidden") return { vehicle_info: C.vinfo, adapter: C.info, supported: C.supported.map((x) => x.toString(16).padStart(2, "0").toUpperCase()),
        all_pids: C.supported.map((x) => { const s = M[x] || ["?", "PID " + x.toString(16).toUpperCase(), ""], k = "01" + x.toString(16).padStart(2, "0").toUpperCase();
          return { pid: k.slice(2), name: s[1], raw: (C.raw[k] || {}).hex, value: (C.live[s[0]] || {}).value, unit: s[2] }; }),
        freeze: C.freeze, mode06: C.mode06, mfr: mfrReport(), scan: { ...C.scan }, watch_mfr: C.watch, monitors: C.mon, profile: PROFILE };
      throw new Error("not found");
    }
    if (p === "/api/settings") {
      const ch = {};
      if (body.fuel_price != null) { const f = parseFloat(body.fuel_price); if (!(f >= 30 && f <= 300)) throw new Error("Fuel price looks wrong"); ch.fuel_price = f; ch.fuel_price_note = "Set by you on " + new Date().toLocaleDateString("en-IN"); ch.auto_price = false; }
      if (body.auto_price != null) ch.auto_price = !!body.auto_price;
      return saveSettings(ch);
    }
    if (p === "/api/price/refresh") return refreshPrice(true);
    if (p === "/api/import") return importData(body);
    if (p === "/api/fillup") return addFillup(parseFloat(body.litres), parseFloat(body.price) || 0);
    if (p === "/api/reconnect") {
      C.paused = false; C.pauseMsg = null; C.failSince = null;
      if (C.elm) await C.elm.close(); C.state = "connecting"; if (C.wake) C.wake();
      return { ok: true };
    }
    if (p === "/api/pause") { await stopTrying("Stopped by you. Tap Reconnect to try again."); return { ok: true }; }
    if (p === "/api/refresh_codes") { if (!(C.elm && C.elm.connected)) throw new Error("Not connected to the car"); await readDtcs(); return health(); }
    if (p === "/api/raw") { const cmd = checkSafe(String(body.cmd || "")); if (!(C.elm && C.elm.connected)) throw new Error("Not connected to the car"); return { lines: await C.elm.send(cmd, 6) }; }
    if (p === "/api/watch") { C.watch = !!body.on; return { ok: true }; }
    if (p === "/api/scan/stop") { C.scan.running = false; return { ok: true }; }
    if (p === "/api/mode06") {
      if (!(C.elm && C.elm.connected)) throw new Error("Not connected to the car");
      const [, d] = engine(await C.elm.request("0600")); C.mode06 = [];
      if (d && d.length >= 6 && d[0] === 0x46) for (const tid of bitmap(0, d.slice(2, 6)).slice(0, 32)) {
        if (tid % 32 === 0) continue;
        for (const [, x] of await C.elm.request("06" + tid.toString(16).padStart(2, "0").toUpperCase())) {
          if (C.elm.isCan) {            // 46 MID [TID UAS V V MIN MIN MAX MAX]*
            for (let i = 2; i + 9 <= x.length; i += 9) {
              const v = u16(x, i + 2), lo = u16(x, i + 4), hi = u16(x, i + 6);
              C.mode06.push({ mid: x[1].toString(16).padStart(2, "0").toUpperCase(), tid: x[i].toString(16).padStart(2, "0").toUpperCase(),
                unit_id: x[i + 1].toString(16).padStart(2, "0").toUpperCase(), value: v, min: lo, max: hi, pass: lo <= v && v <= hi });
            }
          } else if (x.length >= 7) {   // 46 TID CID V V LIM LIM
            const lim = u16(x, 5), v = u16(x, 3), isMin = !!(x[2] & 0x80);
            C.mode06.push({ tid: x[1].toString(16).toUpperCase(), comp: (x[2] & 0x7F).toString(16).toUpperCase(), value: v, min: isMin ? lim : null, max: isMin ? null : lim, pass: isMin ? v >= lim : v <= lim });
          }
        }
      }
      return C.mode06;
    }
    if (p === "/api/scan") {
      const svc = body.service || "21";
      if (C.scan.running) throw new Error("A scan is already running");
      if (!(C.elm && C.elm.connected)) throw new Error("Not connected to the car");
      Object.assign(C.scan, { running: true, done: 0, total: 256, service: svc, found: 0 });
      (async () => {
        for (let id = 0; id < 256 && C.scan.running; id++) {
          const h = id.toString(16).padStart(2, "0").toUpperCase();
          try { await readMfr(svc + (svc === "21" ? h : "F1" + h)); } catch (e) { await sleep(3000); }
          C.scan.done++; C.scan.found = Object.keys(C.mfr).length;
        }
        C.scan.running = false; note("info", `Scan finished: ${Object.keys(C.mfr).length} blocks answered`);
      })();
      return { ok: true };
    }
    throw new Error("not found");
  }

  /* ---------------- start up ---------------- */
  function pickAndroidDevice() {
    return new Promise((resolve, reject) => {
      let list; try { list = JSON.parse(window.AndroidSerial.devices()); } catch (e) { list = []; }
      if (list.error) return reject(new Error(list.error));
      if (!list.length) return reject(new Error("No paired Bluetooth devices. Pair the scanner in Android Bluetooth settings first."));
      const m = document.createElement("div"); m.className = "modal";
      m.innerHTML = `<div class="modal-box" style="max-width:420px"><div class="modal-head"><h3>Choose your scanner</h3><button class="btn ghost" data-x>Cancel</button></div>
        ${list.map((d, i) => `<div class="row"><button class="btn ghost" style="flex:1;text-align:left" data-i="${i}">${d.name.replace(/[<>&"]/g, "")} <span class="muted small">${d.address}</span></button></div>`).join("")}</div>`;
      document.body.appendChild(m);
      m.addEventListener("click", (e) => {
        const b = e.target.closest("button"); if (!b && e.target !== m) return;
        m.classList.add("closing"); setTimeout(() => m.remove(), 150);
        if (b && b.dataset.i != null) resolve(list[+b.dataset.i].address); else reject(Object.assign(new Error("cancelled"), { name: "NotFoundError" }));
      });
    });
  }
  async function choosePort() {
    if (IS_ANDROID) {
      const address = await pickAndroidDevice();
      C.port = address; C.sim = false; C.paused = false; C.failSince = null; await saveSettings({ android_address: address });
      if (C.elm) await C.elm.close(); C.elm = null;
      note("info", "Scanner chosen: " + address);
      keepAwake();
      return;
    }
    if (!("serial" in navigator)) throw new Error("This browser cannot reach Bluetooth scanners. Use Chrome 138 or newer (not Samsung Internet).");
    const port = await navigator.serial.requestPort({ allowedBluetoothServiceClassIds: [SPP], filters: [{ bluetoothServiceClassId: SPP }] });
    C.port = port; C.sim = false; C.paused = false; C.failSince = null; if (C.elm) await C.elm.close(); C.elm = null;
    note("info", "Scanner chosen");
    keepAwake();
  }
  async function keepAwake() {
    try { if ("wakeLock" in navigator && !C.wakeLock && document.visibilityState === "visible") { C.wakeLock = await navigator.wakeLock.request("screen"); C.wakeLock.addEventListener("release", () => (C.wakeLock = null)); } } catch (e) {}
  }
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") keepAwake(); });
  async function exportData() {
    const data = { exported: new Date().toISOString(), car: PROFILE.name, settings: SETTINGS, trips: await DB.all("trips"), fillups: await DB.all("fillups"), samples: await DB.all("samples") };
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
    a.download = `sx4-obd-${new Date().toISOString().slice(0, 10)}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  async function fetchTables() {
    const r = await fetch("obd-tables.json", { cache: "no-cache" });
    if (!r.ok) throw new Error("Could not load obd-tables.json");
    loadTables(await r.json());
  }
  async function init() {
    await fetchTables();
    await DB.open();
    SETTINGS = { ...DEFAULTS, ...((await DB.get("kv", "settings")) || {}) };
    C.gears = new Gears((await DB.get("kv", "gear_hist")) || {});
    C.cranks = (await DB.get("kv", "cranks")) || [];
    // close trips left open by a closed tab, and seed the charts with the last 15 minutes
    for (const t of await DB.all("trips")) if (t.open) { t.open = 0; await DB.put("trips", t); }
    C.hist = (await DB.byIndex("samples", "ts", IDBKeyRange.lowerBound(now() - 900))).sort((a, b) => a.ts - b.ts);
    C.sim = new URLSearchParams(location.search).has("sim");
    if (!C.sim && IS_ANDROID && SETTINGS.android_address) { C.port = SETTINGS.android_address; keepAwake(); }
    if (!C.sim && !IS_ANDROID && "serial" in navigator) { const ports = await navigator.serial.getPorts(); if (ports.length) { C.port = ports[0]; keepAwake(); } }
    if (!C.sim && !IS_ANDROID && !("serial" in navigator)) C.state_msg = "This browser cannot reach Bluetooth scanners. Open this page in Chrome 138 or newer.";
    run();
    refreshPrice(false); setInterval(() => refreshPrice(false), 3600 * 1000);
  }
  // Node tests load this file without a browser and only use the pure functions.
  const TEST = { AndroidLink, pickPrice, todayStr, o2Trim: trim, roughRunning, crankVerdict, loadTables, parseFrames, engine, checkSafe, parseDtcs, monitors, describe, gearOf, fuelRate, bitmap, rnd, SimLink, ELM, Gears,
    decode: (pid, d) => M[pid][3](d), get M() { return M; }, get LEN() { return LEN; }, setSettings: (s) => { SETTINGS = { ...SETTINGS, ...s }; } };
  if (typeof window === "undefined") { module.exports = TEST; return; }
  window.LOCAL_API = { api, ready: init(), choosePort, exportData, get sim() { return C.sim; } };
  if (typeof navigator !== "undefined" && !IS_ANDROID && "serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
})();
