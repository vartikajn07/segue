# Frozen evaluation: previously untested pairs

The 25 October 2026 evaluation uses the ten remaining ordered pairings from the
five available tracks. Each group compares the existing playback planner with the
current prototype's **top-ranked** candidate. It uses no manually supplied cue
landmarks, no listening-informed per-song rules and no score tuning during the run.
Engine source hashes are recorded and checked again after rendering.

This tests new combinations of known tracks. It is **not held-out-song or
cross-genre validation**. Earlier Adele/Gravity uploads could not be resolved in
this session, and Animals is not available. Additional accessible tracks are
required before making claims about broader genre coverage.

Ten groups contain 22 concealed clips: two groups include a byte-identical repeat
of the prototype choice to assess consistency. Ties and “none” are valid. Compare
within groups, with the same volume. All clips share the same offline renderer and
six seconds of context; they are not live Electron output captures.

Files passed stereo 44.1 kHz and duration checks, with a maximum pre-encoding peak
of 0.6822 and no sample clipping. All ten pairs were confirmed absent from round
one. Repeated controls are byte-identical. The core source hashes remained fixed.
All five tracks reused cached analysis; candidate ranking took about 21–83 ms per
pair on this machine. No candidates required baseline fallback in this run.

Fill the rating sheet before reading the answer key. Do not retune the engine
until the round is complete. Ratings for repeated controls are not independent
evidence. Afterwards inspect failures by cause (gap, phrase interruption, loss of
energy, competing content, excessive music removal), then evaluate any changes on
separate tracks. Keep computational cost separate from musical quality.

```sh
node prototypes/section-aware/evaluate.cjs --songs ../songs
```

Default output: `../test-results/unseen-pairs`. Use a new `--out` folder for another
run. The script reads the existing round-one report or the bundled compact
`evaluation-reference.json`, so it can run from the source archive with the same
audio files. A different file edition or analysis hash requires a new reference.
