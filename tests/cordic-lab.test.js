"use strict";
// Lab tests. cordic-lab.js is a pure deterministic module: every measurement runs the
// real engine.js cycle twin, so these checks exercise the same numbers the workbench
// shows. The DOM wiring checks reuse a stub document parsed from index.html.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const E = require("../engine.js");
const L = require("../cordic-lab.js");
const App = require("../app.js");

const root = path.resolve(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const html = read("index.html");
const labSrc = read("cordic-lab.js");

const lab = L.createLab(E);
let _data = null;
const data = () => { if (!_data) _data = lab.buildLabData(); return _data; };
let _sweep = null;
const sweep = () => { if (!_sweep) _sweep = lab.vectorRadiusSweep(); return _sweep; };
const briefOf = (sel) => lab.buildAuditBrief(sel || { angle: 11, vectorX: 12, vectorY: 9, radius: 15, stage: 0 });
const enc = (s) => "#clab=" + L.b64urlEncodeText(s);

// ---------- SHA-256 known-answer tests ----------
for (const [msg, want] of L.SHA256_KATS) {
  test(`sha256 KAT ${JSON.stringify(msg.slice(0, 24))}`, () => {
    assert.equal(L.sha256Hex(msg), want);
  });
}

// ---------- SHA-256 0..160 byte boundary sweep versus Node crypto ----------
for (let n = 0; n <= 160; n++) {
  const bytes = Array.from({ length: n }, (_, i) => (i * 37 + n * 11) & 0xff);
  test(`sha256 byte-array input of length ${n} matches node:crypto`, () => {
    const want = crypto.createHash("sha256").update(Buffer.from(bytes)).digest("hex");
    assert.equal(L.sha256Hex(bytes), want);
  });
}

test("sha256 accepts a string of more than 64 bytes (two blocks)", () => {
  const s = "cordic-alu".repeat(9);
  assert.equal(L.sha256Hex(s), crypto.createHash("sha256").update(s, "utf8").digest("hex"));
});

test("utf8Bytes encodes multibyte code points the way crypto expects", () => {
  const s = "angle π, µm²";
  assert.equal(L.sha256Hex(s), crypto.createHash("sha256").update(s, "utf8").digest("hex"));
});

// ---------- canonical JSON ----------
test("canonicalJson sorts keys at every depth", () => {
  assert.equal(L.canonicalJson({ b: 1, a: { d: 4, c: 3 } }), '{"a":{"c":3,"d":4},"b":1}');
});

test("canonicalJson output does not depend on insertion order", () => {
  const a = { x: 1, y: [3, { q: 2, p: 1 }], z: "s" };
  const b = { z: "s", y: [3, { p: 1, q: 2 }], x: 1 };
  assert.equal(L.canonicalJson(a), L.canonicalJson(b));
});

test("canonicalJson replaces a direct cycle with null instead of throwing", () => {
  const o = { a: 1 };
  o.self = o;
  assert.equal(L.canonicalJson(o), '{"a":1,"self":null}');
});

test("canonicalJson replaces a nested array cycle with null", () => {
  const o = { list: [1, 2] };
  o.list.push(o);
  assert.equal(L.canonicalJson(o), '{"list":[1,2,null]}');
});

test("canonicalJson serialises a shared (non cyclic) reference twice", () => {
  const inner = { v: 7 };
  assert.equal(L.canonicalJson({ a: inner, b: inner }), '{"a":{"v":7},"b":{"v":7}}');
});

test("canonicalJson returns null past the depth bound of 64", () => {
  let deep = 1;
  for (let i = 0; i < 80; i++) deep = [deep];
  assert.ok(L.canonicalJson(deep).includes("null"));
  let within = 1;
  for (let i = 0; i < 60; i++) within = [within];
  assert.ok(!L.canonicalJson(within).includes("null"));
});

test("canonicalJson maps non finite numbers to null", () => {
  assert.equal(L.canonicalJson({ a: NaN, b: Infinity, c: -Infinity, d: 1.5 }),
    '{"a":null,"b":null,"c":null,"d":1.5}');
});

test("canonicalJson skips undefined, functions and symbols", () => {
  const o = { keep: 1, dropU: undefined, dropF: () => 1 };
  o.dropS = Symbol("s");
  assert.equal(L.canonicalJson(o), '{"keep":1}');
});

test("canonicalJson drops __proto__, prototype and constructor keys", () => {
  const o = JSON.parse('{"keep":1,"__proto__":{"evil":1},"prototype":2,"constructor":3}');
  assert.equal(L.canonicalJson(o), '{"keep":1}');
  assert.equal(({}).evil, undefined);
});

test("canonicalJson preserves array order and primitive types", () => {
  assert.equal(L.canonicalJson([3, "a", true, null, [2, 1]]), '[3,"a",true,null,[2,1]]');
});

test("canonicalJson is stable across repeated calls", () => {
  const o = { b: [2, { y: 1, x: 0 }], a: "s" };
  assert.equal(L.canonicalJson(o), L.canonicalJson(o));
});

test("canonicalJson handles negative zero and empty containers", () => {
  assert.equal(L.canonicalJson({ z: -0, e: {}, l: [] }), '{"e":{},"l":[],"z":0}');
});

// ---------- CORDIC rotation, all 64 angles ----------
const profile = data().rotation;
test("the rotation profile covers exactly 64 angles from -32 to 31", () => {
  assert.equal(profile.count, 64);
  assert.equal(profile.angles[0].angle, -32);
  assert.equal(profile.angles[63].angle, 31);
});

for (let a = -32; a <= 31; a++) {
  test(`rotation angle ${a} keeps both residuals within the 1.8 LSB bound`, () => {
    const q = lab.rotationQuantized(a);
    assert.ok(Math.abs(q.cosErr) <= 1.8, `cos err ${q.cosErr}`);
    assert.ok(Math.abs(q.sinErr) <= 1.8, `sin err ${q.sinErr}`);
    assert.ok(q.cosQ >= -128 && q.cosQ <= 127);
    assert.ok(q.sinQ >= -128 && q.sinQ <= 127);
    assert.equal(q.busyCycles, 8);
    assert.equal(q.frames.length, 9);
  });
}

test("rotation worst-case magnitudes match the published 1.73/1.45 LSB", () => {
  assert.equal((profile.worstCosMilliLsb / 1000).toFixed(2), "1.73");
  assert.equal((profile.worstSinMilliLsb / 1000).toFixed(2), "1.45");
  assert.equal(Math.abs(profile.angles.find((t) => t.angle === profile.worstCosAngle).cosErrMilli), profile.worstCosMilliLsb);
  assert.equal(Math.abs(profile.angles.find((t) => t.angle === profile.worstSinAngle).sinErrMilli), profile.worstSinMilliLsb);
});

test("rotation residuals are integers scaled by 1000", () => {
  for (const t of profile.angles) {
    assert.ok(Number.isSafeInteger(t.cosErrMilli) && Number.isSafeInteger(t.sinErrMilli));
  }
});

test("the measured rotation latency row reports 8 busy cycles and PASS", () => {
  const row = data().opcodes[0];
  assert.equal(row.opcode, "00");
  assert.equal(row.latencyCycles, 8);
  assert.equal(row.pass, true);
});

// ---------- vectoring radius sweep ----------
const sw = sweep();
test("the radius sweep spans radius 2 through 39 along the (4, 3) direction", () => {
  assert.equal(sw.rMin, 2);
  assert.equal(sw.rMax, 39);
  assert.equal(sw.count, 38);
  assert.equal(sw.points.length, 38);
});

for (const p of sw.points) {
  test(`radius sweep point r=${p.r} stays inside the measured error bounds`, () => {
    assert.ok(p.x >= -32 && p.x <= 31 && p.y >= -32 && p.y <= 31, `(${p.x}, ${p.y})`);
    assert.ok(Math.abs(p.magErrMilli) <= 1100, `magErr ${p.magErrMilli}`);
    const bound = p.actualRadius >= 8 ? 1200 : 1500;
    assert.ok(p.angErrMilli <= bound, `angErr ${p.angErrMilli}`);
    assert.ok(p.mag >= 0 && p.mag <= 255);
  });
}

test("radius sweep worst cases equal the maxima over its points", () => {
  assert.equal(sw.worstMagMilli, Math.max(...sw.points.map((p) => Math.abs(p.magErrMilli))));
  assert.equal(sw.worstAngMilli, Math.max(...sw.points.map((p) => p.angErrMilli)));
});

test("the vectoring row measures all 4095 nonzero input pairs", () => {
  const row = data().opcodes[1];
  assert.equal(row.opcode, "01");
  assert.equal(row.points, 4095);
  assert.equal(row.latencyCycles, 8);
  assert.equal(row.pass, true);
  assert.ok(row.worstMagMilli <= 1100);
  assert.ok(row.worstAngMilli <= 1200);
});

test("the vectoring gain constant is the published 1.6467", () => {
  assert.equal(data().opcodes[1].gainMilli, Math.round(E.CORDIC_GAIN * 1000));
  assert.equal(E.CORDIC_GAIN.toFixed(4), "1.6467");
});

test("vectorQuantized returns the reference length and angle within the published bounds", () => {
  const q = lab.vectorQuantized(12, 9);
  const ref = E.vectorReference(12, 9);
  assert.ok(Math.abs(q.mag - ref.mag) <= 1.1);
  assert.ok(Math.abs(q.ang - ref.angleBam) <= 1.2);
});

// ---------- stage convergence ----------
const conv = lab.stageConvergence(12, 9);
test("stage convergence reports one frame per micro-rotation", () => {
  assert.equal(conv.stages.length, 8);
  conv.stages.forEach((s, i) => assert.equal(s.stage, i));
});

for (const s of conv.stages) {
  test(`convergence stage ${s.stage} has a unit direction and bounded residual`, () => {
    assert.ok(s.d === 1 || s.d === -1);
    assert.ok(s.resY >= 0 && s.resY <= 512);
    assert.ok(s.resZ >= 0);
  });
}

test("the final stage drives the y residual under 2 counts and resZ to zero", () => {
  assert.ok(conv.resYFinal <= 2, `final residual ${conv.resYFinal}`);
  assert.equal(conv.stages[7].resZ, 0);
  assert.ok(conv.stages[7].resY <= conv.stages[0].resY);
});

test("stageConvergence tracks a different vector deterministically", () => {
  const c2 = lab.stageConvergence(-7, 24);
  assert.equal(c2.stages.length, 8);
  assert.deepEqual(lab.stageConvergence(-7, 24).stages, c2.stages);
});

// ---------- saturating MAC ----------
test("the MAC row reports 1 clock per accumulate and every check passes", () => {
  const row = data().opcodes[2];
  assert.equal(row.opcode, "10");
  assert.equal(row.latencyCycles, 1);
  assert.equal(row.pass, true);
  assert.ok(row.satHigh && row.satLow && row.gain3Exact && row.gain1Exact);
});

const macRun = (uiData, uio) => {
  const c = E.createChip();
  E.resetSequence(c, 2);
  const MAC = E.OP.MAC << 6;
  const pulse = (ui, u) => { E.stepClock(c, ui, u & ~1, 1); E.stepClock(c, ui, u | 1, 1); E.stepClock(c, ui, u & ~1, 1); };
  pulse(MAC, 2);
  for (const [d, g] of uiData) pulse(MAC | d, g ? 8 : 0);
  return c;
};

test("MAC gain 3 accumulate of 7 lands exactly on 21", () => {
  assert.equal(macRun([[7, true]]).acc, 21);
});

test("MAC gain 1 accumulate of 5 and -3 lands exactly on 2", () => {
  assert.equal(macRun([[5, false], [-3 & 0x3f, false]]).acc, 2);
});

for (const n of [4, 8, 12]) {
  test(`MAC saturates at +127 after ${n} gain-3 accumulates of 31`, () => {
    const c = macRun(Array.from({ length: n }, () => [31, true]));
    assert.equal(c.acc, 127);
    assert.equal(c.macSat, 1);
  });
}

for (const n of [4, 8]) {
  test(`MAC saturates at -128 after ${n} gain-3 accumulates of -32`, () => {
    const c = macRun(Array.from({ length: n }, () => [-32 & 0x3f, true]));
    assert.equal(c.acc, -128);
    assert.equal(c.macSat, 1);
  });
}

test("MAC accumulate applies on the single rising START edge", () => {
  const c = E.createChip();
  E.resetSequence(c, 2);
  const MAC = E.OP.MAC << 6;
  E.stepClock(c, MAC, 2, 1); E.stepClock(c, MAC, 3, 1); E.stepClock(c, MAC, 2, 1);
  E.stepClock(c, MAC | 9, 0, 1);
  const before = c.acc;
  E.stepClock(c, MAC | 9, 1, 1);
  assert.notEqual(c.acc, before);
  assert.equal(c.acc, 9);
});

// ---------- LFSR and CRC-8 ----------
test("the PRNG row reports period 255, CRC 0xF4 and BIST 0x8E", () => {
  const row = data().opcodes[3];
  assert.equal(row.opcode, "11");
  assert.equal(row.lfsrPeriod, 255);
  assert.equal(row.lfsrUnique, 255);
  assert.equal(row.crcKat, "0xF4");
  assert.equal(row.bist, "0x8E");
  assert.equal(row.pass, true);
});

for (const seed of [1, 2, 5, 0x23, 0x40, 0x7e, 0x7f]) {
  test(`LFSR period from seed ${seed} is exactly 255`, () => {
    let l = seed;
    let n = 0;
    const seen = new Set();
    do {
      assert.ok(l !== 0, "LFSR hit the stuck zero state");
      seen.add(l);
      l = E.lfsrNext(l);
      n++;
    } while (l !== seed && n < 300);
    assert.equal(n, 255);
    assert.equal(seen.size, 255);
  });
}

test("the LFSR zero state stays stuck (excluded from the cycle)", () => {
  assert.equal(E.lfsrNext(0), 0);
});

test("the seed input loads 0x40 | seed on the rising edge", () => {
  const c = E.createChip();
  E.resetSequence(c, 2);
  const PRN = E.OP.PRNG << 6;
  E.stepClock(c, PRN | 5, 0, 1);
  E.stepClock(c, PRN | 5, 1, 1);
  assert.equal(c.lfsr, 0x40 | 5);
});

const crcVectors = [
  [[], 0x00],
  [[0x01], 0x07],
  [[0x02], 0x0e],
  [[0x80], 0x89],
  [[0xff], 0xf3],
  [[...("123456789")].map((ch) => ch.charCodeAt(0)), 0xf4],
  [Array.from({ length: 64 }, (_, i) => i), 0x8e],
];
crcVectors.forEach(([bytes, want], i) => {
  test(`CRC-8 vector ${i} produces 0x${want.toString(16).toUpperCase().padStart(2, "0")}`, () => {
    let crc = 0;
    for (const b of bytes) crc = E.crc8Byte(crc, b);
    assert.equal(crc, want);
  });
});

// ---------- #clab= codec, valid round-trips ----------
const validStates = [
  { v: 1, a: -32, x: 31, y: -32, r: 2, s: 0 },
  { v: 1, a: 31, x: -32, y: 31, r: 39, s: 7 },
  { v: 1, a: 0, x: 0, y: 0, r: 15, s: 3 },
  { v: 1, a: 11, x: 12, y: 9, r: 15, s: 0 },
  { v: 1 },
  { v: 1, a: -32 },
  { v: 1, s: 7, r: 2 },
  { v: 1, a: -32, x: -32, y: -32, r: 39, s: 7 },
];
validStates.forEach((st, i) => {
  test(`codec round-trip ${i} restores a normalised state`, () => {
    const h = L.encodeBookmarkHash(st);
    assert.ok(h.startsWith("#clab="), h);
    const d = L.decodeBookmarkHash(h);
    assert.ok(d.ok, d.reason);
    const want = L.normalizeBookmarkState(st);
    assert.deepEqual(d.state, want);
  });
});

test("encodeBookmarkHash rejects a state that normalizeBookmarkState rejects", () => {
  assert.equal(L.encodeBookmarkHash({ v: 2 }), null);
  assert.equal(L.encodeBookmarkHash(null), null);
  assert.equal(L.encodeBookmarkHash({ v: 1, a: 99 }), null);
});

test("a hash embedded in a full URL decodes to the same state", () => {
  const h = "https://aariv.me/ttgf-cordic-alu/" + enc('{"v":1,"a":5,"r":20}');
  const d = L.decodeBookmarkHash(h);
  assert.ok(d.ok);
  assert.equal(d.state.a, 5);
  assert.equal(d.state.r, 20);
  assert.equal(d.state.x, 12);
});

test("a token followed by an ampersand fragment decodes the token part", () => {
  const d = L.decodeBookmarkHash(enc('{"v":1,"a":7}') + "&other=1");
  assert.ok(d.ok);
  assert.equal(d.state.a, 7);
});

// ---------- #clab= codec, hostile and malformed inputs ----------
const hostile = [
  ["a non string input", 42],
  ["a missing prefix", "#other=xyz"],
  ["an empty token", "#clab="],
  ["junk characters", "#clab=!!!"],
  ["an oversized token", "#clab=" + "A".repeat(5000)],
  ["invalid utf-8 bytes", "#clab=gA"],
  ["an overlong utf-8 sequence", "#clab=wIA"],
  ["a utf-16 surrogate", "#clab=7aCA"],
  ["non JSON payload", "#clab=" + L.b64urlEncodeText("not json")],
  ["an empty object", enc("{}")],
  ["a bare array", enc("[1,2,3]")],
  ["a null literal", enc("null")],
  ["a version mismatch", enc('{"v":2}')],
  ["a string version", enc('{"v":"1"}')],
  ["angle above range", enc('{"v":1,"a":32}')],
  ["angle below range", enc('{"v":1,"a":-33}')],
  ["a fractional angle", enc('{"v":1,"a":1.5}')],
  ["a string angle", enc('{"v":1,"a":"x"}')],
  ["a null angle", enc('{"v":1,"a":null}')],
  ["a boolean angle", enc('{"v":1,"a":true}')],
  ["an overflowing angle", enc('{"v":1,"a":2147483648}')],
  ["x above range", enc('{"v":1,"x":32}')],
  ["y below range", enc('{"v":1,"y":-33}')],
  ["radius below range", enc('{"v":1,"r":1}')],
  ["radius above range", enc('{"v":1,"r":40}')],
  ["a fractional radius", enc('{"v":1,"r":2.5}')],
  ["stage below range", enc('{"v":1,"s":-1}')],
  ["stage above range", enc('{"v":1,"s":8}')],
  ["a __proto__ key", enc('{"v":1,"__proto__":{"a":1}}')],
  ["a constructor key", enc('{"v":1,"constructor":{"x":1}}')],
  ["a prototype key", enc('{"v":1,"prototype":2}')],
  ["a truncated token", enc('{"v":1,"a":5}').slice(0, -1)],
];
for (const [name, h] of hostile) {
  test(`hostile hash rejected: ${name}`, () => {
    const d = L.decodeBookmarkHash(h);
    assert.equal(d.ok, false, JSON.stringify(d));
    assert.equal(d.state, null);
    assert.ok(typeof d.reason === "string" && d.reason.length > 0);
  });
}

test("rejected __proto__ payloads leave Object.prototype unpolluted", () => {
  L.decodeBookmarkHash(enc('{"v":1,"__proto__":{"polluted":1}}'));
  assert.equal(({}).polluted, undefined);
  L.decodeBookmarkHash(enc('{"v":1,"a":5,"__proto__":{"polluted":2}}'));
  assert.equal(({}).polluted, undefined);
});

// Deterministic fuzz: a seeded generator mixes base64url chars, junk and JSON fragments.
const lcg = (() => { let s = 0x2f6e2b1; return () => (s = (s * 1103515245 + 12345) >>> 0) / 0x100000000; })();
const fuzzPool = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_!@#%^&*(){}[]|~'\".,;=+ <>?";
for (let i = 0; i < 40; i++) {
  let tok = "";
  const len = 1 + Math.floor(lcg() * 60);
  for (let j = 0; j < len; j++) tok += fuzzPool[Math.floor(lcg() * fuzzPool.length)];
  if (i % 7 === 0) tok = L.b64urlEncodeText(tok); // some well-formed base64url blobs
  const h = "#clab=" + tok;
  test(`hostile fuzz hash ${i} is handled without throwing`, () => {
    const d = L.decodeBookmarkHash(h);
    assert.ok(typeof d.ok === "boolean");
    if (d.ok) {
      assert.ok(d.state && Number.isSafeInteger(d.state.a) && d.state.a >= -32 && d.state.a <= 31);
      assert.ok(d.state.r >= 2 && d.state.r <= 39 && d.state.s >= 0 && d.state.s <= 7);
    } else {
      assert.equal(d.state, null);
      assert.ok(d.reason.length > 0);
    }
  });
}

// ---------- CSV formula escaping ----------
const csvCases = [
  ["=2+2", "'=2+2"],
  ["+cmd", "'+cmd"],
  ["-1x", "'-1x"],
  ["@SUM(A1)", "'@SUM(A1)"],
  ["\t=1", "'\t=1"],
  ["\r=2+2", "\"'\r=2+2\""],
  ["plain", "plain"],
  ["a,b", '"a,b"'],
  ['say "hi"', '"say ""hi"""'],
  ["line\nbreak", '"line\nbreak"'],
  [42, "42"],
  [null, ""],
];
csvCases.forEach(([inp, want], i) => {
  test(`csvEscapeCell case ${i} (${JSON.stringify(String(inp)).slice(0, 20)})`, () => {
    assert.equal(L.csvEscapeCell(inp), want);
  });
});

test("a cell that is both a formula and contains a comma is escaped and quoted", () => {
  const out = L.csvEscapeCell("=2,2");
  assert.match(out, /^"?'/);
  assert.ok(out.includes("'="));
});

test("no line of the CSV export begins with a raw formula trigger", () => {
  const csv = lab.exportCsvBrief(briefOf());
  for (const line of csv.split("\n")) {
    const first = line.split(",")[0];
    const plainNegative = /^-(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(first);
    assert.ok(plainNegative || !/^[=+\-@\t\r]/.test(line), JSON.stringify(line.slice(0, 30)));
  }
});

test("the CSV export carries the same sha256 stamped on the brief", () => {
  const b = briefOf();
  const csv = lab.exportCsvBrief(b);
  assert.ok(csv.includes("# sha256 " + b.auditDigest));
  assert.ok(csv.split("\n").some((l) => l.startsWith("opcode,name,latency_cycles,pass,detail")));
});

// ---------- digest parity, verify and tamper ----------
test("buildAuditBrief returns the cached object for an identical selection", () => {
  assert.equal(briefOf(), briefOf());
});

test("different selections produce different digests", () => {
  assert.notEqual(briefOf().auditDigest, briefOf({ angle: 5, vectorX: 8, vectorY: -4, radius: 9, stage: 3 }).auditDigest);
});

test("the brief is frozen so callers cannot mutate the cached object", () => {
  const b = briefOf();
  assert.ok(Object.isFrozen(b));
  assert.ok(Object.isFrozen(b.rotation));
});

test("the stamped digest is 64 lowercase hex chars and verifies clean", () => {
  const b = briefOf();
  assert.match(b.auditDigest, /^[0-9a-f]{64}$/);
  const v = lab.verifyAuditBrief(b);
  assert.equal(v.ok, true);
  assert.equal(v.reason, "OK");
});

test("the JSON, CSV and Markdown exports stamp the identical digest", () => {
  const b = briefOf();
  assert.ok(lab.exportJsonBrief(b).includes(b.auditDigest));
  assert.ok(lab.exportCsvBrief(b).includes(b.auditDigest));
  assert.ok(lab.exportMarkdownBrief(b).includes(b.auditDigest));
});

test("a one-LSB mutation of the worst cosine figure is detected", () => {
  const b = briefOf();
  const bad = lab.verifyAuditBrief(lab.tamperAuditBrief(b));
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, "DIGEST_MISMATCH");
  assert.notEqual(bad.expectedDigest, bad.actualDigest);
});

test("a mutation on a brief without the rotation field is also detected", () => {
  const b = briefOf();
  const c = JSON.parse(lab.exportJsonBrief(b));
  delete c.rotation;
  const bad = lab.verifyAuditBrief(lab.tamperAuditBrief(c));
  assert.equal(bad.ok, false);
});

test("verifyAuditBrief rejects malformed inputs with distinct reasons", () => {
  assert.equal(lab.verifyAuditBrief(null).reason, "MALFORMED_BRIEF");
  assert.equal(lab.verifyAuditBrief([]).reason, "MALFORMED_BRIEF");
  assert.equal(lab.verifyAuditBrief({}).reason, "MISSING_DIGEST");
  assert.equal(lab.verifyAuditBrief({ auditDigest: "zz" }).reason, "MISSING_DIGEST");
});

test("a random 64-hex digest that does not match gives DIGEST_MISMATCH", () => {
  const v = lab.verifyAuditBrief({ auditDigest: "0".repeat(64) });
  assert.equal(v.ok, false);
  assert.equal(v.reason, "DIGEST_MISMATCH");
});

test("tamperAuditBrief passes malformed inputs through unchanged", () => {
  assert.equal(lab.tamperAuditBrief(null), null);
  const arr = [1, 2];
  assert.equal(lab.tamperAuditBrief(arr), arr);
});

// ---------- brief structure ----------
test("the brief carries the format tag, chip name and AI disclosure", () => {
  const b = briefOf();
  assert.equal(b.format, L.BRIEF_FORMAT);
  assert.equal(b.chip, "tt_um_aariv_cordic_alu");
  assert.match(b.disclosure, /AI assisted reference design/);
  assert.match(b.disclosure, /No tapeout/);
});

test("the brief echoes the normalised selection", () => {
  const b = briefOf({ angle: -5, vectorX: 3, vectorY: -7, radius: 20, stage: 2 });
  assert.deepEqual(b.selection, { angle: -5, vectorX: 3, vectorY: -7, radius: 20, stage: 2 });
});

test("an out of range selection is clamped to defaults in the brief", () => {
  const b = briefOf({ angle: 99, vectorX: "x", vectorY: null, radius: -1, stage: 42 });
  assert.deepEqual(b.selection, { angle: 11, vectorX: 12, vectorY: 9, radius: 15, stage: 0 });
});

test("the brief lists all four opcodes with measured latencies 8, 8, 1, 1", () => {
  const b = briefOf();
  assert.equal(b.opcodes.length, 4);
  assert.deepEqual(b.opcodes.map((r) => r.opcode), ["00", "01", "10", "11"]);
  assert.deepEqual(b.opcodes.map((r) => r.latencyCycles), [8, 8, 1, 1]);
  for (const r of b.opcodes) assert.equal(r.pass, true, r.opcode);
});

test("the brief embeds all 64 rotation residuals and the sweep count", () => {
  const b = briefOf();
  assert.equal(b.rotation.angles, 64);
  assert.equal(b.rotation.residuals.length, 64);
  assert.equal(b.vectoring.points, 4095);
  assert.equal(b.vectoring.radiusSweep.count, 38);
  assert.equal(b.vectoring.convergence.length, 8);
});

test("the brief synthesis block matches the published gate stats and cycle count", () => {
  const b = briefOf();
  assert.equal(b.synthesis.totalCells, 838);
  assert.equal(b.synthesis.totalFlipFlops, 75);
  assert.equal(b.synthesis.totalLogic, 763);
  assert.equal(b.synthesis.cosimCycles, 320028);
});

test("the brief prng block carries the measured values", () => {
  const b = briefOf();
  assert.equal(b.prng.lfsrPeriod, 255);
  assert.equal(b.prng.lfsrUnique, 255);
  assert.equal(b.prng.crcKat, "0xF4");
  assert.equal(b.prng.bist, "0x8E");
});

test("the markdown export contains the disclosure and every opcode row", () => {
  const md = lab.exportMarkdownBrief(briefOf());
  for (const op of ["00", "01", "10", "11"]) assert.ok(md.includes("| " + op + " |"));
  assert.match(md, /not taped out|No tapeout/);
});

// ---------- opcode matrix ----------
test("the opcode matrix measures all four rows through the real engine", () => {
  const m = data().opcodes;
  assert.equal(m.length, 4);
  for (const r of m) assert.equal(r.status, "PASS");
});

test("buildLabData exposes rotation, vector, mac, prng and radius blocks", () => {
  const d = data();
  for (const k of ["opcodes", "rotation", "vector", "mac", "prng", "radius"]) assert.ok(d[k], k);
});

// ---------- in-page self-test runner ----------
test("runLabSelfTests reports all checks passing", () => {
  const st = lab.runLabSelfTests();
  assert.equal(st.ok, true);
  assert.equal(st.passed, st.total);
  assert.ok(st.total >= 18, `only ${st.total} checks`);
  for (const r of st.results) {
    assert.ok(r.ok, `${r.id}: ${r.detail}`);
    assert.ok(typeof r.id === "string" && typeof r.name === "string" && typeof r.detail === "string");
  }
});

test("runLabSelfTests is deterministic across runs", () => {
  const a = lab.runLabSelfTests();
  const b = lab.runLabSelfTests();
  assert.equal(a.passed, b.passed);
  assert.deepEqual(a.results.map((r) => r.id), b.results.map((r) => r.id));
});

// ---------- DOM wiring, through the stub document ----------
function parseAttrs(str) {
  const a = {};
  str.replace(/([a-zA-Z_:][\w:.-]*)\s*=\s*"([^"]*)"/g, (m, k, v) => { a[k] = v; return m; });
  return a;
}
class El {
  constructor(tag, attrs) {
    this.tag = tag;
    this.attrs = attrs || {};
    this.listeners = {};
    this.textContent = "";
    this._inner = "";
    this.children = [];
    this.value = this.attrs.value;
    this.valEl = null;
  }
  get id() { return this.attrs.id; }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  dispatch(t, ev) { (this.listeners[t] || []).forEach((fn) => fn(ev || { key: "", preventDefault() {} })); }
  click() { this.dispatch("click"); }
  key(k) { this.dispatch("keydown", { key: k, preventDefault() {} }); }
  set innerHTML(s) { this._inner = s; this.children = parseElements(s); }
  get innerHTML() { return this._inner; }
  querySelector(sel) { return sel === ".dip-val" ? this.valEl : this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel) { return matchAll(this.children, sel); }
  getContext() { return this.ctx || null; }
}
function parseElements(src) {
  const out = [];
  const re = /<([a-zA-Z][\w-]*)\b([^>]*)>/g;
  let m;
  while ((m = re.exec(src))) {
    if (m[1] === "meta" || m[1] === "link" || m[1] === "script") continue;
    out.push(new El(m[1], parseAttrs(m[2])));
  }
  return out;
}
function matchAll(list, sel) {
  const hasClass = (e, c) => (e.attrs.class || "").split(/\s+/).includes(c);
  const fns = {
    ".dip[data-bus]": (e) => hasClass(e, "dip") && "data-bus" in e.attrs,
    "[data-preset]": (e) => "data-preset" in e.attrs,
    ".pin": (e) => hasClass(e, "pin"),
    ".fp-block": (e) => hasClass(e, "fp-block"),
  };
  const dataFill = /^\[data-fill="([^"]+)"\]$/.exec(sel);
  if (dataFill) return list.filter((e) => e.attrs["data-fill"] === dataFill[1]);
  if (!fns[sel]) throw new Error("stub selector not supported " + sel);
  return list.filter(fns[sel]);
}
function makeEnv(hash) {
  const all = parseElements(html);
  const byId = {};
  all.forEach((e) => { if (e.id) byId[e.id] = e; });
  all.filter((e) => e.tag === "button" && (e.attrs.class || "").split(/\s+/).includes("dip"))
    .forEach((e) => { e.valEl = new El("span", {}); });
  byId.wave.ctx = new Proxy({}, { get(t, k) { return t[k] || (() => {}); }, set(t, k, v) { t[k] = v; return true; } });
  byId.wave.width = 1100;
  const timers = [];
  let timerId = 0;
  const doc = {
    documentElement: {},
    getElementById: (id) => byId[id] || null,
    querySelectorAll: (sel) => matchAll(all, sel),
  };
  const win = {
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ getPropertyValue: () => "#000000" }),
    devicePixelRatio: 1,
    location: { hash: hash || "", href: "http://localhost/index.html" + (hash || "") },
    history: { replaceState: () => {} },
    setTimeout: (fn, ms) => { const id = ++timerId; timers.push({ fn, ms, id }); return id; },
    clearTimeout: (id) => { const k = timers.findIndex((t) => t.id === id); if (k >= 0) timers.splice(k, 1); },
    Blob: class { constructor(parts) { this.parts = parts; } },
    URL: { createObjectURL: (b) => "blob:test/" + b.parts.join("").length },
  };
  const state = App.init(doc, win);
  const runTimers = (n) => { for (let i = 0; i < n && timers.length; i++) timers.shift().fn(); };
  return { doc, win, state, byId, runTimers };
}

