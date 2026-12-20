# segue — Phase 2 decision engine

This folder is deliberately independent of Electron, Angular, audio decoding, and the existing Phase 0/1 proof-of-concepts. Its only job is to convert two tracks' cached analysis metadata into a deterministic transition plan.

## What it decides

- `crossfade` or `hard-cut`
- Incoming deck playback rate, constrained to an 8% tempo shift by default
- A 4–6 second gentle overlap, or a 2-, 4-, 8-, or 16-bar beat-matched overlap
- Whether to use estimated bar/phrase boundaries (assuming 4/4)

Key compatibility is evaluated on the Camelot wheel. In particular, `A minor` (8A) and `C major` (8B) are intentionally treated as compatible.

Reliable timing and sufficient pair fit enable tempo matching and phrase alignment.
Low or missing confidence, excessive stretching, or weaker fit instead produces a
short crossfade at the incoming track's original tempo, with phrase alignment off.
A large energy jump (over 0.55) combined with weak harmonic fit retains a cut.
The player checks decoded durations and grids, and can shorten its default plan to
a four-second native blend when a beat-matched plan cannot be scheduled.

## Run

Install the dev dependencies, then run:

```sh
npm test
npm run typecheck
```

## Phase 3 handoff

Pass `decideTransition(outgoingTrack, incomingTrack)` the normalized output of Phase 1. Phase 3 should use its `incomingPlaybackRate`, `overlapSeconds`, and `phraseAlignment` fields when scheduling the two existing Web Audio deck chains.

Beat-matched plans now include `overlapBars` (2, 4, 8, or 16) and derive
`overlapSeconds = overlapBars * 240 / outgoing.bpm`, assuming 4/4. Native-tempo
fallback plans have no bar count. Playback must supply the BPM actually heard
and check decoded audio, grid reliability, and available overlap before scheduling.
