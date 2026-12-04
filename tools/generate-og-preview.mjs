#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const chrome = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const out = join(root, 'docs', 'og-preview.png');
const width = 1200;
const height = 630;

if (!existsSync(chrome)) {
  throw new Error(`Chrome missing at ${chrome}`);
}

const font64 = (file) => readFileSync(join(root, 'fonts', file)).toString('base64');
const fonts = {
  display: font64('space-grotesk.woff2'),
  prose: font64('plus-jakarta-sans.woff2'),
  mono: font64('jetbrains-mono.woff2')
};

const vectors = [
  ['1.00', '0.00', '#8b8577', '0.55'],
  ['0.89', '0.45', '#0284C7', '0.62'],
  ['0.78', '0.63', '#0284C7', '0.72'],
  ['0.71', '0.71', '#D97706', '0.9'],
  ['0.66', '0.75', '#0284C7', '0.68'],
  ['0.63', '0.78', '#0284C7', '0.58'],
  ['0.61', '0.79', '#15803D', '0.82']
];
const vectorLines = vectors.map(([x, y, color, opacity]) => (
  `<line x1="0" y1="0" x2="${x}" y2="${y}" stroke="${color}" stroke-width="0.018" opacity="${opacity}"/>`
)).join('\n        ');
const vectorDots = vectors.slice(1).map(([x, y, color]) => (
  `<circle cx="${x}" cy="${y}" r="0.025" fill="${color}"/>`
)).join('\n        ');

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
@font-face { font-family: "Space Grotesk"; src: url(data:font/woff2;base64,${fonts.display}) format("woff2"); font-weight: 500 700; }
@font-face { font-family: "Plus Jakarta Sans"; src: url(data:font/woff2;base64,${fonts.prose}) format("woff2"); font-weight: 400 600; }
@font-face { font-family: "JetBrains Mono"; src: url(data:font/woff2;base64,${fonts.mono}) format("woff2"); font-weight: 400 600; }
* { box-sizing: border-box; }
html, body { margin: 0; width: 1200px; height: 630px; overflow: hidden; }
body {
  background-color: #f6f4ee;
  background-image: linear-gradient(rgba(19,22,24,0.055) 1px, transparent 1px), linear-gradient(90deg, rgba(19,22,24,0.055) 1px, transparent 1px);
  background-size: 32px 32px;
  color: #131618;
  font-family: "Plus Jakarta Sans", Arial, sans-serif;
}
.card { position: relative; display: grid; grid-template-columns: 610px 1fr; gap: 34px; width: 1200px; height: 630px; padding: 48px 54px 42px 62px; }
.card::before { content: ""; position: absolute; left: 0; top: 0; width: 1200px; height: 12px; background: linear-gradient(90deg, #0284c7 0 43%, #d97706 43% 72%, #15803d 72% 100%); }
.copy { display: flex; flex-direction: column; justify-content: space-between; min-width: 0; }
h1 { margin: 30px 0 0; font-family: "Space Grotesk", Arial, sans-serif; font-size: 71px; line-height: 0.98; letter-spacing: -2.2px; font-weight: 700; max-width: 590px; }
.proofs { display: grid; grid-template-columns: repeat(3, 1fr); border-top: 2px solid #131618; margin-bottom: 6px; }
.proofs div { min-width: 0; padding: 17px 14px 0 0; border-right: 1px solid rgba(19,22,24,0.22); }
.proofs div + div { padding-left: 14px; }
.proofs div:last-child { border-right: 0; }
.proofs strong { display: block; font-family: "JetBrains Mono", monospace; font-size: 31px; line-height: 1; color: #026a9e; }
.proofs span { display: block; margin-top: 8px; color: rgba(19,22,24,0.72); font-size: 15px; line-height: 1.25; font-weight: 600; }
.diagram { position: relative; border: 2px solid #131618; background: rgba(234,230,220,0.76); padding: 18px; box-shadow: 10px 10px 0 rgba(2,132,199,0.12); }
.diagram svg { display: block; width: 100%; height: 438px; }
.module { position: absolute; left: 18px; right: 18px; bottom: 15px; display: flex; justify-content: space-between; align-items: center; border-top: 1px solid rgba(19,22,24,0.34); padding-top: 12px; font-family: "JetBrains Mono", monospace; font-size: 16px; color: #131618; }
.module b { color: #9a5b05; font-weight: 600; }
.axis-label { font-family: "JetBrains Mono", monospace; font-size: 0.085px; fill: rgba(19,22,24,0.68); }
.small-label { font-family: "JetBrains Mono", monospace; font-size: 0.072px; fill: #026a9e; }
</style>
</head>
<body>
<div class="card">
  <section class="copy" aria-label="CORDIC preview">
    <h1>CORDIC angles<br>from shifts<br>and adds.</h1>
    <div class="proofs" aria-label="Measured design facts">
      <div><strong>8</strong><span>clocks per result</span></div>
      <div><strong>0</strong><span>hardware multipliers</span></div>
      <div><strong>320,028</strong><span>cycles checked against Verilog</span></div>
    </div>
  </section>
  <section class="diagram" aria-label="Unit circle rotation diagram">
    <svg viewBox="-1.18 -1.18 2.36 2.36" role="img" aria-label="A vector rotating around the unit circle in CORDIC steps">
      <rect x="-1.18" y="-1.18" width="2.36" height="2.36" fill="none"/>
      <g stroke="rgba(19,22,24,0.12)" stroke-width="0.006">
        <line x1="-1.1" y1="-0.5" x2="1.1" y2="-0.5"/><line x1="-1.1" y1="0.5" x2="1.1" y2="0.5"/>
        <line x1="-0.5" y1="-1.1" x2="-0.5" y2="1.1"/><line x1="0.5" y1="-1.1" x2="0.5" y2="1.1"/>
      </g>
      <circle cx="0" cy="0" r="1" fill="rgba(2,132,199,0.045)" stroke="#131618" stroke-width="0.018"/>
      <line x1="-1.1" y1="0" x2="1.1" y2="0" stroke="#131618" stroke-width="0.012"/>
      <line x1="0" y1="-1.1" x2="0" y2="1.1" stroke="#131618" stroke-width="0.012"/>
      <path d="M 0.96 0.28 A 1 1 0 0 1 0.74 0.67" fill="none" stroke="#d97706" stroke-width="0.026" stroke-linecap="round"/>
      <path d="M 0.74 0.67 L 0.83 0.63 L 0.77 0.55 Z" fill="#d97706"/>
      ${vectorLines}
      ${vectorDots}
      <line x1="0" y1="0" x2="0.707" y2="0.707" stroke="#0284c7" stroke-width="0.038" stroke-linecap="round"/>
      <circle cx="0.707" cy="0.707" r="0.045" fill="#0284c7" stroke="#f6f4ee" stroke-width="0.014"/>
      <circle cx="0" cy="0" r="0.035" fill="#131618"/>
      <text x="1.0" y="0.14" class="axis-label">x</text>
      <text x="0.06" y="-1.0" class="axis-label">y</text>
      <text x="0.77" y="0.57" class="small-label">angle</text>
      <text x="-1.08" y="1.08" class="small-label">01100111</text>
    </svg>
    <div class="module"><span>tt_um_aariv_cordic_alu</span><b>GF180MCU</b></div>
  </section>
</div>
</body>
</html>
`;

const tmp = mkdtempSync(join(tmpdir(), 'ttgf-og-preview-'));
try {
  const htmlPath = join(tmp, 'preview.html');
  writeFileSync(htmlPath, html);
  const result = spawnSync(chrome, [
    '--headless=new',
    '--mute-audio',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--run-all-compositor-stages-before-draw',
    '--virtual-time-budget=1200',
    `--user-data-dir=${join(tmp, 'profile')}`,
    `--window-size=${width},${height}`,
    `--screenshot=${out}`,
    `file://${htmlPath}`
  ], { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`Chrome screenshot failed with exit ${result.status}: ${result.stderr || result.stdout}`);
  }
  const bytes = readFileSync(out);
  if (bytes.subarray(1, 4).toString('ascii') !== 'PNG') {
    throw new Error('screenshot output is not a PNG');
  }
  const actualWidth = bytes.readUInt32BE(16);
  const actualHeight = bytes.readUInt32BE(20);
  if (actualWidth !== width || actualHeight !== height) {
    throw new Error(`screenshot dimensions are ${actualWidth}x${actualHeight}, expected ${width}x${height}`);
  }
  console.log(`wrote docs/og-preview.png (${width}x${height}, ${bytes.length} bytes)`);
} finally {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