test("the lab section renders four opcode rows, each with a PASS verdict", () => {
  const env = makeEnv();
  const rows = env.byId["lab-op-rows"].children.filter((e) => e.attrs["data-op"] !== undefined);
  assert.equal(rows.length, 4);
  assert.match(env.byId["lab-op-rows"].innerHTML, /PASS/);
  assert.equal((env.byId["lab-op-rows"].innerHTML.match(/PASS/g) || []).length, 4);
});

test("the rotation chart draws one marker column per angle", () => {
  const env = makeEnv();
  const marks = env.byId["lab-rot-svg"].children.filter((e) => e.attrs["data-angle"] !== undefined);
  assert.equal(marks.length, 64);
});

test("the radius chart draws one marker column per swept radius", () => {
  const env = makeEnv();
  const marks = env.byId["lab-rad-svg"].children.filter((e) => e.attrs["data-radius"] !== undefined);
  assert.equal(marks.length, 38);
});

test("the convergence chart draws 8 stage markers", () => {
  const env = makeEnv();
  const marks = env.byId["lab-conv-svg"].children.filter((e) => e.attrs["data-stage"] !== undefined);
  assert.equal(marks.length, 8);
});

test("clicking an opcode row loads that operation into the workbench", () => {
  const env = makeEnv();
  const row = env.byId["lab-op-rows"].children.find((e) => e.attrs["data-op"] === "2");
  row.click();
  assert.equal(env.state.ui >> 6, 2);
  assert.ok(env.state.queue.length > 0, "queued clocks for the demo");
  assert.match(env.byId["lab-op-status"].textContent, /opcode 10/);
});

