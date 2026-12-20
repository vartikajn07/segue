# Section-aware transition prototype

An offline experiment on top of the existing Segue engine. It compares **local
outgoing and incoming material throughout an overlap**, retaining whole-track
metadata as supporting evidence. It makes no changes to the UI or default live
playback. Listen to the comparisons before deciding whether to integrate it.

## Run

Requirements: Node 22.13+ (or Node 24), installed desktop dependencies, and
`ffmpeg` on PATH with MP3 encoding support. Run from `segue-desktop`:

```sh
pnpm test:sections
pnpm prototype:sections --songs ../songs --pairs 10 --out ../test-results/section-search-v2
pnpm prototype:round2 --songs ../songs
pnpm prototype:evaluate --songs ../songs
```

Windows example from the extracted project's `segue-desktop` directory:

```bat
pnpm prototype:round2 --songs "C:\segue\songs"
```

The default output is `../test-results/section-prototype`. Use `--out PATH` to
choose another directory, `--cache PATH` to relocate the cache, or
`--analyze-only` to produce analysis without rendering comparisons. Audio files
are read from the selected directory, not recursively. Originals are not changed.
No models, audio or analysis are uploaded.
Existing completed listening rounds are protected against overwriting; select a
fresh `--out` directory when repeating an experiment.

`prototype:round2` builds 24 controlled clips for pairs 04/05/08/09 using the
first-round feedback and approximate user-supplied cue landmarks. It defaults to
`../test-results/section-round-2`. A compact first-round reference is bundled so
the source archive can reproduce these cases with the same song files. File and
analysis hashes must match; different editions require new cue references.
Read [ROUND-2.md](ROUND-2.md) for the experiment design and limitations.
After the second round, [UNSEEN-PAIRS.md](UNSEEN-PAIRS.md) describes the fixed-engine
comparison on new ordered pairs. It uses the same known tracks, not a new-genre
test. The separate [effect study](../effect-study/README.md) investigates the
screen recording and supplies controlled filter sounds without changing playback.

Each pair has the current planner's choice and up to three prototype choices,
concealed as A/B/C/D. Start with `LISTEN-FIRST.md` and `listening-notes.csv`.
Open `answer-key-and-diagnostics.json` only after rating. "None sound good" is
useful feedback. Keep volume fixed between versions.

## What is implemented

- `src/section-analysis.ts`: analyzes the first 45 and final 60 seconds, merging
  the regions for short tracks. Every 100 ms it measures stereo RMS, six spectral
  bands, spectral flatness, positive spectral change and an attack-density proxy.
  Changes suggest pauses, entrances, releases and changes in texture. These are
  acoustic events, not verified musical sections.
- `src/section-planner.ts`: searches combinations of ending position, starting
  position, duration, tempo treatment and gain curve. The outgoing **fade end**
  can land near a release; the search does not just align the fade start. Candidates
  are evaluated across the combined overlap for level dips/jumps, competing
  rhythmic activity, bass and sustained tonal content, texture mismatch, and
  removal of active remaining material. Whole-track BPM, key and confidence
  support tempo/harmonic decisions.
- Native-tempo search considers 2/4/6/8 seconds. When the existing decision engine
  permits tempo matching and both grids are reliable, it also considers
  2/4/8/16 bars. A BPM mismatch alone does not prevent an original-tempo overlap.
  Manual seconds/bars and disabled matching are supported by the prototype API.
- Equal-power smooth, delayed-entry and early-entry curves let the same musical
  sections be joined differently. The output includes three alternatives and
  engineering diagnostics; these are not new user-facing controls.
- Candidates obey current playback position, available analyzed audio and bounded
  music removal: at most 12 outgoing and 24 incoming playback seconds beyond
  existing audible-edge cues (the first round used 8 incoming seconds). Explicit
  caller limits still take precedence. They incur an additional penalty for skipping music.
  Combined gaps longer than 350 ms or covering more than 10% of the overlap are
  rejected. If no candidate fits, the caller gets an explicit empty result and
  should use the current playback fallback.
