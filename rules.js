"use strict";
/* Pure rules shared by the Mac page and the tablet app (and run by the Node tests):
   lean test verdict, driving score, shift advice, and the encrypted backup format. */

function leanVerdict(idleT, highT) {
  const f = (x) => (x >= 0 ? "+" : "") + x.toFixed(1) + "%";
  const nums = `Fuel trim ${f(idleT)} at idle, ${f(highT)} at 2,500 rpm.`;
  if (idleT > 10 && (highT <= 8 || highT <= idleT - 8))
    return { verdict: "warn", title: "Vacuum leak likely", text: `${nums} The engine runs lean at idle but nearly normal at higher rpm, the classic sign of air leaking in after the air flow sensor: check the intake hose and its clamps, the PCV hose, the brake booster hose and the throttle body gasket. A workshop smoke test finds it quickly.` };
  if (idleT > 10)
    return { verdict: "warn", title: "Lean at all speeds", text: `${nums} The engine is lean at idle and at 2,500 rpm, which points to the air flow sensor reading low (clean it with MAF cleaner spray) or weak fuel delivery (fuel filter or pump; a fuel pressure test confirms).` };
  if (highT > 10)
    return { verdict: "warn", title: "Lean at higher rpm only", text: `${nums} Normal at idle but lean when more fuel is needed: suspect fuel delivery (filter, pump or pressure regulator).` };
  if (idleT < -10 || highT < -10)
    return { verdict: "warn", title: "Running rich", text: `${nums} The ECU is removing fuel: check for a leaking injector, a purge valve stuck open, or a faulty O2 sensor.` };
  return { verdict: "ok", title: "Mixture is fine", text: `${nums} Both are within ±10%, so there is no sign of a leak or sensor fault right now.` };
}

/* 0 to 100: hard acceleration and braking, over-revving, idling share and very high speed cost points */
function tripScore(t) {
  if (!t || (t.distance_km || 0) < 0.5) return null;
  const per10 = 10 / Math.max(t.distance_km, 1);
  const idleShare = (t.idle_s || 0) / Math.max((t.idle_s || 0) + (t.moving_s || 0), 1);
  const parts = {
    "Hard acceleration": Math.min(25, (t.harsh_accel || 0) * per10 * 5),
    "Hard braking": Math.min(25, (t.harsh_brake || 0) * per10 * 6),
    "Over 5,500 rpm": Math.min(15, (t.over_rev || 0) * per10 * 5),
    "Idling": Math.min(20, Math.max(0, idleShare - 0.15) * 60),
    "Over 100 km/h": (t.max_speed || 0) > 100 ? Math.min(15, ((t.max_speed || 0) - 100) / 2) : 0,
  };
  const score = Math.max(0, Math.round(100 - Object.values(parts).reduce((a, b) => a + b, 0)));
  return { score, parts };
}

/* gear ratios from the shared profile; returns "" when there is nothing to say */
function shiftAdvice(gear, rpm, throttle, speed, ratios) {
  if (!ratios || !gear || rpm == null) return "";
  if (gear < ratios.length && rpm > 2600 && (throttle == null || throttle < 45)) {
    const next = rpm * ratios[gear] / ratios[gear - 1];
    if (next >= 1500) return `Shift up to ${gear + 1} (about ${(Math.round(next / 50) * 50).toLocaleString("en-IN")} rpm)`;
  }
  if (gear >= 2 && rpm < 1200 && speed > 10 && throttle != null && throttle > 30) return `Shift down to ${gear - 1}: the engine is labouring`;
  return "";
}

/* Estimated engine torque: this ECU does not report torque (PIDs 61 to 63), so it is calculated
   load (0 to 100% of the air the engine can take at that rpm) times the M16A's full-load torque curve. */
function torqueAt(rpm, curve) {
  if (!curve || !curve.length || rpm == null) return null;
  if (rpm <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i++) {
    const [r0, t0] = curve[i - 1], [r1, t1] = curve[i];
    if (rpm <= r1) return t0 + ((t1 - t0) * (rpm - r0)) / (r1 - r0);
  }
  return curve[curve.length - 1][1];
}
function estTorque(load, rpm, curve) {
  if (load == null || rpm == null || rpm < 500) return null;
  return Math.max(0, (load / 100) * torqueAt(rpm, curve));
}
const powerKw = (nm, rpm) => (nm == null || rpm == null ? null : (nm * rpm) / 9549);

/* 0 to 60 and 0 to 100 km/h timer: arms after a full stop, aborts if the car slows down on the way */
function makeLaunchTimer() {
  const st = { phase: "idle", stopSince: null, t0: null, t60: null, last: 0, lastV: 0 };
  return function update(t, v) {
    let done = null;
    if (v == null) return { phase: st.phase, done };
    if (v < 1) {
      st.stopSince = st.stopSince ?? t;
      if (t - st.stopSince >= 1) { st.phase = "armed"; st.t0 = null; st.t60 = null; }
    } else {
      st.stopSince = null;
      if (st.phase === "armed") { st.phase = "running"; st.t0 = st.last && st.lastV < 1 ? st.last : t; }
      if (st.phase === "running") {
        if (v < st.lastV - 3 || t - st.t0 > 60) st.phase = "idle";
        else {
          if (st.t60 == null && v >= 60) st.t60 = t - st.t0;
          if (v >= 100) { done = { t60: st.t60, t100: t - st.t0 }; st.phase = "idle"; }
        }
      }
    }
    st.last = t; st.lastV = v;
    return { phase: st.phase, elapsed: st.phase === "running" ? t - st.t0 : null, t60: st.t60, done };
  };
}

/* Encrypted backup: AES-GCM with a key from the password (PBKDF2-SHA256, 250,000 rounds), gzip inside. */
const BACKUP_FORMAT = "sx4-obd-backup";
const b64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function gz(u8, mode) {
  const stream = new Blob([u8]).stream().pipeThrough(mode === "c" ? new CompressionStream("gzip") : new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function backupKey(password, salt, iter) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iter }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function encryptBackup(obj, password) {
  if (!password || password.length < 6) throw new Error("Use a password of at least 6 characters");
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12)), iter = 250000;
  const plain = await gz(new TextEncoder().encode(JSON.stringify(obj)), "c");
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await backupKey(password, salt, iter), plain));
  return JSON.stringify({ format: BACKUP_FORMAT, version: 1, kdf: "PBKDF2-SHA256", iter, salt: b64(salt), iv: b64(iv), data: b64(ct) });
}
async function decryptBackup(text, password) {
  let o;
  try { o = JSON.parse(text); } catch (e) { throw new Error("This is not a backup file"); }
  if (o.format !== BACKUP_FORMAT) {
    if (o.trips) return o;                                     // an unencrypted download from an older version
    throw new Error("This is not an SX4 OBD backup file");
  }
  let plain;
  try { plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(o.iv) }, await backupKey(password, unb64(o.salt), o.iter), unb64(o.data)); }
  catch (e) { throw new Error("Wrong password, or the file is damaged"); }
  return JSON.parse(new TextDecoder().decode(await gz(new Uint8Array(plain), "d")));
}

if (typeof module !== "undefined") module.exports = { leanVerdict, tripScore, shiftAdvice, encryptBackup, decryptBackup, torqueAt, estTorque, powerKw, makeLaunchTimer };
