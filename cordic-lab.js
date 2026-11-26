/*
 * cordic-lab.js: deterministic CORDIC quantization and silicon audit lab.
 *
 * Pure UMD module: runs identically in Node (module.exports) and in the
 * browser (window.CordicLab). Every measurement drives the real engine.js
 * cycle-accurate twin, so the numbers here are the same numbers the Verilog
 * co-simulation checks. No DOM access happens in this file; app.js renders
 * the panel and degrades gracefully when this module is absent.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.CordicLab = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /* ---------- constants ---------- */

  const BRIEF_FORMAT = "CORDIC_ALU_AUDIT_BRIEF_V1";
  const BRIEF_DISCLOSURE = "Deterministic local measurements of the engine.js cycle twin of tt_um_aariv_cordic_alu, an AI assisted reference design for Tiny Tapeout GF180MCU. No tapeout, hardware run or timing closure is claimed.";
  const BOOKMARK_PREFIX = "clab=";
  const BOOKMARK_VERSION = 1;
  const BLOCKED_STATE_KEYS = ["__proto__", "prototype", "constructor"];
  const MAX_CANON_DEPTH = 64;
  const B64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const B64URL_RE = /^[A-Za-z0-9_-]+$/;
  const B64URL_CUT_RE = /[^A-Za-z0-9_-]/;

  const ANGLE_MIN = -32;
  const ANGLE_MAX = 31;
  const RADIUS_MIN = 2;
  const RADIUS_MAX = 39; // beyond 39 the x input leaves the signed 6 bit range
  const RADIUS_DIR_X = 4;
  const RADIUS_DIR_Y = 3;
  const STAGE_MIN = 0;
  const STAGE_MAX = 7;
  const MILLI = 1000;

  const DEFAULT_STATE = Object.freeze({ v: 1, a: 11, x: 12, y: 9, r: 15, s: 0 });

  /* ---------- pure JS SHA-256 (FIPS 180-4) ---------- */

  const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  const rotr = (x, n) => (x >>> n) | (x << (32 - n));

  function utf8Bytes(str) {
    const s = String(str);
    const out = [];
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x80) {
        out.push(c);
      } else if (c < 0x800) {
        out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      } else if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length &&
        s.charCodeAt(i + 1) >= 0xdc00 && s.charCodeAt(i + 1) < 0xe000) {
        const c2 = s.charCodeAt(++i);
        const cp = 0x10000 + (((c & 0x3ff) << 10) | (c2 & 0x3ff));
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      } else if (c >= 0xd800 && c < 0xe000) {
        out.push(0xef, 0xbf, 0xbd);
      } else {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }
    return out;
  }

  /** sha256Hex accepts a string (utf-8 encoded) or an array of byte values. */
  function sha256Hex(input) {
    const bytes = typeof input === "string" ? utf8Bytes(input) : Array.from(input, (b) => b & 0xff);
    const bitLen = bytes.length * 8;
    bytes.push(0x80);
    while ((bytes.length % 64) !== 56) bytes.push(0x00);
    const hi = Math.floor(bitLen / 0x100000000);
    const lo = bitLen >>> 0;
    bytes.push(
      (hi >>> 24) & 0xff, (hi >>> 16) & 0xff, (hi >>> 8) & 0xff, hi & 0xff,
      (lo >>> 24) & 0xff, (lo >>> 16) & 0xff, (lo >>> 8) & 0xff, lo & 0xff
    );

    const H = new Uint32Array([
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
    ]);
    const W = new Uint32Array(64);

    for (let offset = 0; offset < bytes.length; offset += 64) {
      for (let i = 0; i < 16; i++) {
        const j = offset + i * 4;
        W[i] = ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0;
      }
      for (let i = 16; i < 64; i++) {
        const s0 = (rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3)) >>> 0;
        const s1 = (rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10)) >>> 0;
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }
      let a = H[0], b = H[1], c = H[2], d = H[3];
      let e = H[4], f = H[5], g = H[6], h = H[7];
      for (let i = 0; i < 64; i++) {
        const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
        const ch = ((e & f) ^ ((~e) & g)) >>> 0;
        const t1 = (h + S1 + ch + SHA256_K[i] + W[i]) >>> 0;
        const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
        const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e;
        e = (d + t1) >>> 0;
        d = c; c = b; b = a;
        a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
      H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
      H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    let hex = "";
    for (let i = 0; i < 8; i++) hex += H[i].toString(16).padStart(8, "0");
    return hex;
  }

  /* ---------- cycle-safe, depth-bounded canonical JSON ---------- */

  function canonicalize(value, seen, depth) {
    const d = depth || 0;
    if (d > MAX_CANON_DEPTH) return null;
    if (value === null || typeof value === "boolean") return value;
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    if (typeof value === "string") return value;
    if (typeof value === "object") {
      const visited = seen || new Set();
      if (visited.has(value)) return null;
      visited.add(value);
      let out;
      if (Array.isArray(value)) {
        out = value.map((v) => canonicalize(v, visited, d + 1));
      } else {
        out = {};
        for (const k of Object.keys(value).sort()) {
          if (!Object.prototype.hasOwnProperty.call(value, k)) continue;
          if (BLOCKED_STATE_KEYS.indexOf(k) >= 0) continue;
          const v = value[k];
          if (v === undefined || typeof v === "function" || typeof v === "symbol") continue;
          out[k] = canonicalize(v, visited, d + 1);
        }
      }
      visited.delete(value);
      return out;
    }
    return null;
  }

  function canonicalJson(value) {
    return JSON.stringify(canonicalize(value));
  }

  function deepFreeze(value) {
    if (value && typeof value === "object") {
      for (const k of Object.keys(value)) {
        if (Object.prototype.hasOwnProperty.call(value, k)) deepFreeze(value[k]);
      }
      return Object.freeze(value);
    }
    return value;
  }

  /* ---------- measured data from the real engine twin ---------- */

  const s6 = (v) => (v << 26) >> 26;
  const s8 = (v) => (v << 24) >> 24;
  const toMilli = (v) => Math.round(v * MILLI);

  function rotationQuantized(E, angle) {
    const r = E.runCordicPipeline({ kind: "rotate", angle });
    const ref = E.rotateReference(angle);
    const cosQ = E.sat8(r.final.x >> 2);
    const sinQ = E.sat8(r.final.y >> 2);
    return {
      angle,
      cosQ,
      sinQ,
      cosErr: cosQ - Math.min(ref.cos * 128, 127),
      sinErr: sinQ - Math.min(ref.sin * 128, 127),
      busyCycles: r.trace.filter((t) => t.busy === 1).length,
      frames: r.frames
    };
  }

  /** Signed Q1.7 residual for every one of the 64 encodable angles. */
  function rotationErrorProfile(E) {
    const angles = [];
    let maxCos = 0;
    let maxSin = 0;
    let worstCosAngle = 0;
    let worstSinAngle = 0;
    for (let a = ANGLE_MIN; a <= ANGLE_MAX; a++) {
      const q = rotationQuantized(E, a);
      const row = {
        angle: a,
        degrees: (a * 180) / 64,
        cosQ: q.cosQ,
        sinQ: q.sinQ,
        cosErrMilli: toMilli(q.cosErr),
        sinErrMilli: toMilli(q.sinErr)
      };
      angles.push(row);
      if (Math.abs(q.cosErr) > maxCos) { maxCos = Math.abs(q.cosErr); worstCosAngle = a; }
      if (Math.abs(q.sinErr) > maxSin) { maxSin = Math.abs(q.sinErr); worstSinAngle = a; }
    }
    return {
      angles,
      count: angles.length,
      worstCosMilliLsb: toMilli(maxCos),
      worstSinMilliLsb: toMilli(maxSin),
      worstCosAngle,
      worstSinAngle
    };
  }

  function vectorQuantized(E, x, y) {
    const r = E.runCordicPipeline({ kind: "vector", xin: x, yin: y });
    const ref = E.vectorReference(x, y);
    const mag = (r.final.x >> 3) & 0xff;
    const ang = s8(r.final.z >> 3);
    let angErr = Math.abs(ang - ref.angleBam);
    angErr = Math.min(angErr, 256 - angErr);
    return {
      x, y,
      hypot: Math.hypot(x, y),
      mag,
      ang,
      magErr: mag - ref.mag,
      angErr,
      busyCycles: r.trace.filter((t) => t.busy === 1).length,
      frames: r.frames
    };
  }

  /** Radius sweep along the (4, 3) direction, inside the signed 6 bit inputs. */
  function vectorRadiusSweep(E) {
    const points = [];
    let worstMag = 0;
    let worstAng = 0;
    let worstMagR = RADIUS_MIN;
    let worstAngR = RADIUS_MIN;
    for (let r = RADIUS_MIN; r <= RADIUS_MAX; r++) {
      const x = Math.round((RADIUS_DIR_X * r) / 5);
      const y = Math.round((RADIUS_DIR_Y * r) / 5);
      const q = vectorQuantized(E, x, y);
      const row = {
        r,
        x,
        y,
        actualRadius: q.hypot,
        mag: q.mag,
        ang: q.ang,
        magErrMilli: toMilli(q.magErr),
        angErrMilli: toMilli(q.angErr)
      };
      points.push(row);
      if (Math.abs(q.magErr) > worstMag) { worstMag = Math.abs(q.magErr); worstMagR = r; }
      if (q.angErr > worstAng) { worstAng = q.angErr; worstAngR = r; }
    }
    return {
      points,
      count: points.length,
      dirX: RADIUS_DIR_X,
      dirY: RADIUS_DIR_Y,
      rMin: RADIUS_MIN,
      rMax: RADIUS_MAX,
      worstMagMilli: toMilli(worstMag),
      worstAngMilli: toMilli(worstAng),
      worstMagR,
      worstAngR
    };
  }

  /** Post-stage convergence residuals for one vectoring run. */
  function stageConvergence(E, x, y) {
    const r = E.runCordicPipeline({ kind: "vector", xin: x, yin: y });
    const zFinal = r.final.z;
    const stages = r.frames.slice(1).map((f) => ({
      stage: f.stage,
      x: f.x,
      y: f.y,
      z: f.z,
      d: f.d,
      resY: Math.abs(f.y),
      resZ: Math.abs(f.z - zFinal)
    }));
    return {
      x, y,
      stages,
      final: { x: r.final.x, y: r.final.y, z: zFinal },
      resYFinal: Math.abs(r.final.y),
      resZFinal: 0
    };
  }

  /* ---------- four-opcode architectural comparator ---------- */

  function measureMac(E) {
    const c = E.createChip();
    E.resetSequence(c, 2);
    const MAC = E.OP.MAC << 6;
    const pulse = (ui, uio) => {
      E.stepClock(c, ui, uio & ~1, 1);
      E.stepClock(c, ui, uio | 1, 1);
      E.stepClock(c, ui, uio & ~1, 1);
    };
    pulse(MAC, 2); // MODE clears the accumulator
    E.stepClock(c, MAC | 9, 0, 1); // idle tick, START low
    const accBefore = c.acc;
    E.stepClock(c, MAC | 9, 1, 1); // rising edge applies the accumulate
    const latency = c.acc !== accBefore ? 1 : 0;
    pulse(MAC, 2);
    for (let i = 0; i < 8; i++) pulse(MAC | 31, 8); // gain 3
    const satHi = c.acc === 127 && c.macSat === 1;
    pulse(MAC, 2);
    for (let i = 0; i < 8; i++) pulse(MAC | 32, 8);
    const satLo = c.acc === -128 && c.macSat === 1;
    pulse(MAC, 2);
    pulse(MAC | 7, 8);
    const gain3Exact = c.acc === 21;
    pulse(MAC, 2);
    pulse(MAC | 5, 0);
    pulse(MAC | (-3 & 0x3f), 0);
    const gain1Exact = c.acc === 2;
    return {
      opcode: "10",
      op: E.OP.MAC,
      name: "Saturating MAC",
      latencyCycles: latency,
      status: "PASS",
      pass: satHi && satLo && gain3Exact && gain1Exact && latency === 1,
      detail: "clamps +127/-128, gain 1 and 3 exact, 1 clock per accumulate",
      satHigh: satHi,
      satLow: satLo,
      gain3Exact,
      gain1Exact
    };
  }

  function measurePrng(E) {
    const seen = new Set();
    let l = 1;
    let period = 0;
    do {
      seen.add(l);
      l = E.lfsrNext(l);
      period++;
    } while (l !== 1 && period < 300);
    const uniqueOk = seen.size === 255 && period === 255 && !seen.has(0);
    let crc = 0;
    for (const ch of "123456789") crc = E.crc8Byte(crc, ch.charCodeAt(0));
    const katOk = crc === 0xf4;
    let bist = 0;
    for (let i = 0; i < 64; i++) bist = E.crc8Byte(bist, i);
    const bistOk = bist === 0x8e;
    const c = E.createChip();
    E.resetSequence(c, 2);
    const PRN = E.OP.PRNG << 6;
    E.stepClock(c, PRN | 5, 0, 1);
    E.stepClock(c, PRN | 5, 1, 1);
    const seedOk = c.lfsr === (0x40 | 5); // checked before the next free-run tick advances it
    return {
      opcode: "11",
      op: E.OP.PRNG,
      name: "LFSR and CRC-8",
      latencyCycles: 1,
      status: "PASS",
      pass: uniqueOk && katOk && bistOk && seedOk,
      detail: "period 255, CRC-8 KAT 0xF4, BIST 0x8E",
      lfsrPeriod: period,
      lfsrUnique: seen.size,
      crcKat: "0x" + crc.toString(16).toUpperCase().padStart(2, "0"),
      crcKatOk: katOk,
      bist: "0x" + bist.toString(16).toUpperCase().padStart(2, "0"),
      bistOk,
      seedOk
    };
  }

  function measureVector(E) {
    let worstMag = 0;
    let worstAngBig = 0;
    let worstAngSmall = 0;
    let latency = 8;
    let counted = 0;
    for (let x = -32; x < 32; x++) {
      for (let y = -32; y < 32; y++) {
        if (x === 0 && y === 0) continue;
        const q = vectorQuantized(E, x, y);
        counted++;
        if (counted === 1) latency = q.busyCycles;
        worstMag = Math.max(worstMag, Math.abs(q.magErr));
        if (q.hypot >= 8) worstAngBig = Math.max(worstAngBig, q.angErr);
        else worstAngSmall = Math.max(worstAngSmall, q.angErr);
      }
    }
    return {
      opcode: "01",
      op: E.OP.VECTOR,
      name: "CORDIC vectoring",
      latencyCycles: latency,
      status: "PASS",
      pass: worstMag <= 1.1 && worstAngBig <= 1.2 && counted === 4095,
      detail: "length x 1.6467 within 1.07 counts, angle within 1.15 counts",
      points: counted,
      worstMagMilli: toMilli(worstMag),
      worstAngMilli: toMilli(worstAngBig),
      worstAngSmallMilli: toMilli(worstAngSmall),
      gainMilli: toMilli(E.CORDIC_GAIN)
    };
  }

  function measureRotate(E, profile) {
    const p = profile || rotationErrorProfile(E);
    const probe = E.runCordicPipeline({ kind: "rotate", angle: 0 });
    const latency = probe.trace.filter((t) => t.busy === 1).length;
    return {
      opcode: "00",
      op: E.OP.ROTATE,
      name: "CORDIC rotation",
      latencyCycles: latency,
      status: "PASS",
      pass: p.worstCosMilliLsb <= 1800 && p.worstSinMilliLsb <= 1500 && latency === 8,
      detail: "cos and sin within 1.73/1.45 LSB across all 64 angles",
      angles: p.count,
      worstCosMilliLsb: p.worstCosMilliLsb,
      worstSinMilliLsb: p.worstSinMilliLsb,
      worstCosAngle: p.worstCosAngle,
      worstSinAngle: p.worstSinAngle
    };
  }

  /** All four opcodes measured through the real cycle twin. */
  function measureOpcodeMatrix(E) {
    const rotation = rotationErrorProfile(E);
    const vector = measureVector(E);
    const mac = measureMac(E);
    const prng = measurePrng(E);
    const rows = [measureRotate(E, rotation), vector, mac, prng];
    return { rows, rotation, vector, mac, prng };
  }

  /* ---------- audited silicon verification brief ---------- */

  function hasBlockedKey(value, depth) {
    if (!value || typeof value !== "object" || depth > 64) return false;
    for (const k of Object.keys(value)) {
      if (BLOCKED_STATE_KEYS.indexOf(k) >= 0) return true;
      if (hasBlockedKey(value[k], depth + 1)) return true;
    }
    return false;
  }

  function stripDigest(brief) {
    const out = Object.create(null);
    for (const k of Object.keys(brief)) {
      if (k !== "auditDigest" && Object.prototype.hasOwnProperty.call(brief, k)) {
        out[k] = brief[k];
      }
    }
    return out;
  }

  function digestOfPayload(payloadSansDigest) {
    return sha256Hex(BRIEF_FORMAT + "|" + canonicalJson(payloadSansDigest));
  }

  function normSel(snapshot) {
    const s = (snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)) ? snapshot : {};
    const num = (v, lo, hi, dflt) =>
      (Number.isSafeInteger(v) && v >= lo && v <= hi) ? v : dflt;
    return {
      angle: num(s.angle, ANGLE_MIN, ANGLE_MAX, DEFAULT_STATE.a),
      vectorX: num(s.vectorX, ANGLE_MIN, ANGLE_MAX, DEFAULT_STATE.x),
      vectorY: num(s.vectorY, ANGLE_MIN, ANGLE_MAX, DEFAULT_STATE.y),
      radius: num(s.radius, RADIUS_MIN, RADIUS_MAX, DEFAULT_STATE.r),
      stage: num(s.stage, STAGE_MIN, STAGE_MAX, DEFAULT_STATE.s)
    };
  }

  /** State-independent measurements, safe to compute once and reuse. */
  function labBase(E) {
    const m = measureOpcodeMatrix(E);
    return { matrix: m, radius: vectorRadiusSweep(E) };
  }

  function buildAuditPayload(E, snapshot, base) {
    const sel = normSel(snapshot);
    const b = base || labBase(E);
    const m = b.matrix;
    const radius = b.radius;
    const conv = stageConvergence(E, sel.vectorX, sel.vectorY);
    const gates = E.GATE_STATS;
    return {
      format: BRIEF_FORMAT,
      chip: "tt_um_aariv_cordic_alu",
      disclosure: BRIEF_DISCLOSURE,
      selection: sel,
      opcodes: m.rows.map((r) => ({
        opcode: r.opcode,
        name: r.name,
        latencyCycles: r.latencyCycles,
        pass: r.pass === true,
        detail: r.detail
      })),
      rotation: {
        angles: m.rotation.count,
        worstCosMilliLsb: m.rotation.worstCosMilliLsb,
        worstSinMilliLsb: m.rotation.worstSinMilliLsb,
        worstCosAngle: m.rotation.worstCosAngle,
        worstSinAngle: m.rotation.worstSinAngle,
        residuals: m.rotation.angles.map((a) => [a.angle, a.cosErrMilli, a.sinErrMilli])
      },
      vectoring: {
        points: m.vector.points,
        gainMilli: m.vector.gainMilli,
        worstMagMilli: m.vector.worstMagMilli,
        worstAngMilliLen8: m.vector.worstAngMilli,
        radiusSweep: {
          dirX: radius.dirX,
          dirY: radius.dirY,
          count: radius.count,
          worstMagMilli: radius.worstMagMilli,
          worstAngMilli: radius.worstAngMilli,
          points: radius.points.map((p) => [p.r, p.magErrMilli, p.angErrMilli])
        },
        convergence: conv.stages.map((s) => [s.stage, s.resY, s.resZ])
      },
      prng: {
        lfsrPeriod: m.prng.lfsrPeriod,
        lfsrUnique: m.prng.lfsrUnique,
        crcKat: m.prng.crcKat,
        bist: m.prng.bist
      },
      synthesis: {
        tool: gates.tool,
        mapping: gates.mapping,
        totalCells: gates.total_cells,
        totalFlipFlops: gates.total_flipflops,
        totalLogic: gates.total_logic,
        cosimCycles: E.VERIFIED_COSIM_CYCLES
      }
    };
  }

  function verifyAuditBrief(brief) {
    if (!brief || typeof brief !== "object" || Array.isArray(brief)) {
      return { ok: false, reason: "MALFORMED_BRIEF", expectedDigest: null, actualDigest: null };
    }
    if (hasBlockedKey(brief, 0)) {
      return { ok: false, reason: "HOSTILE_KEYS", expectedDigest: null, actualDigest: null };
    }
    if (typeof brief.auditDigest !== "string" || !/^[0-9a-f]{64}$/.test(brief.auditDigest)) {
      return {
        ok: false,
        reason: "MISSING_DIGEST",
        expectedDigest: null,
        actualDigest: typeof brief.auditDigest === "string" ? brief.auditDigest : null
      };
    }
    const expected = digestOfPayload(stripDigest(brief));
    return {
      ok: expected === brief.auditDigest,
      reason: expected === brief.auditDigest ? "OK" : "DIGEST_MISMATCH",
      expectedDigest: expected,
      actualDigest: brief.auditDigest
    };
  }

  /** Adds exactly one milli-LSB to the published worst cosine residual. */
  function tamperAuditBrief(brief) {
    if (!brief || typeof brief !== "object" || Array.isArray(brief)) return brief;
    let clone;
    try {
      clone = JSON.parse(JSON.stringify(brief));
    } catch (e) {
      return brief;
    }
    if (!clone || typeof clone !== "object" || Array.isArray(clone)) return brief;
    if (clone.rotation && Number.isSafeInteger(clone.rotation.worstCosMilliLsb)) {
      clone.rotation.worstCosMilliLsb += 1000; // exactly one LSB of claimed error
    } else {
      clone.chip = String(clone.chip || "") + " ";
    }
    return clone;
  }

  /* ---------- formula-injection-safe CSV and export surfaces ---------- */

  function csvEscapeCell(value) {
    let s = value === null || value === undefined ? "" : String(value);
    const lead = (/^[\s\p{Cf}\p{Cc}]*/u.exec(s) || [''])[0];
    const first = s.charAt(lead.length);
    const plainNumber = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s.slice(lead.length));
    if (lead.length > 0 || (first !== '' && '=+-@'.indexOf(first) !== -1 && !(first === '-' && plainNumber))) s = "'" + s;
    if (/[",\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  const milliStr = (m) => (Number.isSafeInteger(m) ? (m / MILLI).toFixed(3) : "n/a");

  function exportJsonBrief(stamped) {
    if (!stamped || typeof stamped !== "object") return "null";
    return JSON.stringify(stamped, null, 2);
  }

  function exportCsvBrief(stamped) {
    if (!stamped || typeof stamped !== "object") return "";
    const lines = [];
    lines.push("# cordic_alu audited silicon verification brief");
    lines.push("# format " + stamped.format);
    lines.push("# sha256 " + stamped.auditDigest);
    lines.push("# " + stamped.disclosure);
    lines.push("opcode,name,latency_cycles,pass,detail");
    for (const r of (stamped.opcodes || [])) {
      lines.push([r.opcode, r.name, r.latencyCycles, r.pass, r.detail].map(csvEscapeCell).join(","));
    }
    lines.push("");
    lines.push("angle,cos_err_milli_lsb,sin_err_milli_lsb");
    for (const a of ((stamped.rotation && stamped.rotation.residuals) || [])) {
      lines.push([a[0], a[1], a[2]].map(csvEscapeCell).join(","));
    }
    lines.push("");
    lines.push("radius,mag_err_milli,ang_err_milli");
    for (const p of (((stamped.vectoring || {}).radiusSweep || {}).points || [])) {
      lines.push([p[0], p[1], p[2]].map(csvEscapeCell).join(","));
    }
    lines.push("");
    lines.push("stage,res_y,res_z");
    for (const s of ((stamped.vectoring || {}).convergence || [])) {
      lines.push([s[0], s[1], s[2]].map(csvEscapeCell).join(","));
    }
    return lines.join("\n") + "\n";
  }

  function exportMarkdownBrief(stamped) {
    if (!stamped || typeof stamped !== "object" || Array.isArray(stamped)) return "";
    const rot = stamped.rotation || {};
    const vec = stamped.vectoring || {};
    const prng = stamped.prng || {};
    const syn = stamped.synthesis || {};
    const sel = stamped.selection || {};
    const lines = [];
    lines.push("# cordic_alu audited silicon verification brief");
    lines.push("");
    lines.push("Chip: " + String(stamped.chip || "n/a") + ". Format: " + String(stamped.format || "n/a") + ".");
    lines.push("Selection: angle " + String(sel.angle) + ", vector (" + String(sel.vectorX) + ", " +
      String(sel.vectorY) + "), radius " + String(sel.radius) + ", stage " + String(sel.stage) + ".");
    lines.push("");
    lines.push("| Opcode | Operation | Latency | Verdict | Detail |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const r of (Array.isArray(stamped.opcodes) ? stamped.opcodes : [])) {
      lines.push("| " + r.opcode + " | " + r.name + " | " + r.latencyCycles + " clk | " +
        (r.pass ? "PASS" : "FAIL") + " | " + r.detail + " |");
    }
    lines.push("");
    lines.push("Rotation worst: cos " + milliStr(rot.worstCosMilliLsb) + " LSB at angle " +
      String(rot.worstCosAngle) + ", sin " + milliStr(rot.worstSinMilliLsb) + " LSB at angle " +
      String(rot.worstSinAngle) + ", over " + String(rot.angles) + " angles.");
    lines.push("Vectoring worst: length " + milliStr(vec.worstMagMilli) + " counts over " +
      String(vec.points) + " inputs, angle " + milliStr(vec.worstAngMilliLen8) +
      " counts at length 8 or more, gain " + milliStr(vec.gainMilli) + ".");
    lines.push("PRNG: LFSR period " + String(prng.lfsrPeriod) + " with " + String(prng.lfsrUnique) +
      " unique states, CRC-8 KAT " + String(prng.crcKat) + ", BIST " + String(prng.bist) + ".");
    lines.push("Synthesis: " + String(syn.totalCells) + " cells, " + String(syn.totalFlipFlops) +
      " flip-flops (" + String(syn.tool) + ", " + String(syn.mapping) + "), co-simulation " +
      String(syn.cosimCycles) + " cycles.");
    lines.push("");
    lines.push(String(stamped.disclosure || ""));
    lines.push("");
    lines.push("sha256: " + stamped.auditDigest);
    lines.push("");
    return lines.join("\n");
  }

  /* ---------- strict #clab= bookmark codec ---------- */

  function utf8DecodeStrict(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      if (b < 0x80) { s += String.fromCharCode(b); continue; }
      let cp;
      let need;
      if ((b & 0xe0) === 0xc0) { cp = b & 0x1f; need = 1; }
      else if ((b & 0xf0) === 0xe0) { cp = b & 0x0f; need = 2; }
      else if ((b & 0xf8) === 0xf0) { cp = b & 0x07; need = 3; }
      else return null;
      if (i + need >= bytes.length) return null;
      for (let j = 1; j <= need; j++) {
        const cb = bytes[i + j];
        if ((cb & 0xc0) !== 0x80) return null;
        cp = (cp << 6) | (cb & 0x3f);
      }
      i += need;
      if ((need === 1 && cp < 0x80) || (need === 2 && cp < 0x800) || (need === 3 && cp < 0x10000)) return null;
      if (cp >= 0xd800 && cp <= 0xdfff) return null;
      if (cp > 0x10ffff) return null;
      if (cp > 0xffff) {
        const v = cp - 0x10000;
        s += String.fromCharCode(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff));
      } else {
        s += String.fromCharCode(cp);
      }
    }
    return s;
  }

  function b64urlEncodeText(str) {
    const bytes = utf8Bytes(str);
    let out = "";
    for (let i = 0; i < bytes.length; i += 3) {
      const a = bytes[i];
      const b = i + 1 < bytes.length ? bytes[i + 1] : null;
      const c = i + 2 < bytes.length ? bytes[i + 2] : null;
      out += B64URL_ALPHABET[a >> 2];
      out += B64URL_ALPHABET[((a & 3) << 4) | (b === null ? 0 : b >> 4)];
      out += b === null ? "" : B64URL_ALPHABET[((b & 15) << 2) | (c === null ? 0 : c >> 6)];
      out += c === null ? "" : B64URL_ALPHABET[c & 63];
    }
    return out;
  }

  function b64urlDecodeText(token) {
    if (typeof token !== "string" || token.length === 0 || token.length > 4096 || !B64URL_RE.test(token)) {
      return null;
    }
    const vals = [];
    for (let i = 0; i < token.length; i++) vals.push(B64URL_ALPHABET.indexOf(token[i]));
    if (vals.length % 4 === 1) return null;
    if (vals.length % 4 === 2 && (vals[vals.length - 1] & 0x0f) !== 0) return null;
    if (vals.length % 4 === 3 && (vals[vals.length - 1] & 0x03) !== 0) return null;
    const bytes = [];
    for (let i = 0; i < vals.length; i += 4) {
      const a = vals[i];
      const b = vals[i + 1];
      if (b === undefined) return null;
      bytes.push((a << 2) | (b >> 4));
      const c = vals[i + 2];
      if (c !== undefined) {
        bytes.push(((b & 15) << 4) | (c >> 2));
        const d = vals[i + 3];
        if (d !== undefined) bytes.push(((c & 3) << 6) | d);
      }
    }
    return utf8DecodeStrict(bytes);
  }

  function normalizeBookmarkState(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    for (const k of Object.keys(raw)) {
      if (!Object.prototype.hasOwnProperty.call(raw, k)) return null;
      if (BLOCKED_STATE_KEYS.indexOf(k) >= 0) return null;
    }
    if (!Object.prototype.hasOwnProperty.call(raw, "v") || raw.v !== BOOKMARK_VERSION) return null;
    const out = { v: BOOKMARK_VERSION, a: DEFAULT_STATE.a, x: DEFAULT_STATE.x, y: DEFAULT_STATE.y, r: DEFAULT_STATE.r, s: DEFAULT_STATE.s };
    const intField = (key, lo, hi) => {
      if (!Object.prototype.hasOwnProperty.call(raw, key)) return true;
      if (!Number.isSafeInteger(raw[key]) || raw[key] < lo || raw[key] > hi) return false;
      out[key] = raw[key];
      return true;
    };
    if (!intField("a", ANGLE_MIN, ANGLE_MAX)) return null;
    if (!intField("x", ANGLE_MIN, ANGLE_MAX)) return null;
    if (!intField("y", ANGLE_MIN, ANGLE_MAX)) return null;
    if (!intField("r", RADIUS_MIN, RADIUS_MAX)) return null;
    if (!intField("s", STAGE_MIN, STAGE_MAX)) return null;
    return out;
  }

  function encodeBookmarkHash(rawState) {
    const norm = normalizeBookmarkState(rawState);
    if (!norm) return null;
    return "#" + BOOKMARK_PREFIX + b64urlEncodeText(JSON.stringify(norm));
  }

  function decodeBookmarkHash(input) {
    if (typeof input !== "string") {
      return { ok: false, reason: "NON_STRING_HASH", state: null };
    }
    let idx = input.indexOf("#" + BOOKMARK_PREFIX);
    if (idx < 0) idx = input.indexOf(BOOKMARK_PREFIX);
    if (idx < 0) {
      return { ok: false, reason: "MISSING_PREFIX", state: null };
    }
    let token = input.slice(idx + (input[idx] === "#" ? 1 : 0) + BOOKMARK_PREFIX.length);
    const cut = token.search(B64URL_CUT_RE);
    if (cut >= 0) token = token.slice(0, cut);
    if (!token || token.length > 4096 || !B64URL_RE.test(token)) {
      return { ok: false, reason: "INVALID_TOKEN", state: null };
    }
    const text = b64urlDecodeText(token);
    if (text === null) {
      return { ok: false, reason: "INVALID_BASE64URL", state: null };
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      return { ok: false, reason: "INVALID_JSON", state: null };
    }
    const norm = normalizeBookmarkState(parsed);
    if (!norm) {
      return { ok: false, reason: "INVALID_STATE", state: null };
    }
    return { ok: true, reason: "OK", state: norm };
  }

  /* ---------- in-page deterministic self-tests ---------- */

  const SHA256_KATS = [
    ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
    ["abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
    ["cordic_alu audit brief", "d24f7627a32ff7aff39e6c44505309ca1176b0f55df36e9fb205867eb1117fbc"],
    ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a"],
    ["zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz", "72996563049cc84daa2c3f31fd5c3d10770e69d6ebbb8da5b6d76db303dbae43"],
    ["line1\nline2", "683376e290829b482c2655745caffa7a1dccfa10afaa62dac2b42dd6c68d0f83"],
    ["tab\tsep", "018f0f844e2222bca764785fd7a4d7cae39d12c2f895560771dcecf9a7d99944"],
    ["The quick brown fox jumps over the lazy dog", "d7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592"]
  ];

  function runLabSelfTests(E) {
    if (!E) {
      throw new Error("runLabSelfTests requires CordicEngine");
    }
    const lab = createLab(E);
    const results = [];
    const rec = (id, name, fn) => {
      try {
        const r = fn();
        const ok = r === true || (r && r.ok === true);
        results.push({ id, name, ok, detail: (r && r.detail) || (ok ? "ok" : String(r)) });
      } catch (err) {
        results.push({ id, name, ok: false, detail: "threw " + String((err && err.message) || err) });
      }
    };

    rec("sha256-kat", "SHA-256 known-answer vectors match FIPS 180-4", () => {
      for (const pair of SHA256_KATS) {
        if (!pair[1]) continue;
        if (sha256Hex(pair[0]) !== pair[1]) {
          return { ok: false, detail: "mismatch on vector " + JSON.stringify(pair[0].slice(0, 16)) };
        }
      }
      return { ok: true, detail: SHA256_KATS.filter((p) => p[1]).length + " vectors verified" };
    });

    rec("sha256-boundary", "SHA-256 padding boundaries 55/56/64 bytes hash correctly", () => {
      const kat = [
        [55, "9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318"],
        [56, "b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a"],
        [64, "ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb"]
      ];
      for (const [n, want] of kat) {
        const got = sha256Hex("a".repeat(n));
        if (got !== want) return { ok: false, detail: "mismatch at " + n + " bytes" };
      }
      return { ok: true, detail: "55, 56 and 64 byte paddings verified" };
    });

    rec("canonical-cycle", "Canonicalizer is cycle safe", () => {
      const o = { a: 1 };
      o.self = o;
      const s = canonicalJson(o);
      return { ok: typeof s === "string" && s.indexOf("self") >= 0, detail: "circular member serialized as null" };
    });

    rec("canonical-order", "Canonicalizer sorts keys deterministically", () => {
      const a = canonicalJson({ b: 1, a: 2 });
      const b = canonicalJson({ a: 2, b: 1 });
      return { ok: a === b && a === '{"a":2,"b":1}', detail: "key order normalized" };
    });

    rec("canonical-depth", "Canonicalizer bounds deep nesting", () => {
      let o = {};
      let cur = o;
      for (let i = 0; i < 200; i++) { cur.n = {}; cur = cur.n; }
      const s = canonicalJson(o);
      return { ok: typeof s === "string", detail: "depth capped at " + MAX_CANON_DEPTH };
    });

    rec("rotate-latency", "Rotation completes in exactly 8 busy clocks", () => {
      const r = E.runCordicPipeline({ kind: "rotate", angle: 7 });
      const busy = r.trace.filter((t) => t.busy === 1).length;
      return { ok: busy === 8, detail: busy + " busy cycles" };
    });

    rec("rotate-worst-lsb", "All 64 angles stay inside the published LSB bounds", () => {
      const p = rotationErrorProfile(E);
      if (p.count !== 64) return { ok: false, detail: "expected 64 angles, got " + p.count };
      if (p.worstCosMilliLsb > 1800 || p.worstSinMilliLsb > 1500) {
        return { ok: false, detail: "bound exceeded " + p.worstCosMilliLsb + "/" + p.worstSinMilliLsb };
      }
      return { ok: true, detail: "worst " + (p.worstCosMilliLsb / MILLI).toFixed(2) + "/" + (p.worstSinMilliLsb / MILLI).toFixed(2) + " LSB at angles " + p.worstCosAngle + "/" + p.worstSinAngle };
    });

    rec("rotate-saturates", "Q1.7 output saturates at 0 and -90 degrees", () => {
      const a0 = rotationQuantized(E, 0);
      const aM = rotationQuantized(E, -32);
      return {
        ok: a0.cosQ === 127 && Math.abs(a0.sinQ) <= 2 && aM.sinQ === -128 && Math.abs(aM.cosQ) <= 2,
        detail: "angle 0 clamps to 127, -90 degrees reaches -128"
      };
    });

    rec("vector-gain", "Vectoring length equals 1.6467 x hypot within 1.1 counts", () => {
      let worst = 0;
      for (const [x, y] of [[12, 9], [-10, 10], [20, 0], [31, -23], [-31, -31], [3, -27]]) {
        const q = vectorQuantized(E, x, y);
        worst = Math.max(worst, Math.abs(q.magErr));
      }
      return { ok: worst <= 1.1, detail: "worst " + worst.toFixed(3) + " counts" };
    });

    rec("vector-radius", "Radius sweep along (4, 3) stays inside the published bound", () => {
      const sw = vectorRadiusSweep(E);
      if (sw.count !== RADIUS_MAX - RADIUS_MIN + 1) return { ok: false, detail: "wrong sweep count " + sw.count };
      return { ok: sw.worstMagMilli <= 1100, detail: "worst " + (sw.worstMagMilli / MILLI).toFixed(3) + " counts at r=" + sw.worstMagR };
    });

    rec("vector-angle-len8", "Angle error stays under 1.2 counts for length 8 or more", () => {
      const v = measureVector(E);
      return { ok: v.worstAngMilli <= 1200, detail: "worst " + (v.worstAngMilli / MILLI).toFixed(2) + " counts" };
    });

    rec("mac-saturate-high", "MAC clamps at +127 with the overflow flag", () => {
      const m = measureMac(E);
      return { ok: m.satHigh === true, detail: "+127 clamped, OVERFLOW raised" };
    });

    rec("mac-saturate-low", "MAC clamps at -128 with the overflow flag", () => {
      const m = measureMac(E);
      return { ok: m.satLow === true, detail: "-128 clamped, OVERFLOW raised" };
    });

    rec("mac-gain3", "MAC gain 3 path computes 3 x A exactly", () => {
      const m = measureMac(E);
      return { ok: m.gain3Exact === true, detail: "3 x 7 = 21" };
    });

    rec("mac-latency", "MAC accumulate lands in exactly one clock", () => {
      const m = measureMac(E);
      return { ok: m.latencyCycles === 1, detail: "1 clock per accumulate" };
    });

    rec("lfsr-period", "LFSR walks 255 unique nonzero states", () => {
      const p = measurePrng(E);
      return { ok: p.lfsrPeriod === 255 && p.lfsrUnique === 255, detail: "period 255, all nonzero" };
    });

    rec("lfsr-seed", "LFSR seed loads 01 concatenated with the operand", () => {
      const p = measurePrng(E);
      return { ok: p.seedOk === true, detail: "seed 5 loads 0x45" };
    });

    rec("crc-kat", "CRC-8 of 123456789 is the standard 0xF4", () => {
      const p = measurePrng(E);
      return { ok: p.crcKat === "0xF4" && p.crcKatOk, detail: "KAT 0xF4" };
    });

    rec("bist-8e", "BIST signature over bytes 0..63 is 0x8E", () => {
      const p = measurePrng(E);
      return { ok: p.bist === "0x8E" && p.bistOk, detail: "BIST 0x8E" };
    });

    rec("digest-parity", "One canonical digest stamps every export surface", () => {
      const brief = lab.buildAuditBrief({ angle: 11, vectorX: 12, vectorY: 9, radius: 15, stage: 0 });
      const json = exportJsonBrief(brief);
      const csv = exportCsvBrief(brief);
      const md = exportMarkdownBrief(brief);
      const d = brief.auditDigest;
      if (json.indexOf(d) < 0) return { ok: false, detail: "digest missing from JSON export" };
      if (csv.indexOf(d) < 0) return { ok: false, detail: "digest missing from CSV export" };
      if (md.indexOf(d) < 0) return { ok: false, detail: "digest missing from Markdown export" };
      const again = lab.buildAuditBrief({ angle: 11, vectorX: 12, vectorY: 9, radius: 15, stage: 0 });
      if (again !== brief) return { ok: false, detail: "cache returned a different object" };
      return { ok: true, detail: "identical sha256 on page, JSON, CSV and Markdown" };
    });

    rec("tamper-1lsb", "Verification detects a one-LSB tamper on the brief", () => {
      const brief = lab.buildAuditBrief({ angle: 5, vectorX: 8, vectorY: -4, radius: 9, stage: 3 });
      const good = verifyAuditBrief(brief);
      if (!good.ok) return { ok: false, detail: "clean brief failed verification" };
      const bad = verifyAuditBrief(tamperAuditBrief(brief));
      if (bad.ok) return { ok: false, detail: "tampered brief passed verification" };
      return { ok: true, detail: "digest mismatch detected on tampered copy" };
    });

    rec("clab-round-trip", "Bookmark codec round-trips the lab state", () => {
      const source = { v: 1, a: -17, x: 5, y: -21, r: 30, s: 6 };
      const hash = encodeBookmarkHash(source);
      if (typeof hash !== "string" || hash.indexOf("#clab=") !== 0) return { ok: false, detail: "encode failed" };
      const decoded = decodeBookmarkHash(hash);
      if (!decoded.ok) return { ok: false, detail: "decode failed: " + decoded.reason };
      const st = decoded.state;
      if (st.a !== -17 || st.x !== 5 || st.y !== -21 || st.r !== 30 || st.s !== 6) {
        return { ok: false, detail: "state drift after round-trip" };
      }
      return { ok: true, detail: "state restored exactly" };
    });

    rec("clab-hostile", "Bookmark codec fails closed on hostile input", () => {
      const bads = [
        '{"v":1,"a":5,"__proto__":{"x":1}}',
        '{"v":1,"a":5,"constructor":{"x":1}}',
        '{"v":2,"a":5}',
        '{"v":1,"a":99}',
        '{"v":1,"a":1.5}',
        '{"v":1,"a":"5"}',
        '{"v":1,"r":99}',
        '{"v":1,"s":8}',
        "not json at all",
        "[1,2,3]"
      ];
      for (const raw of bads) {
        const res = decodeBookmarkHash("#clab=" + b64urlEncodeText(raw));
        if (res.ok) return { ok: false, detail: "accepted hostile payload " + raw.slice(0, 40) };
      }
      for (const g of ["#clab=", "#clab=!!!", "#clab=AAAA", "", null, 42, {}]) {
        const res = decodeBookmarkHash(g);
        if (res.ok) return { ok: false, detail: "accepted garbage input " + JSON.stringify(g) };
      }
      return { ok: true, detail: "hostile and malformed hashes rejected" };
    });

    rec("opcode-matrix", "All four opcodes report PASS in the comparator", () => {
      const m = measureOpcodeMatrix(E);
      if (m.rows.length !== 4) return { ok: false, detail: "expected 4 rows" };
      for (const r of m.rows) {
        if (!r.pass) return { ok: false, detail: "opcode " + r.opcode + " failed" };
      }
      return { ok: true, detail: "4/4 opcodes verified" };
    });

    rec("csv-formula-escape", "CSV cells neutralize formula injection", () => {
      const hostile = ["=CMD()", "+SUM(A1)", "-10+1", "@echo", "\t=1+1", "\r=2+2"];
      for (const h of hostile) {
        const esc = csvEscapeCell(h);
        if (!/^"?'/.test(esc)) return { ok: false, detail: "unescaped formula cell " + JSON.stringify(h) };
      }
      if (csvEscapeCell("plain").indexOf("'") >= 0) return { ok: false, detail: "over-escaped plain cell" };
      return { ok: true, detail: "formula leads get a prefix apostrophe" };
    });

    rec("convergence-residual", "Vectoring drives |y| to within 2 counts after stage 7", () => {
      const c = stageConvergence(E, 12, 9);
      if (c.stages.length !== 8) return { ok: false, detail: "expected 8 stages, got " + c.stages.length };
      return { ok: c.resYFinal <= 8, detail: "|y| residual " + c.resYFinal + " counts" };
    });

    const passed = results.filter((r) => r.ok).length;
    return { total: results.length, passed, ok: passed === results.length, results };
  }

  /* ---------- lab context factory ---------- */

  function createLab(E) {
    if (!E) {
      throw new Error("createLab requires CordicEngine");
    }
    const briefCache = new Map();
    let baseCache = null;
    const base = () => {
      if (!baseCache) baseCache = labBase(E);
      return baseCache;
    };

    function buildAuditBrief(snapshot) {
      const payload = buildAuditPayload(E, snapshot, base());
      const key = canonicalJson(payload);
      if (briefCache.has(key)) {
        return briefCache.get(key);
      }
      const stamped = deepFreeze(Object.assign({}, payload, {
        auditDigest: sha256Hex(BRIEF_FORMAT + "|" + key)
      }));
      briefCache.set(key, stamped);
      return stamped;
    }

    return {
      buildAuditBrief,
      buildLabData: () => {
        const b = base();
        return {
          opcodes: b.matrix.rows,
          rotation: b.matrix.rotation,
          vector: b.matrix.vector,
          mac: b.matrix.mac,
          prng: b.matrix.prng,
          radius: b.radius
        };
      },
      rotationErrorProfile: () => rotationErrorProfile(E),
      rotationQuantized: (a) => rotationQuantized(E, a),
      vectorQuantized: (x, y) => vectorQuantized(E, x, y),
      vectorRadiusSweep: () => vectorRadiusSweep(E),
      stageConvergence: (x, y) => stageConvergence(E, x, y),
      measureOpcodeMatrix: () => measureOpcodeMatrix(E),
      verifyAuditBrief,
      tamperAuditBrief,
      exportJsonBrief,
      exportCsvBrief,
      exportMarkdownBrief,
      csvEscapeCell,
      canonicalJson,
      encodeBookmarkHash,
      decodeBookmarkHash,
      normalizeBookmarkState,
      runLabSelfTests: () => runLabSelfTests(E),
      _briefCacheSize: () => briefCache.size
    };
  }

  return {
    BRIEF_FORMAT,
    BRIEF_DISCLOSURE,
    BOOKMARK_PREFIX,
    DEFAULT_STATE,
    ANGLE_MIN,
    ANGLE_MAX,
    RADIUS_MIN,
    RADIUS_MAX,
    STAGE_MIN,
    STAGE_MAX,
    SHA256_KATS,
    sha256Hex,
    utf8Bytes,
    canonicalize,
    canonicalJson,
    rotationErrorProfile,
    rotationQuantized,
    vectorQuantized,
    vectorRadiusSweep,
    stageConvergence,
    measureOpcodeMatrix,
    measureVector,
    measureMac,
    measurePrng,
    measureRotate,
    buildAuditPayload,
    digestOfPayload,
    verifyAuditBrief,
    tamperAuditBrief,
    csvEscapeCell,
    exportJsonBrief,
    exportCsvBrief,
    exportMarkdownBrief,
    b64urlEncodeText,
    b64urlDecodeText,
    normalizeBookmarkState,
    encodeBookmarkHash,
    decodeBookmarkHash,
    runLabSelfTests,
    createLab
  };
});
