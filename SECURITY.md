# Security policy

## Reporting a vulnerability

Use the private GitHub Security Advisory form at [Report a vulnerability](https://github.com/draarivpatel-ui/ttgf-cordic-alu/security/advisories/new). Do not open a public issue, pull request or discussion with exploit details.

Never include a live secret, token, cookie, private key, victim hostname, customer data or personal data in a report. Use synthetic values and redacted transcripts.

## Supported versions

| Version | Status |
| --- | --- |
| latest `main` | Supported |

Security fixes are applied to the latest state of the default branch.

## Scope

This policy covers the static CORDIC and fixed-point ALU browser workbench, JavaScript cycle-accurate twin, Verilog source, co-simulation harness, generated documentation, test harnesses and project documentation.

In scope:

- A cross-site scripting or HTML injection path through simulation data, audit briefs, export data, bookmarked state, generated waveforms or viewer controls.
- A validation flaw that makes a corrupted JavaScript twin result, Verilog co-simulation result, audit digest or generated hardware artifact appear verified when it is not.
- A spreadsheet, JSON, Markdown or waveform export flaw that makes generated output execute a formula or script when opened.
- A co-simulation or test harness flaw that executes attacker-controlled code outside the documented test boundary.
- A browser persistence or share-link decoding flaw that corrupts another user's workbench state or executes attacker-controlled code.

Out of scope:

- Silicon manufacturing defects, physical attacks, modified probes or laboratory equipment misuse.
- Browser vulnerabilities, operating system compromise or physical access to the machine.
- Vulnerabilities in external Tiny Tapeout, FPGA, ASIC, browser or fabrication software that are not caused by this repository.
- The documented fact that the design is an educational reference tile rather than a certified cryptographic or safety-critical primitive.

## Coordinated disclosure

- Acknowledgment: within 3 business days.
- Initial triage: within 14 calendar days.
- Fix or mitigation target: within 90 calendar days for confirmed reports.
- Coordinated public disclosure: up to 90 days by default, adjusted by mutual agreement when exploitation or user risk requires a different date.
