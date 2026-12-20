# Prototype validation — 19 October 2026

- Desktop regression suite: **100 passed**, including 13 new section checks.
- Shared decision engine: **10 passed**; TypeScript check passed.
- Production Angular build and `git diff --check`: passed. Renderer hashes remain
  `main-QJGJV4K2.js` / `styles-2ZQXDRXD.css`; the prototype is not imported by the UI.
- Five actual files analyzed; ten ordered pairs, four clips each. All **40** MP3s
  verified as stereo 44.1 kHz, with encoded durations within 100 ms of the renderer's
  intended duration. Maximum pre-encoding sample peak was **0.6845**; no rendered
  sample required clipping. This is not a true-peak or listening-quality test.
- All five entries were reused on a second run without repeating Essentia or
  section analysis. Full source decoding still occurs in this offline harness.
- A real-file failure caused by rounding the first frame of a fractional-duration
  outro was fixed and covered by a regression check.

The first uncached run measured:

| File | Existing metadata analysis | Added section analysis | Combined gzip cache |
| --- | ---: | ---: | ---: |
| Titanium | 11,572 ms | 258 ms | 65,316 bytes |
| Wake Me Up | 9,301 ms | 188 ms | 67,790 bytes |
| Billie Jean | 10,972 ms | 213 ms | 72,031 bytes |
| One More Time | 12,801 ms | 197 ms | 75,113 bytes |
| Poker Face | 8,236 ms | 213 ms | 63,876 bytes |

The listening pack's diagnostics reflect its final cached rendering run. Ranking
took 22–85 ms per pair in that run. Timing varies with machine load.

At the time of this initial validation, no listening ratings had been collected.
The [first qualitative listening round](LISTENING-ROUND-1.md), received on
24 October 2026, now records preferences, failures and next experiments.
Seven of ten top-ranked candidates use
two seconds, two use four seconds, and one uses eight seconds; this concentration
requires listening feedback before any score tuning or live adoption. No claim
is made that these candidates sound better than the existing planner. Neither
genre coverage nor reliable semantic phrase recognition has been established.

The full reports are in the listening pack's `answer-key-and-diagnostics.json`.
Use its cue times and component metrics only after filling `listening-notes.csv`.