- Search retains edge anchors and a candidate from each quarter of the allowed
  interval before filling its 12-position budget by score. This prevents dense
  early boundaries from excluding all later events. `entryAlternatives` exposes
  up to three supported choices from later eight-second entry regions for
  exploration. These do not replace the score-ranked choices. Scores, skip costs
  and caution thresholds have not been tuned to force agreement with this sample.

## Performance and caching

Section features cover at most 105 seconds per track. The cache is gzip JSON,
keyed by audio contents plus analysis code and decode settings. It stores existing
metadata/beat timestamps/RMS cues alongside section features, not separated stems.
Changing the source audio or analysis implementation invalidates the entry.

On the five available tracks in this workspace, new section analysis took
188–258 ms per track; existing full-track Essentia analysis took 8.2–12.8 seconds.
The combined cache was 64–75 KB per track (decimal). A second run reused all five
entries with no repeated analysis. Candidate ranking took 25–70 ms per pair.
These are local measurements, not a device-independent performance promise.

The batch harness still decodes every file and retains buffers for all selected
tracks. It is a validation tool, not the intended library-loading architecture.
Production integration should run analysis in a worker, cache descriptors and keep
only the active/next decoded buffers. Keeping compact metadata is cheap; decoding
and analysis are the more expensive work. The current app bundle does not import
these modules, so this prototype adds no live runtime processing yet.

## Limits and interpretation

This prototype **does not recognize vocals, lyrics, choruses, beat drops, specific
instruments or true phrase completion**, and does not perform source separation.
Those can produce acoustic changes, but the algorithm cannot identify their
meaning. Spectral flatness is only a rough tonal-content proxy; a vocal clash can
still pass. Bars inherit the existing 4/4/downbeat assumptions and can drift on
variable-tempo music. Short FFT windows and 100 ms hops can miss fine transients;
spectral resolution varies with the input sample rate. The harness uses 44.1 kHz.

Scores are hand-weighted rankings, not calibrated quality probabilities. The
`caution` threshold (score below 75, active-ending risk above 0.5, or rhythmic
conflict above 0.35) is provisional. Do not expose it as a reliable warning until
listening results establish which failures it predicts. Search is bounded to
12 positions per role/duration, so the best possible transition may be omitted.
Long blends may be unavailable when they extend beyond the analyzed edge regions.

The offline renderer gets baseline timing from the unmodified live planner,
then renders both planners through a common path: equal-power gains, existing
level trim, midpoint bass handover and neutral EQ. Clips are 44.1 kHz stereo,
192 kbps MP3 with up to four seconds before/after the overlap. Pitch-preserving
tempo changes use FFmpeg `atempo`, not live SoundTouch. The live master compressor
and saved EQ are not reproduced. This isolates placement/shape comparison; it is
not an end-to-end recording of Electron playback. Signal diagnostics measure
pre-encoding sample peaks/RMS, not true peaks or subjective quality.

## Validation and next decision

Eighteen focused checks cover spectral boundaries, stereo cancellation, bounded
analysis, pauses, gain curves, combined gaps, rhythmic competition, active endings,
rate/current-position/retention limits, uncertain grids, bar alignment, deterministic
alternatives, fractional-duration track edges, later-event coverage, retained skip
limits, unexamined-region rejection and rate-correct landmark alignment. Existing desktop checks and the
production build also pass.

Ten pairs were rendered from Titanium, Wake Me Up, Billie Jean, One More Time and
Poker Face. Get Lucky and Animals are not present in this workspace. This small
mostly pop/dance set cannot establish mixed-genre quality. The scoring favored
2-second overlaps on seven pairs, 4 seconds on two and 8 seconds on one. That is
a tuning concern to investigate, not proof of successful transitions.

The [first listening round](LISTENING-ROUND-1.md) found good continuity but weaker
musical placement in several cases. Next: rate the controlled second-round
comparisons for continuity, completion, clashes and lost musical material.
Use the preferred cue/curve/duration and failure reasons to tune
the scoring, then validate on held-out pairs across genres. After that, connect the
planner through a feature flag to the live scheduler and check the actual audio
path, cancellation, seek and queue behavior. Add semantic models only where the
listening failures demonstrate they are needed.
