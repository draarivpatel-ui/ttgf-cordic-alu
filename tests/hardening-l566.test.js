"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const L = require("../cordic-lab.js");

test("base64url decoding rejects non-canonical nonzero trailing pad bits", () => {
  assert.equal(L.b64urlDecodeText("QQ"), "A");
  assert.equal(L.b64urlDecodeText("QR"), null);
  assert.equal(L.b64urlDecodeText("QUI"), "AB");
  assert.equal(L.b64urlDecodeText("QUJ"), null);
});

test("skip link target is keyboard focusable", () => {
  const html = fs.readFileSync("index.html", "utf8");
  const m = html.match(/<section\b[^>]*id="workbench"[^>]*>/);
  assert.ok(m, "workbench section exists");
  assert.match(m[0], /tabindex="-1"/);
});

test("DIP switch labels meet the 11px functional text floor", () => {
  const css = fs.readFileSync("styles.css", "utf8");
  for (const sel of [".dip-name", ".dip-role"]) {
    const m = css.match(new RegExp(sel.replace(".", "\\.") + "\\s*\\{[^}]*font-size:\\s*([0-9.]+)rem"));
    assert.ok(m, sel + " font size exists");
    assert.ok(Number(m[1]) * 16 >= 11, sel + " is " + (Number(m[1]) * 16) + "px");
  }
});


test('the offline page carries a restrictive content security policy', () => {
  const html = fs.readFileSync("index.html", "utf8");
  const m = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
  assert.ok(m, "CSP meta exists");
  for (const part of ["default-src 'none'", "script-src 'self'", "style-src 'self'", "connect-src 'none'", "object-src 'none'"]) {
    assert.ok(m[1].includes(part), "missing " + part);
  }
});

test('cross-site navigation does not leak a referrer', () => {
  const html = fs.readFileSync("index.html", "utf8");
  assert.match(html, /<meta\s+name="referrer"\s+content="no-referrer"/);
});

test('every named section anchor target is keyboard focusable', () => {
  const html = fs.readFileSync("index.html", "utf8");
  for (const id of ["top", "workbench", "lab", "datapath", "floorplan", "pinout", "verification"]) {
    const re = new RegExp("<(main|section)\\b[^>]*id=\"" + id + "\"[^>]*>");
    const m = html.match(re);
    assert.ok(m, id + " target exists");
    assert.match(m[0], /tabindex="-1"/, id + " is not focusable");
  }
});
