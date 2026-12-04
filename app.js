/*
 * app.js: the workbench UI. All chip behaviour comes from engine.js; this file only
 * wires switches, a clock, a canvas logic analyzer, a unit circle and a floorplan sketch.
 * init(doc, win) takes its document so tests/dom-smoke.test.js can drive it with a stub.
 */
(function (root, factory) {
  const E = typeof module === "object" && module.exports ? require("./engine.js") : root.CordicEngine;
  const L = typeof module === "object" && module.exports ? require("./cordic-lab.js") : root.CordicLab;
  const api = factory(E, L);
  if (typeof module === "object" && module.exports) module.exports = api;
  else {
    root.CordicApp = api;
    if (typeof document !== "undefined" && document.getElementById("wave")) api.init(document, window);
  }
})(typeof self !== "undefined" ? self : this, function (E, L) {
  "use strict";

  const WAVE_CYCLES = 30;
  const HISTORY_MAX = 4000;
  const LOGICAL_W = 1100;
  const LOGICAL_H = 420;
  const DEG_PER_UNIT = 180 / 64;

  const PIN_ROLES = {
    ui: ["A0, operand bit 0", "A1", "A2", "A3", "A4", "A5, operand sign bit", "opcode bit 0", "opcode bit 1"],
    uo: ["result bit 0", "result bit 1", "result bit 2", "result bit 3", "result bit 4", "result bit 5", "result bit 6", "result bit 7, sign of a signed result"],
    uio: ["START, rising edge runs the operation", "MODE, selects the second form of an operation", "RSEL, shows the second result on uo_out", "GAIN3, MAC gain of 3 instead of 1", "BUSY, high while the CORDIC runs (output)", "ZERO, uo_out is 00 (output)", "OVERFLOW, saturated result (output)", "SIGN, copy of uo_out[7] (output)"],
  };
  const OPCODES = ["rotate", "vector", "mac", "prng and crc"];
  const VIEW_NAMES = ["rotate", "vector", "mac", "lfsr", "crc"];

  const s6 = (v) => (v << 26) >> 26;
  const hex = (v, w) => (v >>> 0).toString(16).padStart(w, "0");

  function init(doc, win) {
    const $ = (id) => doc.getElementById(id);
    const S = {
      chip: E.createChip(),
      ui: 0,
      uio: 0,
      rstN: 1,
      history: [],
      running: false,
      timer: null,
      queue: [],
      frames: [],
      lastOp: null,
      selectedPin: null,
      cycles: 0,
      judgeDemo: null,
    };
    E.resetSequence(S.chip, 2);
    S.chip.cycle = 0;

    const reduced = !!(win.matchMedia && win.matchMedia("(prefers-reduced-motion: reduce)").matches);

    // ---------- small helpers ----------
    const text = (id, v) => { const el = $(id); if (el) el.textContent = v; };
    const cssVar = (name) => {
      try { return win.getComputedStyle(doc.documentElement).getPropertyValue(name).trim() || "#000"; }
      catch (e) { return "#000"; }
    };
    const fill = (name, v) => {
      const list = doc.querySelectorAll ? doc.querySelectorAll(`[data-fill="${name}"]`) : [];
      Array.prototype.forEach.call(list, (el) => { el.textContent = v; });
    };

    // ---------- pins ----------
    function syncSwitches() {
      const set = (el, on) => {
        el.setAttribute("aria-pressed", on ? "true" : "false");
        const v = el.querySelector ? el.querySelector(".dip-val") : null;
        if (v) v.textContent = on ? "1" : "0";
      };
      Array.prototype.forEach.call(doc.querySelectorAll(".dip[data-bus]"), (el) => {
        const bit = Number(el.getAttribute("data-bit"));
        const val = el.getAttribute("data-bus") === "ui" ? S.ui : S.uio;
        set(el, (val >> bit) & 1);
      });
      const rst = $("dip-rstn");
      if (rst) set(rst, S.rstN);
    }

    function describePins() {
      const p = E.decodePins(S.ui, S.uio);
      let s = `opcode ${p.op.toString(2).padStart(2, "0")} ${OPCODES[p.op]}, A = ${p.a}`;
      if (p.op === 0) s += ` (${(p.a * DEG_PER_UNIT).toFixed(1)} degrees)`;
      s += `, START ${p.startPin}, MODE ${p.mode}, RSEL ${p.rsel}, GAIN3 ${p.gain3}`;
      text("pin-decode", s);
    }

    function toggleBit(bus, bit) {
      if (bus === "ui") S.ui ^= 1 << bit; else S.uio ^= 1 << bit;
      syncSwitches();
      describePins();
      renderOutputs();
      renderPinout();
    }

    // ---------- clock ----------
    function applyQueueItem(item) {
      if (item.ui !== undefined) S.ui = item.ui & 0xff;
      if (item.uio !== undefined) S.uio = item.uio & 0x0f;
      if (item.rst !== undefined) S.rstN = item.rst;
      syncSwitches();
      describePins();
    }

    function clockOnce() {
      if (S.queue.length) applyQueueItem(S.queue.shift());
      const chip = S.chip;
      const wasBusy = chip.busy;
      const startRises = (S.uio & 1) && !chip.startQ && !wasBusy && S.rstN;
      const xinBefore = chip.xin;
      const rec = E.stepClock(chip, S.ui, S.uio, S.rstN);
      S.cycles = chip.cycle;
      S.history.push(rec);
      if (S.history.length > HISTORY_MAX) S.history.shift();
      if (!wasBusy && chip.busy && startRises) {
        const op = (S.ui >> 6) & 3;
        S.lastOp = { op, a: s6(S.ui & 63), xin: s6(xinBefore & 63) };
        S.frames = [{ x: chip.x, y: chip.y, z: chip.z }];
      } else if (chip.busy || (wasBusy && S.frames.length && S.frames.length < 9)) {
        S.frames.push({ x: chip.x, y: chip.y, z: chip.z });
      }
      if (!S.rstN) { S.frames = []; S.lastOp = null; }
      renderAll();
    }

    function tickRate() {
      const hz = Number(($("speed") || { value: 4 }).value) || 4;
      return S.queue.length ? Math.max(hz, 8) : hz;
    }
    function scheduleTick() {
      if (S.timer) win.clearTimeout(S.timer);
      S.timer = null;
      if (!S.running && !S.queue.length) { updateRunButton(); return; }
      S.timer = win.setTimeout(() => { clockOnce(); scheduleTick(); }, 1000 / tickRate());
      updateRunButton();
    }
    function updateRunButton() {
      const b = $("btn-run");
      if (b) {
        b.setAttribute("aria-pressed", S.running ? "true" : "false");
        b.textContent = S.running ? "Pause clock" : "Run clock";
      }
    }
    function enqueue(items) { S.queue.push(...items); scheduleTick(); }

    function runPreset(name) {
      const hold = (n, item) => Array.from({ length: n }, () => ({ ...(item || {}) }));
      const pulseStart = (ui, uio) => [{ ui, uio: uio & ~1 }, { ui, uio: uio | 1 }, { ui, uio: uio & ~1 }];
      let q = [{ rst: 1 }];
      if (name === "rot30") q = q.concat(pulseStart(11, 0), hold(10), [{ uio: 4 }]);
      else if (name === "rot-45") q = q.concat(pulseStart((-16) & 63, 0), hold(10), [{ uio: 4 }]);
      else if (name === "vec") {
        q = q.concat(pulseStart(0x40 | 12, 0), [{ ui: 0x40 | 9, uio: 2 }, { uio: 3 }, { uio: 2 }], hold(10), [{ uio: 6 }]);
      } else if (name === "vec-neg") {
        q = q.concat(pulseStart(0x40 | ((-10) & 63), 0), [{ ui: 0x40 | 10, uio: 2 }, { uio: 3 }, { uio: 2 }], hold(10), [{ uio: 6 }]);
      } else if (name === "mac") {
        q = q.concat([{ ui: 0x80 | 7, uio: 10 }, { uio: 11 }, { uio: 10 }], pulseStart(0x80 | 7, 8), pulseStart(0x80 | 7, 8), pulseStart(0x80 | 7, 8), hold(2));
      } else if (name === "prng") q = q.concat(pulseStart(0xc0 | 1, 0), hold(24));
      S.queue = q;
      scheduleTick();
    }

    // ---------- readouts ----------
    function currentOutputs() { return E.outputs(S.chip, S.uio); }

    function renderPinout() {
      const svg = $("pinout-svg");
      if (!svg) return;
      const o = currentOutputs();
      const state = (kind, i) => {
        if (kind === "ui") return (S.ui >> i) & 1;
        if (kind === "uo") return (o.uoOut >> i) & 1;
        return i < 4 ? (S.uio >> i) & 1 : (o.uioOut >> i) & 1;
      };
      Array.prototype.forEach.call(svg.querySelectorAll ? svg.querySelectorAll(".pin") : [], (el) => {
        const kind = el.getAttribute("data-kind");
        if (!kind || kind === "misc") return;
        const i = Number(el.getAttribute("data-i"));
        const hi = state(kind, i);
        const base = el.getAttribute("data-label");
        el.setAttribute("class", `pin${hi ? " hi" : ""}${S.selectedPin === base ? " sel" : ""}`);
        el.setAttribute("aria-label", `${base}, ${hi ? "high" : "low"}`);
      });
    }

    function buildPinout() {
      const svg = $("pinout-svg");
      if (!svg) return;
      let g = '<rect class="chip-body" x="150" y="70" width="220" height="250" rx="4"/>';
      g += '<text class="chip-label" x="260" y="190" text-anchor="middle">tt_um_aariv</text><text class="chip-label" x="260" y="208" text-anchor="middle">_cordic_alu</text><text class="chip-label dim" x="260" y="232" text-anchor="middle">340 x 160 um tile</text>';
      // zone is an invisible tap area over the pin's whole slot, label included: on a phone the pin
      // itself is about 13 by 8 px, the slot about 65 by 17 px (side pins) or 13 by 53 px (bottom)
      const pin = (kind, i, x, y, w, h, label, role, lx, ly, anchor, rot, zone) => {
        const lab = `${label}[${i}]`;
        return `<g class="pin" tabindex="0" role="button" data-kind="${kind}" data-i="${i}" data-label="${lab}" data-role="${role}" aria-label="${lab}"><rect class="tap-zone" x="${zone[0]}" y="${zone[1]}" width="${zone[2]}" height="${zone[3]}"/><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2"/><text x="${lx}" y="${ly}" text-anchor="${anchor}"${rot ? ` transform="rotate(-90 ${lx} ${ly})"` : ""}>${lab}</text></g>`;
      };
      for (let i = 0; i < 8; i++) {
        const b = 7 - i;
        g += pin("ui", b, 128, 92 + i * 28, 22, 14, "ui_in", PIN_ROLES.ui[b], 120, 103 + i * 28, "end", false, [30, 85 + i * 28, 120, 28]);
        g += pin("uo", b, 370, 92 + i * 28, 22, 14, "uo_out", PIN_ROLES.uo[b], 400, 103 + i * 28, "start", false, [370, 85 + i * 28, 120, 28]);
        g += pin("uio", b, 168 + i * 22, 320, 14, 22, "uio", PIN_ROLES.uio[b], 180 + i * 22, 400, "start", true, [164 + i * 22, 320, 22, 90]);
      }
      ["clk", "rst_n", "ena"].forEach((n, k) => {
        g += `<g class="pin" tabindex="-1" data-kind="misc" data-label="${n}" data-role="${n === "clk" ? "clock" : n === "rst_n" ? "reset, active low" : "enable, high while powered"}"><rect class="tap-zone" x="${171 + k * 52}" y="24" width="52" height="46"/><rect x="${190 + k * 52}" y="48" width="14" height="22" rx="2"/><text x="${197 + k * 52}" y="40" text-anchor="middle">${n}</text></g>`;
      });
      svg.innerHTML = g;
      const rows = $("pin-rows");
      if (rows) {
        let h = "";
        for (let b = 7; b >= 0; b--) h += `<tr><th scope="row"><code>ui_in[${b}]</code></th><td>input</td><td>${PIN_ROLES.ui[b]}</td></tr>`;
        for (let b = 7; b >= 0; b--) h += `<tr><th scope="row"><code>uo_out[${b}]</code></th><td>output</td><td>${PIN_ROLES.uo[b]}</td></tr>`;
        for (let b = 7; b >= 0; b--) h += `<tr><th scope="row"><code>uio[${b}]</code></th><td>${b < 4 ? "input" : "output"}</td><td>${PIN_ROLES.uio[b]}</td></tr>`;
        rows.innerHTML = h;
      }
      const pins = Array.prototype.slice.call(svg.querySelectorAll(".pin"));
      // stepping order follows the pin roles table, then the three system pins
      const rank = { ui: 0, uo: 1, uio: 2, misc: 3 };
      const order = pins.slice().sort((a, b) => {
        const ka = rank[a.getAttribute("data-kind")], kb = rank[b.getAttribute("data-kind")];
        return ka !== kb ? ka - kb : Number(b.getAttribute("data-i")) - Number(a.getAttribute("data-i"));
      });
      // toggle is false when inspecting with the step buttons or arrow keys
      const selectPin = (el, toggle) => {
        const kind = el.getAttribute("data-kind");
        const label = el.getAttribute("data-label");
        S.selectedPin = label;
        const i = Number(el.getAttribute("data-i"));
        let msg = `${label}. ${el.getAttribute("data-role")}.`;
        if (toggle && (kind === "ui" || (kind === "uio" && i < 4))) { toggleBit(kind, i); msg += " Toggled."; }
        text("pin-info", msg);
        renderPinout();
      };
      const step = (dir, focus) => {
        const at = order.findIndex((el) => el.getAttribute("data-label") === S.selectedPin);
        const next = order[at < 0 ? (dir > 0 ? 0 : order.length - 1) : (at + dir + order.length) % order.length];
        selectPin(next, false);
        if (focus && next.focus) next.focus();
      };
      pins.forEach((el) => {
        el.addEventListener("click", () => selectPin(el, true));
        el.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectPin(el, true); }
          else if (e.key === "ArrowDown" || e.key === "ArrowRight") { e.preventDefault(); step(1, true); }
          else if (e.key === "ArrowUp" || e.key === "ArrowLeft") { e.preventDefault(); step(-1, true); }
        });
      });
      [["pin-prev", -1], ["pin-next", 1]].forEach(([id, dir]) => {
        const b = $(id);
        if (b) b.addEventListener("click", () => step(dir, false));
      });
    }

    function decodeText() {
      const c = S.chip;
      const o = currentOutputs();
      const L = S.lastOp;
      let main = "";
      let ref = "";
      if (c.busy) {
        main = `Working. Stage ${c.iter} of 8 is next. z has ${c.z} units left to turn.`;
      } else if (c.view === E.VIEW.ROTATE) {
        const cos = E.sat8(c.x >> 2);
        const sin = E.sat8(c.y >> 2);
        main = `cos = ${cos}/128 = ${(cos / 128).toFixed(4)}, sin = ${sin}/128 = ${(sin / 128).toFixed(4)}`;
        if (L && L.op === 0) {
          const r = E.rotateReference(L.a);
          main = `Angle ${(L.a * DEG_PER_UNIT).toFixed(1)} degrees. ` + main;
          ref = `Math.cos gives ${r.cos.toFixed(4)} and Math.sin gives ${r.sin.toFixed(4)}.`;
          if ([c.x >> 2, c.y >> 2].some((v) => v > 127 || v < -128)) ref += " A value at or beyond 1.0 does not fit in Q1.7, so it clamps and raises OVERFLOW.";
        }
      } else if (c.view === E.VIEW.VECTOR) {
        const mag = (c.x >> 3) & 0xff;
        const ang = (c.z >> 3) << 24 >> 24;
        main = `length x 1.6467 = ${mag}, angle = ${ang} counts = ${(ang * 1.40625).toFixed(1)} degrees`;
        if (L && L.op === 1) {
          const r = E.vectorReference(L.xin, L.a);
          ref = `Input (${L.xin}, ${L.a}). Expected length x 1.6467 = ${r.mag.toFixed(2)} and angle ${(r.angleBam).toFixed(1)} counts.`;
        }
      } else if (c.view === E.VIEW.MAC) {
        const a = c.acc;
        main = `Accumulator = ${a} (hex ${hex(a & 255, 2)})${c.macSat ? ", last add was clamped" : ""}`;
      } else if (c.view === E.VIEW.LFSR) {
        main = `LFSR state ${hex(c.lfsr, 2)} (${c.lfsr.toString(2).padStart(8, "0")}). It cycles through 255 states.`;
      } else {
        main = `CRC-8 register ${hex(c.crc, 2)} (polynomial 0x07).`;
      }
      text("decode", main);
      text("decode-ref", ref);
      void o;
    }

    function renderOutputs() {
      const c = S.chip;
      const o = currentOutputs();
      text("r-x", hex(c.x & 0x7ff, 3));
      text("r-y", hex(c.y & 0x7ff, 3));
      text("r-z", hex(c.z & 0xfff, 3));
      text("r-iter", String(c.iter));
      text("r-acc", hex(c.acc & 255, 2));
      text("r-lfsr", hex(c.lfsr, 2));
      text("r-crc", hex(c.crc, 2));
      text("r-view", VIEW_NAMES[c.view]);
      text("r-uo", hex(o.uoOut, 2));
      text("r-uio", hex(o.uioOut, 2));
      const flag = (id, on, warn) => {
        const el = $(id);
        if (el) el.setAttribute("class", `${on ? "on" : ""}${warn ? " warn" : ""}`.trim());
      };
      flag("f-busy", o.flags.busy);
      flag("f-zero", o.flags.zero);
      flag("f-ovf", o.flags.overflow, true);
      flag("f-sign", o.flags.sign);
      text("cycle-line", `Clock cycle ${S.cycles}${S.queue.length ? `, ${S.queue.length} scripted steps left` : ""}`);
    }

    // ---------- unit circle ----------
    function circleMarkup(frames, scale) {
      let s = "";
      for (let k = 0; k < frames.length; k++) {
        const x = (frames[k].x * scale).toFixed(4);
        const y = (-frames[k].y * scale).toFixed(4);
        if (k > 0) {
          const px = (frames[k - 1].x * scale).toFixed(4);
          const py = (-frames[k - 1].y * scale).toFixed(4);
          s += `<line x1="${px}" y1="${py}" x2="${x}" y2="${y}"/>`;
        }
        s += `<circle cx="${x}" cy="${y}" r="0.022"/>`;
      }
      return s;
    }

    function drawCircle(p, frames, scale, targetRad) {
      const set = (id, attrs) => { const el = $(id); if (el) Object.keys(attrs).forEach((k) => el.setAttribute(k, attrs[k])); };
      const last = frames[frames.length - 1] || { x: 0, y: 0 };
      const px = (last.x * scale).toFixed(4);
      const py = (-last.y * scale).toFixed(4);
      set(p + "vec", { x2: px, y2: py });
      set(p + "dot", { cx: px, cy: py });
      set(p + "target", targetRad === null ? { x2: "0", y2: "0" } : { x2: Math.cos(targetRad).toFixed(4), y2: (-Math.sin(targetRad)).toFixed(4) });
      const trail = $(p + "trail");
      if (trail) trail.innerHTML = circleMarkup(frames.slice(0, -1), scale);
    }

    function renderCircle() {
      const L = S.lastOp;
      const frames = S.frames.length ? S.frames : [{ x: E.ROTATE_X0, y: 0, z: 0 }];
      let scale = 1 / 512;
      let target = null;
      if (L && L.op === 1) {
        const r0 = Math.hypot(frames[0].x, frames[0].y) || 512;
        scale = 1 / (E.CORDIC_GAIN * r0);
        target = 0;
      } else if (L && L.op === 0) {
        target = (L.a * Math.PI) / 64;
      }
      drawCircle("c-", frames, scale, target);
      const cap = $("circle-caption");
      if (cap) {
        if (!L) cap.textContent = "Idle. Pulse START in rotate or vector mode to see the eight micro-rotations.";
        else if (L.op === 0) cap.textContent = `Rotating by ${(L.a * DEG_PER_UNIT).toFixed(1)} degrees. The dashed copper line is the target angle.`;
        else cap.textContent = "Vectoring turns the input vector onto the x axis. The angle it turned through ends up in z.";
      }
      const list = $("stage-list");
      if (list) {
        const done = Math.max(0, S.frames.length - 1);
        let h = "";
        for (let i = 0; i < 8; i++) {
          const cls = i < done ? "done" : i === done && S.chip.busy ? "now" : "";
          const deg = (E.ATAN_Q[i] / 16) * DEG_PER_UNIT;
          h += `<li class="${cls}">i = ${i}<br>${deg.toFixed(2)} deg</li>`;
        }
        list.innerHTML = h;
      }
    }

    // ---------- waveform ----------
    // The canvas is drawn at the width it is shown at, so labels stay readable on a phone
    // and the number of clock cycles on screen follows the width.
    const waveWrap = $("wave-wrap");
        function drawWave() {
      const cv = $("wave");
      if (!cv || !cv.getContext) return;
      const ctx = cv.getContext("2d");
      if (!ctx) return;
      const k = Math.min(2, win.devicePixelRatio || 1);
      const shown = waveWrap && waveWrap.clientWidth ? waveWrap.clientWidth : LOGICAL_W;
      const WW = Math.max(340, Math.min(LOGICAL_W, shown));
      const NCYC = Math.max(8, Math.floor((WW - (WW < 600 ? 72 : 92) - 8) / 33));
      if (cv.width !== WW * k || cv.height !== LOGICAL_H * k) { cv.width = WW * k; cv.height = LOGICAL_H * k; }
      ctx.setTransform(k, 0, 0, k, 0, 0);
      const ink = cssVar("--ink");
      const faint = cssVar("--line-strong");
      const cyan = cssVar("--cyan");
      const copper = cssVar("--copper");
      const green = cssVar("--green");
      const paper = cssVar("--paper");
      const mono = cssVar("--font-mono");
      ctx.clearRect(0, 0, WW, LOGICAL_H);
      ctx.fillStyle = paper;
      ctx.fillRect(0, 0, WW, LOGICAL_H);

      const lanes = [
        { n: "clk", kind: "clk" },
        { n: "rst_n", kind: "bit", get: (r) => r.rstN, color: ink },
        { n: "ui_in", kind: "bus", w: 8, get: (r) => r.uiIn, color: cyan },
        { n: "uio_in", kind: "bus", w: 8, get: (r) => r.uioIn, color: cyan },
        { n: "uo_out", kind: "bus", w: 8, get: (r) => r.uoOut, color: copper },
        { n: "uio_out", kind: "bus", w: 8, get: (r) => r.uioOut, color: copper },
        { n: "x_reg", kind: "bus", w: 11, get: (r) => r.x, color: green },
        { n: "y_reg", kind: "bus", w: 11, get: (r) => r.y, color: green },
        { n: "z_reg", kind: "bus", w: 12, get: (r) => r.z, color: green },
        { n: "iter", kind: "bus", w: 3, get: (r) => r.iter, color: green },
      ];
      const gutter = WW < 600 ? 72 : 92;
      const top = 8;
      const laneH = (LOGICAL_H - top - 22) / lanes.length;
      const recs = S.history.slice(-NCYC);
      const cw = (WW - gutter - 8) / NCYC;
      const x0 = gutter + (NCYC - recs.length) * cw;

      const soft = cssVar("--ink-soft");
      ctx.font = `11px ${mono}`;
      ctx.textBaseline = "middle";
      ctx.lineWidth = 1;
      // faint cycle grid, one line per clock, so the time axis reads even before data arrives
      ctx.strokeStyle = faint;
      ctx.globalAlpha = 0.14;
      for (let c = 0; c <= NCYC; c++) {
        const gx = gutter + c * cw;
        ctx.beginPath(); ctx.moveTo(gx, top); ctx.lineTo(gx, LOGICAL_H - 22); ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1.5;
      lanes.forEach((ln, li) => {
        const yTop = top + li * laneH + 7;
        const yBot = top + (li + 1) * laneH - 7;
        ctx.strokeStyle = faint;
        ctx.globalAlpha = 0.35;
        ctx.beginPath(); ctx.moveTo(gutter, yBot + 7); ctx.lineTo(WW - 8, yBot + 7); ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.fillStyle = ink;
        ctx.textAlign = "right";
        ctx.fillText(ln.n, gutter - 10, (yTop + yBot) / 2);
        if (!recs.length) return;
        if (ln.kind === "clk" || ln.kind === "bit") {
          ctx.strokeStyle = ink;
          ctx.beginPath();
          recs.forEach((r, i) => {
            const xa = x0 + i * cw;
            if (ln.kind === "clk") {
              if (i === 0) ctx.moveTo(xa, yBot);
              ctx.lineTo(xa, yBot); ctx.lineTo(xa + cw / 2, yBot); ctx.lineTo(xa + cw / 2, yTop); ctx.lineTo(xa + cw, yTop); ctx.lineTo(xa + cw, yBot);
            } else {
              const y = ln.get(r) ? yTop : yBot;
              if (i === 0) ctx.moveTo(xa, y); else ctx.lineTo(xa, y);
              ctx.lineTo(xa + cw, y);
            }
          });
          ctx.stroke();
        } else {
          let i = 0;
          while (i < recs.length) {
            const v = ln.get(recs[i]);
            let j = i;
            while (j + 1 < recs.length && ln.get(recs[j + 1]) === v) j++;
            const xa = x0 + i * cw + 2;
            const xb = x0 + (j + 1) * cw - 2;
            const mid = (yTop + yBot) / 2;
            ctx.beginPath();
            ctx.moveTo(xa + 4, yTop); ctx.lineTo(xb - 4, yTop); ctx.lineTo(xb, mid); ctx.lineTo(xb - 4, yBot); ctx.lineTo(xa + 4, yBot); ctx.lineTo(xa, mid); ctx.closePath();
            ctx.globalAlpha = 0.16; ctx.fillStyle = ln.color; ctx.fill(); ctx.globalAlpha = 1;
            ctx.strokeStyle = ink; ctx.stroke();
            const label = hex(v, Math.ceil(ln.w / 4));
            if (xb - xa > label.length * 6.8 + 8) {
              ctx.fillStyle = ink; ctx.textAlign = "center"; ctx.fillText(label, (xa + xb) / 2, mid);
            }
            i = j + 1;
          }
        }
      });
      if (recs.length) {
        ctx.fillStyle = soft; ctx.textAlign = "center";
        recs.forEach((r, i) => { if (r.cycle % 8 === 0) ctx.fillText(String(r.cycle), x0 + i * cw + cw / 2, LOGICAL_H - 8); });
      }
      ctx.fillStyle = soft; ctx.textAlign = "right";
      ctx.fillText(WW < 600 ? "cycle" : "clock cycle", gutter - 10, LOGICAL_H - 8);
      if (recs.length < NCYC - 8) {
        const msg = "Earlier cycles scroll in from the right as the clock runs";
        const mx = gutter + (x0 - gutter) / 2;
        const mw = msg.length * 6.8 + 28;
        ctx.fillStyle = paper; ctx.globalAlpha = 0.92;
        ctx.fillRect(mx - mw / 2, LOGICAL_H / 2 - 16, mw, 32);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = faint; ctx.lineWidth = 1;
        ctx.strokeRect(mx - mw / 2, LOGICAL_H / 2 - 16, mw, 32);
        ctx.fillStyle = soft; ctx.textAlign = "center";
        ctx.fillText(msg, mx, LOGICAL_H / 2);
      }
      cv.setAttribute("aria-label", `Digital waveforms for the last ${recs.length} clock cycles. uo_out is ${hex(currentOutputs().uoOut, 2)}.`);
    }

    // ---------- floorplan ----------
    function buildFloorplan() {
      const svg = $("floor");
      const m = E.synthesizeGateNetlistMetrics();
      if (!svg) return;
      const titleHtml = '<title id="floor-title">Relative size of the four Verilog modules inside a 340 by 160 micrometre tile</title>';
      const by = {};
      m.blocks.forEach((b) => { by[b.name] = b; });
      const core = by.aariv_cordic_core;
      const rest = [by.tt_um_aariv_cordic_alu, by.aariv_mac8, by.aariv_prng_crc];
      const restTotal = rest.reduce((s, b) => s + b.cells, 0);
      const W = m.tileWidthUm;
      const H = m.tileHeightUm;
      const coreW = (W * core.cells) / m.totalCells;
      const colW = W - coreW;
      const place = [{ b: core, x: 0, y: 0, w: coreW, h: H, cls: "fp-core", label: "CORDIC core" }];
      let y = 0;
      const classes = ["fp-top", "fp-mac", "fp-prn"];
      const labels = ["Top level glue", "MAC", "PRBS and CRC"];
      rest.forEach((b, i) => {
        const h = (H * b.cells) / restTotal;
        place.push({ b, x: coreW, y, w: colW, h, cls: classes[i], label: labels[i] });
        y += h;
      });
      let g = `<rect class="fp-tile" x="0.75" y="0.75" width="${W - 1.5}" height="${H - 1.5}"/>`;
      place.forEach((p) => {
        const pct = ((p.b.share * 100)).toFixed(0);
        const labels2 = p.h < 34
          ? `<text class="big" x="${(p.x + 6).toFixed(2)}" y="${(p.y + p.h / 2 + 3).toFixed(2)}">${p.label}, ${p.b.cells} cells</text>`
          : `<text class="big" x="${(p.x + 6).toFixed(2)}" y="${(p.y + 13).toFixed(2)}">${p.label}</text><text x="${(p.x + 6).toFixed(2)}" y="${(p.y + 24).toFixed(2)}">${p.b.cells} cells</text>`;
        g += `<g class="fp-block ${p.cls}" tabindex="0" role="button" data-name="${p.b.name}" aria-label="${p.b.name}, ${p.b.cells} cells, ${pct} percent"><rect x="${p.x.toFixed(2)}" y="${p.y.toFixed(2)}" width="${p.w.toFixed(2)}" height="${p.h.toFixed(2)}"/>${labels2}</g>`;
      });
      svg.innerHTML = titleHtml + g;
      const rows = $("floor-rows");
      if (rows) {
        rows.innerHTML = m.blocks.map((b) => `<tr><th scope="row"><code>${b.name}</code></th><td class="num">${b.cells}</td><td class="num">${b.flipflops}</td><td class="num">${b.logic}</td></tr>`).join("") +
          `<tr><th scope="row">Total</th><td class="num">${m.totalCells}</td><td class="num">${m.totalFlipFlops}</td><td class="num">${m.totalLogic}</td></tr>`;
      }
      const show = (el) => {
        const b = by[el.getAttribute("data-name")];
        Array.prototype.forEach.call(svg.querySelectorAll(".fp-block"), (n) => n.setAttribute("class", n.getAttribute("class").replace(" active", "")));
        el.setAttribute("class", el.getAttribute("class") + " active");
        text("floor-caption", `${b.name}. ${b.cells} cells, of which ${b.flipflops} flip-flops and ${b.logic} gates. ${(b.share * 100).toFixed(0)} percent of the generic count.`);
      };
      Array.prototype.forEach.call(svg.querySelectorAll(".fp-block"), (el) => {
        el.addEventListener("click", () => show(el));
        el.addEventListener("focus", () => show(el));
        el.addEventListener("mouseenter", () => show(el));
      });
      fill("cells", String(m.totalCells));
    }

    // ---------- hero demo ----------
    function startHero() {
      const angles = [11, -23, 27, -8, 19, 4];
      let ai = 0;
      let fi = 0;
      let pipeline = E.runCordicPipeline({ kind: "rotate", angle: angles[0] });
      const show = () => {
        const frames = pipeline.frames.slice(0, fi + 1);
        drawCircle("h-", frames, 1 / 512, (angles[ai] * Math.PI) / 64);
        text("h-readout", `Rotate by ${(angles[ai] * DEG_PER_UNIT).toFixed(1)} degrees, stage ${Math.min(fi, 8)} of 8`);
      };
      if (reduced) { fi = 8; show(); return; }
      const advance = () => {
        show();
        if (fi < 8) { fi++; win.setTimeout(advance, 260); return; }
        win.setTimeout(() => {
          ai = (ai + 1) % angles.length;
          fi = 0;
          pipeline = E.runCordicPipeline({ kind: "rotate", angle: angles[ai] });
          advance();
        }, 1400);
      };
      advance();
    }

    // ---------- accuracy figures ----------
    function fillAccuracy() {
      const rep = E.rotationErrorReport();
      fill("errcos", rep.maxCosLsb.toFixed(2));
      fill("errsin", rep.maxSinLsb.toFixed(2));
      let mag = 0;
      let ang = 0;
      for (let x = -32; x < 32; x++) {
        for (let y = -32; y < 32; y++) {
          if (x === 0 && y === 0) continue;
          const r = E.runCordicPipeline({ kind: "vector", xin: x, yin: y });
          const ref = E.vectorReference(x, y);
          mag = Math.max(mag, Math.abs(((r.final.x >> 3) & 0xff) - ref.mag));
          if (Math.hypot(x, y) >= 8) {
            let e = Math.abs((r.final.z >> 3) - ref.angleBam);
            e = Math.min(e, 256 - e);
            ang = Math.max(ang, e);
          }
        }
      }
      fill("errmag", mag.toFixed(2));
      fill("errang", ang.toFixed(2));
      fill("cosim", E.VERIFIED_COSIM_CYCLES.toLocaleString("en-US"));
    }

    function judgePulseChip(chip, ui, uio) {
      E.stepClock(chip, ui, uio & ~1, 1);
      E.stepClock(chip, ui, uio | 1, 1);
      E.stepClock(chip, ui, uio & ~1, 1);
    }

    function runJudgeEngineProof() {
      const angle = 11;
      const vectorX = 12;
      const vectorY = 9;
      const rotation = E.runCordicPipeline({ kind: "rotate", angle });
      const rotRef = E.rotateReference(angle);
      const cosQ = E.sat8(rotation.final.x >> 2);
      const sinQ = E.sat8(rotation.final.y >> 2);
      const rotCosErr = Math.abs(cosQ - Math.min(rotRef.cos * 128, 127));
      const rotSinErr = Math.abs(sinQ - Math.min(rotRef.sin * 128, 127));
      const rotBusy = rotation.trace.filter((r) => r.busy === 1).length;

      const vector = E.runCordicPipeline({ kind: "vector", xin: vectorX, yin: vectorY });
      const vecRef = E.vectorReference(vectorX, vectorY);
      const mag = E.outputs(vector.chip, 0).uoOut;
      const ang = (E.outputs(vector.chip, 4).uoOut << 24) >> 24;
      const vecMagErr = Math.abs(mag - vecRef.mag);
      let vecAngErr = Math.abs(ang - vecRef.angleBam);
      vecAngErr = Math.min(vecAngErr, 256 - vecAngErr);
      const vecBusy = vector.trace.filter((r) => r.busy === 1).length;

      const macChip = E.createChip();
      E.resetSequence(macChip, 2);
      const MAC = E.OP.MAC << 6;
      judgePulseChip(macChip, MAC, 2);
      for (let i = 0; i < 3; i++) judgePulseChip(macChip, MAC | 7, 8);

      const crcChip = E.createChip();
      E.resetSequence(crcChip, 2);
      const PRN = E.OP.PRNG << 6;
      judgePulseChip(crcChip, PRN, 6);
      for (let i = 0; i < 64; i++) judgePulseChip(crcChip, PRN | i, 2);

      const checks = [
        rotBusy === 8 && rotCosErr <= 1.8 && rotSinErr <= 1.5,
        vecBusy === 8 && vecMagErr <= 1.1 && vecAngErr <= 1.2,
        macChip.acc === 63 && macChip.macSat === 0,
        crcChip.crc === 0x8e,
      ];
      const passed = checks.filter(Boolean).length;
      return {
        angle,
        vectorX,
        vectorY,
        rotation: { cosQ, sinQ, rotCosErr, rotSinErr, busy: rotBusy },
        vector: { mag, ang, vecMagErr, vecAngErr, busy: vecBusy, reference: vecRef },
        mac: { acc: macChip.acc, saturated: macChip.macSat === 1 },
        crc: { value: crcChip.crc },
        passed,
        total: checks.length,
        pass: passed === checks.length,
      };
    }

    function buildJudgePlaybackQueue() {
      const q = [{ rst: 0, ui: 0, uio: 0 }, { rst: 0 }, { rst: 0 }, { rst: 1 }];
      const pulse = (ui, uio) => {
        q.push({ ui, uio: uio & ~1 }, { ui, uio: uio | 1 }, { ui, uio: uio & ~1 });
      };
      const hold = (n, ui, uio) => {
        for (let i = 0; i < n; i++) q.push({ ui, uio });
      };
      const rotUi = (E.OP.ROTATE << 6) | 11;
      const vecXUi = (E.OP.VECTOR << 6) | 12;
      const vecYUi = (E.OP.VECTOR << 6) | 9;
      const macUi = (E.OP.MAC << 6) | 7;
      const prnUi = E.OP.PRNG << 6;
      pulse(rotUi, 0);
      hold(8, rotUi, 0);
      hold(2, rotUi, 4);
      pulse(vecXUi, 0);
      pulse(vecYUi, 2);
      hold(8, vecYUi, 2);
      hold(2, vecYUi, 6);
      pulse(E.OP.MAC << 6, 2);
      for (let i = 0; i < 3; i++) pulse(macUi, 8);
      pulse(prnUi, 6);
      for (let i = 0; i < 64; i++) pulse(prnUi | i, 2);
      return q;
    }

    function renderJudgeDemoProof(result, queuedClocks) {
      const r = result.rotation;
      const v = result.vector;
      const rotErr = Math.max(r.rotCosErr, r.rotSinErr);
      const crcHex = "0x" + result.crc.value.toString(16).toUpperCase().padStart(2, "0");
      text("judge-status", `${result.pass ? "PASS" : "CHECK FAILED"}. engine.js computed ${result.passed}/${result.total} proofs; the workbench is replaying the same pin stimulus for ${queuedClocks} clocks.`);
      text("judge-rotation", `+30.9 deg: cos ${r.cosQ}/128, sin ${r.sinQ}/128, ${r.busy} busy clk, max residual ${rotErr.toFixed(2)} LSB`);
      text("judge-vector", `(12, 9): length x1.6467 = ${v.mag}, angle ${v.ang} counts (${(v.ang * 1.40625).toFixed(1)} deg), errors ${v.vecMagErr.toFixed(2)}/${v.vecAngErr.toFixed(2)} counts`);
      text("judge-mac", `three gain-3 accumulates of operand 7 produce acc ${result.mac.acc}, saturation flag ${result.mac.saturated ? 1 : 0}`);
      text("judge-crc", `bytes 0..63 through the pin path produce ${crcHex}`);
      const verdict = $("judge-verdict");
      if (verdict) {
        verdict.textContent = `Verdict: ${result.pass ? "PASS" : "FAIL"}, ${result.passed}/${result.total} real engine checks meet the measured hardware bounds`;
        verdict.setAttribute("class", `judge-verdict ${result.pass ? "pass" : "fail"}`);
      }
    }

    function runJudgeDemo() {
      text("judge-status", "Running the real cycle engine and queueing the pin-level playback.");
      const result = runJudgeEngineProof();
      S.judgeDemo = result;
      S.running = false;
      const speedControl = $("speed");
      if (speedControl) {
        speedControl.value = "8";
        text("speed-out", "8 Hz");
      }
      S.queue = buildJudgePlaybackQueue();
      renderJudgeDemoProof(result, S.queue.length);
      scheduleTick();
    }

    // ---------- render and wiring ----------
    function renderAll() {
      renderOutputs();
      renderCircle();
      drawWave();
      renderPinout();
      decodeText();
    }

    // ---------- quantization and verification lab ----------
    const labApi = L && typeof L.createLab === "function" ? L.createLab(E) : null;
    const lab = { a: 11, x: 12, y: 9, r: 15, s: 0, data: null, brief: null, conv: null };

    const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const milli = (m) => (m / 1000).toFixed(2);

    function labSnapshot() {
      return { angle: lab.a, vectorX: lab.x, vectorY: lab.y, radius: lab.r, stage: lab.s };
    }

    function holdN(n) {
      return Array.from({ length: n }, () => ({}));
    }

    function setPins(ui, uio) {
      S.ui = ui & 0xff;
      S.uio = uio & 0x0f;
      syncSwitches();
      describePins();
      renderOutputs();
      renderPinout();
    }

    function loadRotation(a) {
      setPins((E.OP.ROTATE << 6) | (a & 0x3f), 0);
      enqueue([{ uio: 1 }, { uio: 0 }].concat(holdN(11)));
    }

    function loadVector(x, y) {
      setPins((E.OP.VECTOR << 6) | (x & 0x3f), 0);
      enqueue([{ uio: 1 }, { uio: 0 },
        { ui: (E.OP.VECTOR << 6) | (y & 0x3f), uio: 2 }, { uio: 3 }, { uio: 2 },
      ].concat(holdN(10), [{ uio: 6 }]));
    }

    function loadMacDemo() {
      const ui = (E.OP.MAC << 6) | 7;
      setPins(ui, 8);
      const q = [{ ui, uio: 10 }, { uio: 11 }, { uio: 10 }];
      for (let i = 0; i < 3; i++) q.push({ uio: 9 }, { uio: 8 });
      enqueue(q.concat(holdN(2)));
    }

    function loadPrngDemo() {
      setPins((E.OP.PRNG << 6) | 1, 0);
      enqueue([{ uio: 1 }, { uio: 0 }].concat(holdN(24)));
    }

    function loadOpcodeDemo(op) {
      if (op === 0) loadRotation(lab.a);
      else if (op === 1) loadVector(lab.x, lab.y);
      else if (op === 2) loadMacDemo();
      else loadPrngDemo();
      text("lab-op-status", `Loaded opcode ${op.toString(2).padStart(2, "0")} into the workbench. The clock runs it above.`);
    }

    function bindLabTargets(rootEl, attr, fn) {
      if (!rootEl || !rootEl.children) return;
      Array.prototype.forEach.call(rootEl.children, (el) => {
        if (!el.getAttribute) return;
        const v = el.getAttribute(attr);
        if (v === null || v === undefined) return;
        const go = () => fn(Number.isNaN(Number(v)) ? v : Number(v));
        el.addEventListener("click", go);
        el.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); }
        });
      });
    }

    function renderOpsRows() {
      const tb = $("lab-op-rows");
      if (!tb || !lab.data) return;
      const errText = (r) => {
        if (r.op === 0) return `cos ${milli(r.worstCosMilliLsb)} LSB, sin ${milli(r.worstSinMilliLsb)} LSB`;
        if (r.op === 1) return `length ${milli(r.worstMagMilli)} counts, angle ${milli(r.worstAngMilli)} counts`;
        if (r.op === 2) return "exact, clamps at -128 and +127";
        return `${r.lfsrUnique}/255 states, CRC ${r.crcKat}, BIST ${r.bist}`;
      };
      tb.innerHTML = lab.data.opcodes.map((r) =>
        `<tr class="lab-op" data-op="${r.op}" tabindex="0" role="button" aria-label="load opcode ${r.opcode}, ${esc(r.name)}, into the workbench"><th scope="row"><code>${r.opcode}</code></th><td>${esc(r.name)}</td><td class="num">${r.latencyCycles} clk</td><td>${esc(errText(r))}</td><td>${esc(r.detail)}</td><td><span class="lab-verdict ${r.pass ? "lab-pass" : "lab-fail"}">${r.pass ? "PASS" : "FAIL"}</span></td></tr>`
      ).join("");
      bindLabTargets(tb, "data-op", (op) => loadOpcodeDemo(op));
    }

    function labConv() {
      if (!lab.conv || lab.conv.x !== lab.x || lab.conv.y !== lab.y) {
        lab.conv = labApi.stageConvergence(lab.x, lab.y);
      }
      return lab.conv;
    }

    function renderRotChart() {
      const svg = $("lab-rot-svg");
      if (!svg || !lab.data) return;
      const p = lab.data.rotation;
      const W = 480, H = 320, padL = 36, padR = 12, padT = 16, padB = 34;
      const yMax = 2.4;
      const X = (a) => padL + ((a + 32) / 64) * (W - padL - padR);
      const Y = (e) => padT + ((yMax - e) / (2 * yMax)) * (H - padT - padB);
      let g = "";
      for (const e of [-2, -1, 0, 1, 2]) {
        const y = Y(e).toFixed(1);
        g += `<line class="${e === 0 ? "lc-zero" : "lc-grid"}" x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}"/>` +
          `<text class="lc-txt" x="${padL - 5}" y="${Number(y) + 3}" text-anchor="end">${e > 0 ? "+" + e : e}</text>`;
      }
      for (const a of [-32, -16, 0, 16, 31]) {
        const x = X(a).toFixed(1);
        g += `<line class="lc-grid" x1="${x}" y1="${padT}" x2="${x}" y2="${H - padB}"/>` +
          `<text class="lc-txt" x="${x}" y="${H - padB + 14}" text-anchor="middle">${a}</text>`;
      }
      g += `<text class="lc-txt" x="${W - padR}" y="${H - padB + 14}" text-anchor="end">angle, pi/64 units</text>`;
      g += `<text class="lc-txt" x="${padL}" y="${padT - 4}">residual, LSB</text>`;
      const pts = (key) => p.angles.map((t) => X(t.angle).toFixed(1) + "," + Y(t[key] / 1000).toFixed(1)).join(" ");
      g += `<polyline class="lc-cos" points="${pts("cosErrMilli")}"/>`;
      g += `<polyline class="lc-sin" points="${pts("sinErrMilli")}"/>`;
      const worst = (a, ser, v) => {
        const lx = Math.min(Math.max(X(a) + 8, padL + 4), W - padR - 118);
        const ly = Y(v) - 8 > padT + 10 ? Y(v) - 8 : Y(v) + 16;
        return `<text class="lc-label" x="${lx.toFixed(1)}" y="${ly.toFixed(1)}">worst ${ser} ${v.toFixed(2)} LSB at ${a}</text>`;
      };
      const wa = p.angles.find((t) => t.angle === p.worstCosAngle);
      const wb = p.angles.find((t) => t.angle === p.worstSinAngle);
      g += worst(p.worstCosAngle, "cos", wa.cosErrMilli / 1000);
      g += worst(p.worstSinAngle, "sin", wb.sinErrMilli / 1000);
      const colW = (W - padL - padR) / 64;
      for (const t of p.angles) {
        const cx = X(t.angle).toFixed(1);
        const cv = t.cosErrMilli / 1000;
        const sv = t.sinErrMilli / 1000;
        const sel = t.angle === lab.a;
        const cw = t.angle === p.worstCosAngle ? " worst" : "";
        const sw2 = t.angle === p.worstSinAngle ? " worst" : "";
        g += `<g class="lab-mk${sel ? " sel" : ""}" data-angle="${t.angle}" tabindex="0" role="button" aria-label="angle ${t.angle}: cos residual ${cv.toFixed(2)} LSB, sin residual ${sv.toFixed(2)} LSB">` +
          `<rect class="lab-hit" x="${(X(t.angle) - colW / 2).toFixed(1)}" y="${padT}" width="${colW.toFixed(1)}" height="${H - padT - padB}"/>` +
          `<circle class="lab-dot dot-cos${cw}" cx="${cx}" cy="${Y(cv).toFixed(1)}" r="3"/>` +
          `<circle class="lab-dot dot-sin${sw2}" cx="${cx}" cy="${Y(sv).toFixed(1)}" r="3"/></g>`;
      }
      svg.innerHTML = g;
      bindLabTargets(svg, "data-angle", (a) => selectLabAngle(a));
      const st = $("lab-rot-status");
      if (st) {
        const t = p.angles.find((q) => q.angle === lab.a);
        st.textContent = `Angle ${lab.a} (${(lab.a * 180 / 64).toFixed(1)} degrees): cos residual ${milli(t.cosErrMilli)} LSB, sin residual ${milli(t.sinErrMilli)} LSB. Worst: cos ${milli(p.worstCosMilliLsb)} at ${p.worstCosAngle}, sin ${milli(p.worstSinMilliLsb)} at ${p.worstSinAngle}.`;
      }
    }

    function renderRadChart() {
      const svg = $("lab-rad-svg");
      if (!svg || !lab.data) return;
      const sw = lab.data.radius;
      const W = 480, H = 320, padL = 36, padR = 12, padT = 16, padB = 34;
      let yMin = -0.5;
      let yMax = 2;
      for (const p of sw.points) {
        yMin = Math.min(yMin, p.magErrMilli / 1000);
        yMax = Math.max(yMax, p.angErrMilli / 1000 * 1.1, p.magErrMilli / 1000);
      }
      const X = (r) => padL + ((r - sw.rMin) / (sw.rMax - sw.rMin)) * (W - padL - padR);
      const Y = (e) => padT + ((yMax - e) / (yMax - yMin)) * (H - padT - padB);
      const yTicks = [];
      for (let e = Math.ceil(yMin); e <= Math.floor(yMax); e++) yTicks.push(e);
      let g = "";
      for (const e of yTicks) {
        const y = Y(e).toFixed(1);
        g += `<line class="${e === 0 ? "lc-zero" : "lc-grid"}" x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}"/>` +
          `<text class="lc-txt" x="${padL - 5}" y="${Number(y) + 3}" text-anchor="end">${e}</text>`;
      }
      for (let r = Math.ceil(sw.rMin / 5) * 5; r <= sw.rMax; r += 5) {
        const x = X(r).toFixed(1);
        g += `<line class="lc-grid" x1="${x}" y1="${padT}" x2="${x}" y2="${H - padB}"/>` +
          `<text class="lc-txt" x="${x}" y="${H - padB + 14}" text-anchor="middle">${r}</text>`;
      }
      g += `<text class="lc-txt" x="${W - padR}" y="${H - padB + 14}" text-anchor="end">input radius</text>`;
      g += `<text class="lc-txt" x="${padL}" y="${padT - 4}">error, counts</text>`;
      const pts = (key) => sw.points.map((p) => X(p.r).toFixed(1) + "," + Y(p[key] / 1000).toFixed(1)).join(" ");
      g += `<polyline class="lc-cos" points="${pts("magErrMilli")}"/>`;
      g += `<polyline class="lc-sin" points="${pts("angErrMilli")}"/>`;
      const wp = sw.points.find((p) => p.r === sw.worstAngR);
      if (wp) {
        const v = wp.angErrMilli / 1000;
        const lx = Math.min(Math.max(X(wp.r) + 8, padL + 4), W - padR - 128);
        const ly = Y(v) - 8 > padT + 10 ? Y(v) - 8 : Y(v) + 16;
        g += `<text class="lc-label" x="${lx.toFixed(1)}" y="${ly.toFixed(1)}">worst angle ${v.toFixed(2)} at r=${wp.r}</text>`;
      }
      const colW = (W - padL - padR) / (sw.rMax - sw.rMin + 1);
      sw.points.forEach((p, i) => {
        const cx = X(p.r).toFixed(1);
        const mv = p.magErrMilli / 1000;
        const av = p.angErrMilli / 1000;
        const sel = p.r === lab.r;
        const w = p.r === sw.worstAngR || p.r === sw.worstMagR;
        g += `<g class="lab-mk${sel ? " sel" : ""}" data-radius="${i}" tabindex="0" role="button" aria-label="radius ${p.r}, vector (${p.x}, ${p.y}): length error ${mv.toFixed(2)} counts, angle error ${av.toFixed(2)} counts">` +
          `<rect class="lab-hit" x="${(X(p.r) - colW / 2).toFixed(1)}" y="${padT}" width="${colW.toFixed(1)}" height="${H - padT - padB}"/>` +
          `<circle class="lab-dot dot-mag${w ? " worst" : ""}" cx="${cx}" cy="${Y(mv).toFixed(1)}" r="3"/>` +
          `<circle class="lab-dot dot-ang${w ? " worst" : ""}" cx="${cx}" cy="${Y(av).toFixed(1)}" r="3"/></g>`;
      });
      svg.innerHTML = g;
      bindLabTargets(svg, "data-radius", (i) => selectLabRadius(i));
      const st = $("lab-rad-status");
      if (st) {
        const p = sw.points.find((q) => q.r === lab.r);
        st.textContent = `Radius ${lab.r}, vector (${p.x}, ${p.y}): length error ${milli(p.magErrMilli)} counts, angle error ${milli(p.angErrMilli)} counts.`;
      }
    }

    function renderConvChart() {
      const svg = $("lab-conv-svg");
      if (!svg || !labApi) return;
      const conv = labConv();
      const W = 480, H = 320, padL = 44, padR = 12, padT = 16, padB = 34;
      const yMax = Math.max(4, conv.stages[0] ? conv.stages[0].resY * 1.1 : 4);
      const X = (s) => padL + ((s + 0.5) / 8) * (W - padL - padR);
      const Y = (v) => padT + (1 - v / yMax) * (H - padT - padB);
      let g = `<line class="lc-zero" x1="${padL}" y1="${Y(0)}" x2="${W - padR}" y2="${Y(0)}"/>`;
      const step = yMax > 200 ? 100 : yMax > 60 ? 25 : yMax > 20 ? 10 : 5;
      for (let v = 0; v <= yMax; v += step) {
        const y = Y(v).toFixed(1);
        g += `<line class="${v === 0 ? "lc-zero" : "lc-grid"}" x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}"/>` +
          `<text class="lc-txt" x="${padL - 5}" y="${Number(y) + 3}" text-anchor="end">${v}</text>`;
      }
      for (const st2 of conv.stages) {
        const x = X(st2.stage).toFixed(1);
        const y = Y(st2.resY).toFixed(1);
        const bw = ((W - padL - padR) / 8 * 0.5).toFixed(1);
        g += `<rect class="lc-bar" x="${(X(st2.stage) - (W - padL - padR) / 16).toFixed(1)}" y="${y}" width="${bw}" height="${(Y(0) - Number(y)).toFixed(1)}"/>`;
        g += `<text class="lc-txt" x="${x}" y="${H - padB + 14}" text-anchor="middle">${st2.stage}</text>`;
        const sel = st2.stage === lab.s;
        g += `<g class="lab-mk${sel ? " sel" : ""}" data-stage="${st2.stage}" tabindex="0" role="button" aria-label="stage ${st2.stage}, y residual ${st2.resY}, direction ${st2.d > 0 ? "plus" : "minus"}"><rect class="lab-hit" x="${(X(st2.stage) - (W - padL - padR) / 16).toFixed(1)}" y="${padT}" width="${bw}" height="${H - padT - padB}"/><circle class="lab-dot" cx="${x}" cy="${y}" r="3.4"/></g>`;
      }
      g += `<text class="lc-txt" x="${W - padR}" y="${H - padB + 14}" text-anchor="end">stage</text>`;
      g += `<text class="lc-txt" x="${padL}" y="${padT - 4}">|y| residual</text>`;
      const f = conv.stages[lab.s] || conv.stages[0];
      g += `<text class="lc-label" x="${(X(lab.s) + 10 > W - padR - 150 ? X(lab.s) - 150 : X(lab.s) + 10).toFixed(1)}" y="${(Y(f.resY) - 10 < padT + 8 ? Y(f.resY) + 18 : Y(f.resY) - 10).toFixed(1)}">stage ${lab.s}: d=${f.d > 0 ? "+" : "-"}, |y| ${f.resY}</text>`;
      svg.innerHTML = g;
      bindLabTargets(svg, "data-stage", (s) => selectLabStage(s));
      const st = $("lab-conv-status");
      if (st) {
        st.textContent = `Vector (${lab.x}, ${lab.y}): after stage ${f.stage} the y residual is ${f.resY} counts, z holds ${f.z}. Final |y| residual ${conv.resYFinal}.`;
      }
    }

    function renderLabDigest() {
      if (!labApi) return;
      try {
        lab.brief = labApi.buildAuditBrief(labSnapshot());
      } catch (e) {
        lab.brief = null;
      }
      text("lab-digest", lab.brief ? "sha256 " + lab.brief.auditDigest : "sha256 unavailable");
    }

    function renderLab() {
      const section = $("lab");
      if (!labApi) {
        if (section) section.hidden = true;
        return;
      }
      if (!section) return;
      if (!lab.data) lab.data = labApi.buildLabData();
      renderOpsRows();
      renderRotChart();
      renderRadChart();
      renderConvChart();
      renderLabDigest();
    }

    function selectLabAngle(a) {
      lab.a = a;
      loadRotation(a);
      renderRotChart();
      renderLabDigest();
      syncLabHash();
    }

    function selectLabRadius(i) {
      const p = lab.data && lab.data.radius.points[i];
      if (!p) return;
      lab.r = p.r;
      lab.x = p.x;
      lab.y = p.y;
      lab.conv = null;
      loadVector(p.x, p.y);
      renderRadChart();
      renderConvChart();
      renderLabDigest();
      syncLabHash();
    }

    function selectLabStage(s) {
      lab.s = s;
      renderConvChart();
      renderLabDigest();
      syncLabHash();
    }

    function downloadText(filename, txt, mime) {
      try {
        if (!doc.createElement || typeof win.Blob !== "function" || !win.URL || !win.URL.createObjectURL) return false;
        const a = doc.createElement("a");
        a.href = win.URL.createObjectURL(new win.Blob([txt], { type: mime || "text/plain" }));
        a.download = filename;
        const host = doc.body || doc.documentElement;
        if (!host || !host.appendChild) return false;
        host.appendChild(a);
        a.click();
        if (a.remove) a.remove();
        if (win.URL.revokeObjectURL) win.setTimeout(() => win.URL.revokeObjectURL(a.href), 1000);
        return true;
      } catch (e) {
        return false;
      }
    }

    function showLabExport(kind) {
      if (!lab.brief) return;
      const map = { json: "exportJsonBrief", csv: "exportCsvBrief", md: "exportMarkdownBrief" };
      const name = map[kind];
      if (!name) return;
      const txt = labApi[name](lab.brief);
      const pre = $("lab-preview");
      if (pre) pre.textContent = txt;
      const ext = kind === "md" ? "md" : kind;
      downloadText(`cordic-alu-verification-brief.${ext}`, txt, kind === "json" ? "application/json" : "text/plain");
    }

    function runLabVerify() {
      const st = $("lab-verify-status");
      if (!lab.brief) { if (st) st.textContent = "No brief built yet."; return; }
      const r = labApi.verifyAuditBrief(lab.brief);
      st.textContent = `sha256 ${lab.brief.auditDigest.slice(0, 20)}... verifies ${r.ok ? "clean" : "FAILED (" + r.reason + ")"}.`;
    }

    function runLabTamper() {
      const st = $("lab-verify-status");
      if (!lab.brief) { if (st) st.textContent = "No brief built yet."; return; }
      const bad = labApi.verifyAuditBrief(labApi.tamperAuditBrief(lab.brief));
      st.textContent = `Mutated copy (plus one LSB on the worst cosine residual): ${bad.ok ? "NOT DETECTED" : "TAMPER DETECTED (" + bad.reason + ")"}.`;
    }

    function shareLabLink() {
      const st = $("lab-verify-status");
      const h = labApi.encodeBookmarkHash({ v: 1, a: lab.a, x: lab.x, y: lab.y, r: lab.r, s: lab.s });
      if (!h) { if (st) st.textContent = "Share link unavailable in this state."; return; }
      const loc = win.location;
      const base = loc && loc.href ? String(loc.href).split("#")[0] : "";
      if (loc) { try { loc.hash = h; } catch (e) { void e; } }
      const pre = $("lab-preview");
      if (pre) pre.textContent = base + h;
      if (st) st.textContent = "Bookmark hash encodes the angle, vector, radius and stage selections.";
      try {
        if (win.navigator && win.navigator.clipboard && win.navigator.clipboard.writeText) {
          win.navigator.clipboard.writeText(base + h);
        }
      } catch (e) { void e; }
    }

    function runLabSelfTests() {
      const sum = $("lab-st-summary");
      const list = $("lab-st-list");
      if (!labApi) return;
      if (sum) { sum.textContent = "running"; sum.setAttribute("class", "lab-st-summary"); }
      let res;
      try {
        res = labApi.runLabSelfTests();
      } catch (e) {
        res = { total: 0, passed: 0, ok: false, results: [] };
      }
      if (sum) {
        sum.textContent = `${res.passed}/${res.total} passing`;
        sum.setAttribute("class", "lab-st-summary " + (res.ok ? "pass" : "fail"));
      }
      if (list) {
        list.innerHTML = res.results.map((r) =>
          `<li class="${r.ok ? "" : "fail"}"><span class="lab-st-id">${esc(r.id)}</span> ${esc(r.name)}<span class="lab-st-detail">${esc(r.detail)}</span></li>`
        ).join("");
      }
    }

    function syncLabHash() {
      if (!labApi) return;
      const h = labApi.encodeBookmarkHash({ v: 1, a: lab.a, x: lab.x, y: lab.y, r: lab.r, s: lab.s });
      if (!h) return;
      try {
        if (win.history && win.history.replaceState) {
          win.history.replaceState(null, "", h);
        } else if (win.location) {
          win.location.hash = h;
        }
      } catch (e) {
        try { if (win.location) win.location.hash = h; } catch (e2) { void e2; }
      }
    }

    function restoreLabFromHash() {
      const loc = win.location;
      if (!labApi || !loc || typeof loc.hash !== "string" || loc.hash.indexOf("clab=") < 0) return false;
      const d = labApi.decodeBookmarkHash(loc.hash);
      if (!d.ok || !d.state) return false;
      lab.a = d.state.a;
      lab.x = d.state.x;
      lab.y = d.state.y;
      lab.r = d.state.r;
      lab.s = d.state.s;
      lab.conv = null;
      return true;
    }

    function initLab() {
      const section = $("lab");
      if (!labApi) {
        if (section) section.hidden = true;
        return;
      }
      if (!section) return;
      restoreLabFromHash();
      on("lab-btn-json", () => showLabExport("json"));
      on("lab-btn-csv", () => showLabExport("csv"));
      on("lab-btn-md", () => showLabExport("md"));
      on("lab-btn-share", shareLabLink);
      on("lab-btn-verify", runLabVerify);
      on("lab-btn-tamper", runLabTamper);
      on("lab-btn-selftest", runLabSelfTests);
      renderLab();
      S.lab = lab;
    }

    Array.prototype.forEach.call(doc.querySelectorAll(".dip[data-bus]"), (el) => {
      el.addEventListener("click", () => toggleBit(el.getAttribute("data-bus"), Number(el.getAttribute("data-bit"))));
    });
    const rstDip = $("dip-rstn");
    if (rstDip) rstDip.addEventListener("click", () => { S.rstN ^= 1; syncSwitches(); renderOutputs(); });
    const on = (id, fn) => { const el = $(id); if (el) el.addEventListener("click", fn); };
    on("btn-step", () => { clockOnce(); });
    on("btn-judge-demo", runJudgeDemo);
    on("btn-run", () => { S.running = !S.running; scheduleTick(); });
    on("btn-start", () => {
      const base = S.uio & ~1;
      enqueue([{ uio: base | 1 }, { uio: base }]);
    });
    on("btn-reset", () => { S.queue = []; enqueue([{ rst: 0 }, { rst: 0 }, { rst: 1 }]); });
    const speed = $("speed");
    if (speed) speed.addEventListener("input", () => { text("speed-out", `${speed.value} Hz`); scheduleTick(); });
    Array.prototype.forEach.call(doc.querySelectorAll("[data-preset]"), (el) => {
      el.addEventListener("click", () => runPreset(el.getAttribute("data-preset")));
    });
    on("btn-vcd", () => {
      const a = $("btn-vcd");
      if (!a || !win.Blob || !win.URL || !win.URL.createObjectURL) return;
      const vcd = E.generateVcdWaveform(S.history);
      const url = win.URL.createObjectURL(new win.Blob([vcd], { type: "text/plain" }));
      a.setAttribute("href", url);
      if (win.URL.revokeObjectURL) win.setTimeout(() => win.URL.revokeObjectURL(url), 1000);
    });

    if (win.addEventListener) win.addEventListener("resize", () => drawWave());
    buildPinout();
    buildFloorplan();
    syncSwitches();
    describePins();
    renderAll();
    S.rstN = 0;
    clockOnce();
    clockOnce();
    S.rstN = 1;
    for (let i = 0; i < 6; i++) clockOnce();
    syncSwitches();
    S.cycles = S.chip.cycle;
    renderAll();
    startHero();
    fillAccuracy();
    initLab();

    return S;
  }

  return { init };
});