test("clicking an angle marker loads that angle and re-renders the selection", () => {
  const env = makeEnv();
  const mk = env.byId["lab-rot-svg"].children.find((e) => e.attrs["data-angle"] === "-20");
  mk.click();
  assert.equal(env.state.ui >> 6, E.OP.ROTATE);
  assert.equal(env.state.ui & 0x3f, -20 & 0x3f);
  assert.equal(env.state.lab.a, -20);
  assert.match(env.byId["lab-rot-status"].textContent, /Angle -20/);
});

test("a keyboard Enter on an angle marker performs the same selection", () => {
  const env = makeEnv();
  const mk = env.byId["lab-rot-svg"].children.find((e) => e.attrs["data-angle"] === "7");
  mk.key("Enter");
  assert.equal(env.state.lab.a, 7);
});

test("clicking a radius marker loads the measured vector inputs", () => {
  const env = makeEnv();
  const mk = env.byId["lab-rad-svg"].children.find((e) => e.attrs["data-radius"] === "5");
  mk.click();
  const p = env.state.lab;
  assert.equal(p.r, sweep().points[5].r);
  assert.equal(p.x, sweep().points[5].x);
  assert.equal(p.y, sweep().points[5].y);
  assert.equal(env.state.ui >> 6, E.OP.VECTOR);
});

