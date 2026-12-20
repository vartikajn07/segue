# Chorus/drop recognition: final enhancement in this research iteration

Implemented a local recognition pass in `structure.py` with a standalone runner and a marked listening worksheet. This is **candidate recognition, not demonstrated reliable semantic recognition**. It is not connected to the live engine and does not change transition durations, rates, fades or decisions. Source separation, new effects and app UI changes are outside this iteration.

## What changed

The earlier eight-second recurrence counts and energy-rise checks remain available in the original content experiment for comparison. The new pass is run separately by `recognize_structure.py`; its outputs are the current chorus/drop experiment. It consumes existing singing-activity maps when available, without rerunning the learned models. It also accepts new audio files without those maps, keeping vocal information unknown.

**Chorus candidates** compare whole-song passages lasting 12, 16, 24, 32 or 40 seconds. Pitch-class changes and spectral texture contribute to the comparison, with the song's common background removed. Matches must contrast with surrounding material and have sufficient section-level salience. Singing can support the hypothesis but is not required. Each added occurrence must directly match the group's original template; transitive similarity cannot merge unrelated passages. Stationary loops, silence, short recordings and low-salience repetition can cause abstention. Intervals mark matching passages, **not verified complete chorus boundaries or safe lyric cut points**. Repeated verses and instrumental hooks remain possible confusions.

**Drop candidates** require evidence of a preceding buildup/breakdown, a sharp arrival, a persistent bass-share or rhythmic change, and continued activity over the following eight seconds. Raw energy is used rather than the earlier clipped energy feature. At nearly unchanged overall loudness, both bass and rhythm must return after a clear reduction. Isolated hits, simple volume jumps, gradual swells and ordinary bass modulation are covered by negative tests. An ordinary beat return or chorus entrance can still resemble a drop; these are unvalidated candidates.

There are no song-name rules, supplied lyric timestamps or per-song thresholds. Scores rank evidence and are explicitly **not probabilities or quality percentages**. These gates are engineering heuristics; they have not been calibrated on held-out labelled music. Changes prompted by the five reference tracks still require an independent evaluation set.

## Why no learned chorus model yet

The [All-In-One loader](https://github.com/mir-aidj/all-in-one/blob/main/src/allin1/models/loaders.py) obtains checkpoints from `huggingface.co/taejunkim/allinone`. That host is outside this workspace's enforced network allowlist. The model was not installed or executed, and no checkpoint request was made. All-In-One's published functional labels include chorus, but not drop. This local pass does not claim to reproduce that model or Spotify/Apple's recognizers.

This is a bounded first implementation of the final enhancement, not a claim that reliable chorus/drop recognition is finished. No additional runtime or dependency was added to the desktop app.

## Reproduce

Python 3.12, NumPy, SciPy and FFmpeg on PATH are sufficient. From the `segue` repository root, use the existing research environment, or create a small separate one:

```sh
python -m venv .structure-runtime
.structure-runtime/bin/python -m pip install -r segue-desktop/prototypes/content-recognition/requirements-structure.txt
.structure-runtime/bin/python segue-desktop/prototypes/content-recognition/recognize_structure.py --out test-results/my-structure-run
.structure-runtime/bin/python segue-desktop/prototypes/content-recognition/structure_review.py --results test-results/my-structure-run --out test-results/my-structure-review
```

On Windows, replace `.structure-runtime/bin/python` with `.structure-runtime\Scripts\python.exe`. This is an offline Python experiment; running `pnpm dev` still launches the unchanged app.

The runner defaults to the five reference recordings in `songs/`. For independent recordings, use `--audio "path/to/song1.flac" "path/to/song2.mp3"`. Supply `--songs DIRECTORY` to change the default reference-song directory. The review builder finds recordings by filename in its `--songs` directory. `--content DIRECTORY` points to matching earlier content maps; a missing directory simply leaves singing evidence unavailable.

Outputs and caches are bound to recording bytes, analysis source, optional content-map bytes and FFmpeg version. Use fresh output directories; previous annotations are never overwritten. Engine reference hashes are checked before and after analysis. The source archive contains the engine snapshot manifest; it does not contain music, ML weights or Python environments.

## What the review asks

Extract the entire review ZIP and open `index.html`. The page works locally and makes no network requests. It shows only the strongest candidate of each type per song, not all predictions:

- **Chorus:** two original excerpts with the candidate passages highlighted. Decide whether they are the same main recurring section, merely similar backing/verse, or uncertain.
- **Drop:** an original excerpt with a pink marker eight seconds in. Decide whether the main beat/bass arrives there after a buildup/quieter passage, or whether it is an ordinary change. Optionally mark the timing early/late.

No click, fade or effect is added to the audio. The pink marks are review guides, unrelated to the previously discussed Spotify filter effect. Download answers before closing the page; unanswered questions remain null. The page does not silently save answers elsewhere.

This targeted review can expose false positives and timing problems. It cannot establish recall, complete chorus boundaries, general reliability or better transitions. The initial “sounds alright” feedback on older excerpts has not been counted as confirmed recognition labels.

## Verification

The combined prototype suite has 29 passing checks, including instrumental refrains, unchanged-gain and phase handling, repeated-section grouping, transient rejection, gradual swells, ordinary bass modulation, missing evidence and preservation of engine choices. These are implementation tests, not an accuracy benchmark.

All five recordings completed this additional pass in approximately 0.7–1.1 seconds each in this workspace, with existing vocal maps available; that excludes their earlier singing analysis. Cached structure evidence occupies roughly 1–1.4 KB per track. These are local measurements, not production-app performance guarantees. Exact counts, hashes, timings and review checks are recorded in the packaged validation report.

To close this iteration honestly: retain this source checkpoint, complete the explicit recognition review, then compare actual transitions before enabling placement changes in playback. No further recognition feature is added to this iteration's scope.
