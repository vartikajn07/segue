# First listening feedback — 24 October 2026

User feedback on the original ten-pair pack, decoded against its saved answer key.
These are qualitative preferences, not numerical ratings. Do not manufacture
1–5 scores or interpret “natural” as proof of the best musical placement.

Overall observation: no gaps, clashes or abrupt music were heard in these clips.
This supports continuity for this sample, not universal transition quality.

| Pair | User preference | Decoded choice | Musical feedback |
| --- | --- | --- | --- |
| 01 Titanium → Wake Me Up | A and B, very similar | Candidate 3: 4 s, delayed entry; candidate 2: 2 s, delayed entry | Both natural and on point; no unique winner. |
| 02 Wake Me Up → Billie Jean | C, slight preference | Candidate 1: 4 s, delayed entry | All sounded on point. Spotify comparison had the described “grunge.” |
| 03 Billie Jean → One More Time | C | Candidate 1: 4 s, delayed entry | Most natural. |
| 04 One More Time → Poker Face | B, qualified | Candidate 3: 8 s, delayed entry | Natural but not a great transition. Aim around the final “one more time,” with Poker Face entering a few seconds before “mum-mum-mum-aah.” Exact cue times still need identification. |
| 05 Poker Face → Titanium | B, qualified | Candidate 2: 4 s, delayed entry | Natural, but try Titanium's lyric entrance. |
| 06 Titanium → Billie Jean | A | Candidate 2: 4 s, delayed entry | Most natural; similar to Spotify's result except for its “grunge.” |
| 07 Wake Me Up → One More Time | B | Existing planner: 6 s, smooth | Sounds great. Effect could be auditioned, but is not mandatory. |
| 08 Billie Jean → Poker Face | C; D also great and very similar | Candidate 1: 8 s, delayed entry, original tempo; existing planner: about 8.19 s, smooth, tempo matched | Preserve energy and tone; try Poker Face's first reported drop around 0:17. |
| 09 One More Time → Titanium | None | All rejected musically | Carry One More Time's steady energy/beat into Titanium's “you shout it out” entrance, reported around 0:17. |
| 10 Poker Face → Wake Me Up | B | Candidate 3: 6 s, delayed entry | Sounds great; no further feedback. |

“Delayed entry” describes the gain curve, not necessarily a later source cue.
The selected prototype clips here all keep original tempo. Do not conclude that
tempo matching is unnecessary: this pack has limited coverage, and pair 08's
tempo-matched baseline also received a positive response.

## Findings supported by the code and answer key

1. The top-ranked prototype was the explicit favorite on pairs 02, 03 and 08.
   Pair 01 has a tie and pair 09 has no acceptable option. Do not collapse these
   into a misleading win-rate. The baseline remains valuable, especially pair 07.
2. The scorer favors two-second overlaps on seven pairs, but the user's unique
   preferred clips are four, six or eight seconds. This suggests an overly short
   overlap preference in this sample. Cue times, durations and curves change
   together, so it does not establish that duration alone caused the preference.
3. The default incoming search ends eight playback seconds after the detected
   audible entry. Titanium's cue is about 0.4 s and Poker Face's about 0.9 s;
   proposed entrances around 17 s are outside the original search. Both are
   inside the analyzed first 45 seconds. More analysis is not needed simply to
   evaluate those timestamps, but better candidate generation and ranking are.
4. Merely increasing the search cap is insufficient. The current pruning keeps
   only twelve positions and penalizes later entries; salient later events can
   still be removed. The score also penalizes skipped seconds uniformly. Preserve
   alternatives around meaningful events and distinguish an intentional intro
   skip from interrupting a phrase. Do not silently cut introductions globally.
5. Pair 09's top candidate scored about 88 and was still rejected by the listener.
   The score/caution thresholds are not perceptually calibrated. Smooth amplitude
   and absence of a gap do not establish satisfying musical placement.

## Next engineering experiment

Build controlled comparisons for pairs 04, 05, 08 and 09 using the requested
musical landmarks as manually verified reference cues. Treat the reported 0:17
as approximate and verify against these exact local editions. For lyric/drop
alignment, consider when the incoming material becomes prominent, not only when
the incoming file starts: a delayed gain curve can hide an important entrance.

Compare current placement against the reference placement while holding duration,
curve and processing constant; then compare durations at a fixed placement. Keep
successful choices from 02, 03, 06, 07 and 10 as listening regression references.
Use longer lead-in/out context where necessary to judge whether a phrase finished.

After confirming the reference transitions, evaluate event-based candidates over
a wider intro range with explicit skip costs. Measure preservation of energy,
rhythmic continuity, sustained notes and phrase completion together. Vocal activity
may help, but should not become the sole objective. Ground-truth comparisons should
guide whether semantic detectors or source separation are worth adding.

## Spotify effect observation — unverified

The listener describes a gradually fading in/out “grunge” in vocals and music,
especially Animals → One More Time, and a pink line on Spotify's waveform. Similar
effects were noticed on pairs 02 and 06 and considered potentially useful for 07.

No recording or screenshot of this specific effect has been supplied yet. Possible
causes include automated filtering/resonance, saturation, or time-stretch artifacts;
the description and line color do not identify the processing. Do not claim a
Spotify algorithm or effect name. Request a short transition recording plus a
screenshot; compare the sources outside the transition where possible. Any effect
trial should hold cue timing fixed and compare effect on/off at matched loudness.
It is optional and must not mask weak placement or become the default for all pairs.

No engine weights, default search limits, UI or live playback behavior were changed
when recording this feedback. The original pack and answer key remain the reference.

Follow-up: the user supplied `Screen_Recording_20261024_180234_Spotify.mp4` and
confirmed that the pink automation is associated with the perceived effect. Its
video frames were inspected; its audio has not been directly auditioned here.
The effect identity remains unconfirmed. The user also supplied “around 0:15” in
response to the pair-04 cue question; round two explicitly interprets that as the
Poker Face vocal entrance, with the outgoing phrase still unverified. See
[ROUND-2.md](ROUND-2.md) and [REFERENCE-NOTES.md](REFERENCE-NOTES.md).