test("clicking a stage marker updates the convergence status", () => {
  const env = makeEnv();
  const mk = env.byId["lab-conv-svg"].children.find((e) => e.attrs["data-stage"] === "4");
  mk.click();
  assert.equal(env.state.lab.s, 4);
  assert.match(env.byId["lab-conv-status"].textContent, /stage 4/);
});

test("the on-page digest is the same digest the exports stamp", () => {
  const env = makeEnv();
  const shown = env.byId["lab-digest"].textContent;
  const b = lab.buildAuditBrief({ angle: 11, vectorX: 12, vectorY: 9, radius: 15, stage: 0 });
  assert.equal(shown, "sha256 " + b.auditDigest);
});

test("Verify digest reports clean and Tamper reports detected", () => {
  const env = makeEnv();
  env.byId["lab-btn-verify"].click();
  assert.match(env.byId["lab-verify-status"].textContent, /verifies clean/);
  env.byId["lab-btn-tamper"].click();
  assert.match(env.byId["lab-verify-status"].textContent, /TAMPER DETECTED/);
});

test("the in-page self-test button lists every check and marks 26/26 passing", () => {
  const env = makeEnv();
  env.byId["lab-btn-selftest"].click();
  assert.match(env.byId["lab-st-summary"].textContent, /26\/26/);
  assert.equal(env.byId["lab-st-list"].children.filter((e) => e.tag === "li").length, 26);
  assert.ok(!env.byId["lab-st-list"].innerHTML.includes('class="fail"'), "no failing checks");
});

