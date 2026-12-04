# ttgf-cordic-alu - Devpost Submission

## Elevator pitch

`tt_um_aariv_cordic_alu` is a multiplier-free CORDIC and fixed-point ALU tile for Tiny Tapeout GF180MCU, paired with a browser workbench that simulates the Verilog cycle by cycle. Judges can flip the real input pins, run eight-clock rotations and vectoring operations, inspect waveforms, and export a digest-stamped verification brief.

## Links

- Live Demo: https://aariv.xyz/ttgf-cordic-alu/
- Repository: https://github.com/draarivpatel-ui/ttgf-cordic-alu

## 30-second judge demo script

| Time | Action | What judges should see |
| --- | --- | --- |
| 0:00-0:04 | Open the live demo and click **Run 30s Judge Demo** above the fold. | The live proof card fills immediately with real engine output: rotation cosine and sine, vectoring length and angle, MAC accumulator 63, CRC-8 0x8E, and a PASS verdict. The button also queues exactly 240 pin-level clocks, a 30 second playback at the scripted 8 Hz rate. |
| 0:04-0:06 | Watch the first playback phases in the workbench. | The input switches, logic analyzer, registers, unit circle and stage chips show the 30.9 degree rotation, then vectoring of `(12, 9)`, then three gain-3 MAC accumulates driven through the same START and MODE pins as the hardware. |
| 0:06-0:20 | Let the CRC-8 phase stream. | Bytes 0 through 63 are fed one at a time through the pin interface. The waveform and register panel update on every clock; no canned bitmap or hardcoded result is substituted for the engine. |
| 0:20-0:30 | Watch the final CRC bytes land, then close on the proof card. | The playback ends with CRC-8 0x8E, the published BIST signature, while the proof card retains the measured rotation and vectoring errors plus the 4/4 PASS verdict. Judges can then scroll to the verification lab for the digest, tamper demo and 26/26 self-tests. |

## Inspiration

CORDIC is a beautiful fit for tiny silicon because it replaces multipliers with shifts, adds, and a small angle table. The project started as a way to make that datapath tangible: not just a Verilog source file, but a chip-like workbench where every switch, clock edge, register, waveform, and output byte can be inspected.

## What it does

- Implements four operations selected by `ui_in[7:6]`: CORDIC rotation, CORDIC vectoring, a saturating accumulate with gain 1 or 3, and a Galois LFSR with CRC-8.
- Runs an eight-stage CORDIC engine with no hardware multipliers.
- Provides a browser workbench with input pin switches, reset, START, single-step and free-running clocks, a unit-circle visualization, register readouts, status flags, and logic-analyzer waveforms with VCD export.
- Includes a quantization and verification lab with measured error charts, a four-opcode comparator, canonical JSON, CSV and Markdown exports, a SHA-256 audit digest, a tamper demonstration, bookmarkable lab state, and deterministic in-page self-tests.
- Documents both verified results and explicit non-goals: no tapeout, no hardware run, no reviewed layout image, and no timing-limit claim.

## How we built it

The hardware is in `src/project.v` as a Tiny Tapeout GF180MCU tile. `engine.js` is a cycle-accurate JavaScript twin of the Verilog, and `test/replay.v` plus the co-simulation tests compare both sides after every clock edge. `app.js` wires the browser workbench directly to that twin. `cordic-lab.js` recomputes measured accuracy data, canonicalizes audit payloads, hashes them with a local SHA-256 implementation, exports verification briefs, validates bookmark fragments, and runs the deterministic self-test set. The page uses local assets only and carries a restrictive Content Security Policy with `connect-src 'none'`.

## Challenges

The main challenge was making the demo honest at two levels at once. The browser workbench had to be simple enough for a judge to operate in a minute, while the underlying model had to remain register-for-register faithful to the Verilog. Fixed-point meaning also had to stay visible: rotation angles are signed 6 bit values in units of pi/64, cosine and sine are Q1.7, vectoring length carries the CORDIC gain, and short vectors lose precision. The verification lab added a second challenge: exports needed canonical encoding, formula-safe CSV, hostile-input rejection, and a digest that changes when even one LSB is mutated.

## Accomplishments

- Verilog and the JavaScript twin were compared after every clock edge for 320,028 cycles over directed sweeps and randomized stimulus.
- Rotation, vectoring, MAC, LFSR, CRC, digest parity, bookmark decoding, and self-test behavior are covered by the repository test suite.
- The demo makes the datapath visible without hiding the fixed-point limitations.
- The Tiny Tapeout GDS workflow built the layout, precheck reported 0 DRC violations, and the gate-level test passed, while the documentation still states clearly that the design has not been taped out or run on hardware.
- The restrictive offline CSP, no-referrer policy, fail-closed bookmark codec, CSV formula escaping, and prototype-pollution rejection are all part of the implementation.

## What we learned

A good silicon demo is a measurement tool, not a marketing page. The most useful design decision was to make the browser run the same cycle model that the co-simulation checks, then display internal registers rather than only final outputs. CORDIC also reinforced how much numerical meaning lives in scaling: bit width, fractional bits, angle units, gain compensation, saturation, and quantization error are part of the user interface, not implementation trivia.

## What's next

- Review the layout image and timing reports before making any stronger silicon claim.
- Run the Verilog on an FPGA with physical switches and a logic analyzer, then compare captures with the browser VCD export.
- Add more directed corner-case vectors for small-magnitude vectoring inputs.
- Keep the page offline-first and expand accessibility checks around the waveform and charts.

## AI-assistance disclosure

This is an AI assisted reference design. AI assistance was used substantively for chip code, tests, documentation, and review. Because Hack Club ASIC does not allow AI written chip code or write ups, this is not an eligible Hack Club ASIC entry and nothing here has been submitted to that program. The design has not been taped out and has not been run on hardware.

## Local verification

Exact test command:

```bash
npm test
```

Useful local workflow:

```bash
npm test
python3 tools/synth_stats.py
cd test && make
```

`npm test` runs `node --test tests/*.test.js tests/*.test.mjs`; the co-simulation portions require Icarus Verilog. The Python command regenerates `docs/synth-stats.json`, and the `test` Makefile runs the cocotb suite.
