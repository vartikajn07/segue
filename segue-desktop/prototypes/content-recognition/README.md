# Musical content recognition and placement research

The final enhancement now has a separate [chorus/drop recognition pass and marked review worksheet](CHORUS-DROP.md). Run `recognize_structure.py` for that experiment; the commands below reproduce the earlier content/placement baseline. Both remain offline and unvalidated against independently annotated music.

This is an offline prototype. It does not change Segue's live decision engine, playback, effects, UI or application dependencies. It evaluates musical content together and proposes different transition cue positions while preserving the existing engine's transition type, overlap duration, bar count, playback rates, beat-matching decision and fade curve. No listening improvement or recognition accuracy percentage has been established.

## Implemented evidence

- Dedicated singing-activity estimates from SVAD_CNN_ML, combined with musicnn percussion/melodic presence tags. These are estimates, not isolated instruments, words or completed lyrical phrases.
- Acoustic foreground/sustain evidence, releases, pauses, rhythmic changes, energy changes and spectral changes.
- Whole-track repetition and section boundaries, with provisional chorus/drop hypotheses. Repeated material can be a verse or loop; an energy increase can be an ordinary entrance. **Reliable chorus/drop recognition remains unfinished.** These hypotheses do not influence placement scoring.
- Placement proposals combine activity competition, continuing sound at the outgoing cutoff, incoming vocal activity, rhythmic/foreground overlap, energy dips, release evidence and skipped material. Costs are uncalibrated research diagnostics, not quality/confidence percentages.
- Cached results tied to the exact recording, analysis implementation and model hashes. Missing learned evidence remains unknown; inadequate vocal coverage causes placement abstention.

The search currently considers the final 12 seconds of available outgoing content and first 24 seconds after the incoming entry, respecting the supplied overlap and inferred bar grid. These bounds preserve regular listening and are research constraints, not an assertion that the optimum always lies there. It does not retime a track or select new effects. No song-name rules or hand-entered lyric times are used to rank placements.

## Model selection and limits

The tested YAMNet export yielded no vocal intervals at the trial threshold on these five recordings. musicnn's singing tags were also too weak for accurate activity timing. Neither was adopted as the singing detector. musicnn is retained for broad percussion/melodic tags; dedicated SVAD provides singing estimates with approximately 0.804-second input context and 0.25-second output steps, followed by smoothing. Processed vocals, brief syllables, instrument imitations and held notes remain potential errors. A detected activity ending does not guarantee that a musical phrase is complete.

Chorus hypotheses use repetition, singing and energy evidence; drop hypotheses use persistent energy changes with rhythm/bass arrival. These are intentionally labelled hypotheses. A functional music-structure model such as All-In-One is a possible next comparison, but has not been installed, executed or validated here. It does not itself provide a drop label. Source separation is also not implemented.

`models.validate_structure` accepts separately generated or reviewed structure labels, tied to the recording SHA-256. Imports retain their provenance/review status and **do not drive placement** in this version. Example `<audio-sha256>.json`, supplied using `--structures DIRECTORY`:

```json
{
  "audioSha256": "FULL_RECORDING_SHA256",
  "provider": "model name/version or human reviewer",
  "segments": [
    {"start": 30.0, "end": 54.0, "label": "chorus", "score": 0.7, "reviewed": false}
  ]
}
```

Segments must be ordered, non-overlapping and within the recording. Scores are optional and must be between zero and one; they are not calibrated by importing them.

## Reproduce

Tested with Python 3.12 on Linux and FFmpeg available on PATH. Run from the `segue` repository root. This is not a new `pnpm dev` feature or a Windows installer.

```sh
python3 -m venv .recognition-runtime
.recognition-runtime/bin/python -m pip install -r segue-desktop/prototypes/content-recognition/requirements.txt
.recognition-runtime/bin/python -m pip install --no-deps tf-keras==2.20.1
.recognition-runtime/bin/python segue-desktop/prototypes/content-recognition/fetch_models.py
.recognition-runtime/bin/python -m unittest discover -s segue-desktop/prototypes/content-recognition -p 'test_*.py' -v
.recognition-runtime/bin/python segue-desktop/prototypes/content-recognition/run.py --out test-results/content-run-new
.recognition-runtime/bin/python segue-desktop/prototypes/content-recognition/audit.py --results test-results/content-run-new --out test-results/content-review-new
```

The separate `tf-keras --no-deps` install avoids installing a second full TensorFlow distribution alongside tensorflow-cpu. Public weights are downloaded explicitly, pinned to repository commits and checked with SHA-256. Analysis does not upload audio. Default singing/tag weights require roughly 20 MB; the tested Python research environment occupies roughly 1.7 GB. None is bundled into Electron. A production integration would need separate runtime/size and latency work.

Put the five original recordings in `songs/` or supply `--songs DIRECTORY`. The bundled `inputs-reference.json` contains their identities and 20 frozen reference plans; it is used when the original results manifest is absent. This is a reproducible reference experiment, not yet an arbitrary-library ingestion tool. `prepare.cjs` regenerates those inputs only when the earlier listening-pack answer keys and section caches are available. It is not needed with the bundled reference manifest. Engine file hashes must match the reference snapshot. Use a fresh output directory to preserve previous reviews.

Model sources and licences:

- [SingingVoiceDetection](https://github.com/keums/SingingVoiceDetection/tree/abcd8062d24e97ebac81d6efc1653b9dd55b9409), MIT; architecture adapter in `svad.py`, notice in `SVAD-LICENSE.txt`.
- [musicnn](https://github.com/jordipons/musicnn/tree/516acb2a0ff5ef73f64547898e018e793152c506), ISC; notice in `MUSICNN-LICENSE.txt`. The TF1 graph loader removes stale shape annotations without modifying model operations or weights.

YAMNet remains a negative-control adapter only. Its assets and ONNX runtime are not required by the default pipeline or fetched by `fetch_models.py`.

## Verification and review

The five reference tracks completed initial analysis in approximately 17–27 seconds each in the tested environment, excluding initial model construction. Compressed maps occupy approximately 116–175 KB per track. These figures do not represent application performance or memory use. All five recordings subsequently reused their caches. Cache-only runs now avoid constructing either learned model.

Fourteen baseline automated checks cover missing evidence, stereo cancellation, real pauses, continuing sounds, transient rejection, structural provenance, and preserving existing transition decisions and grids. The separate structure pass adds fifteen checks, bringing the combined suite to 29. They check implementation behaviour, not musical accuracy. Hash checks verify the ten frozen engine files before and after analysis.

The review pack contains 15 original excerpts, without added effects or transition mixing. `review.csv` gives the candidate location inside each excerpt. Mark yes/no/unsure and supply corrected times where possible. Short excerpts can test entrances/endings and possible drops, but cannot establish chorus identity or recall.

Before promoting any placement change:

1. Annotate complete, independently selected stretches and whole-song structure, including missed events, across more genres and recordings. Keep some tracks entirely separate from development.
2. Measure vocal/foreground boundaries, missed/false releases, section accuracy and drop/chorus false positives separately. Report timing tolerance and uncertain labels; do not combine them into an invented quality percentage.
3. Compare a functional structure model against these hypotheses. Retain uncertainty and abstain where evidence conflicts.
4. Render blind baseline-versus-placement comparisons with identical durations, levels and effects, on held-out pairs. Require a consistent listening preference across tracks before live integration.

This keeps the next evaluation focused on recognition and placement, without tuning a single pair or changing the established mixing engine.