test("the JSON export button fills the preview with the stamped brief", () => {
  const env = makeEnv();
  env.byId["lab-btn-json"].click();
  const b = JSON.parse(env.byId["lab-preview"].textContent);
  assert.equal(b.format, "CORDIC_ALU_AUDIT_BRIEF_V1");
  assert.match(b.auditDigest, /^[0-9a-f]{64}$/);
});

test("the share button writes a #clab= link into the preview", () => {
  const env = makeEnv();
  env.byId["lab-btn-share"].click();
  assert.match(env.byId["lab-preview"].textContent, /#clab=/);
});

test("a #clab= hash at load time restores the lab selections", () => {
  const env = makeEnv(enc('{"v":1,"a":-5,"x":3,"y":-7,"r":20,"s":2}'));
  assert.equal(env.state.lab.a, -5);
  assert.equal(env.state.lab.x, 3);
  assert.equal(env.state.lab.y, -7);
  assert.equal(env.state.lab.r, 20);
  assert.equal(env.state.lab.s, 2);
  assert.match(env.byId["lab-rot-status"].textContent, /Angle -5/);
});

test("a malformed #clab= hash leaves the defaults intact", () => {
  const env = makeEnv("#clab=!!!");
  assert.equal(env.state.lab.a, 11);
  assert.equal(env.state.lab.r, 15);
});

test("marker markup contains no unescaped markup from measured fields", () => {
  const env = makeEnv();
  assert.ok(!env.byId["lab-rot-svg"].innerHTML.includes("<script"));
  assert.ok(!env.byId["lab-st-list"].innerHTML.includes("<script"));
});

// ---------- source hygiene for the new module ----------
test("cordic-lab.js is a UMD module with no DOM or network access", () => {
  assert.match(labSrc, /module\.exports/);
  assert.match(labSrc, /root\.CordicLab/);
  assert.ok(!/document\.getElementById|window\.location|fetch\(|XMLHttpRequest|require\(/.test(labSrc));
});

test("index.html loads cordic-lab.js between engine.js and app.js", () => {
  assert.ok(html.indexOf("cordic-lab.js") > html.indexOf("engine.js"));
  assert.ok(html.indexOf("cordic-lab.js") < html.indexOf("app.js"));
});
