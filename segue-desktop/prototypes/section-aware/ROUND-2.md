# Placement experiment — 24 October 2026

This iteration expands prototype candidate coverage and produces controlled
listening comparisons. The live scheduler and UI still use their existing code.

## Engineering change

The default incoming search now covers 24 playback seconds beyond the audible
entry, instead of 8. Candidate pruning retains both temporal edges and the best
event-supported candidate in each quarter of the allowed range, then fills the
remaining slots by score. The budget remains 12 positions per role/duration.
Matched candidates remain on the existing estimated bar grid. Current position,
explicit skip limits, decoded audio bounds and analyzed-region requirements remain
hard constraints. Acoustic analysis and its cached data did not change.

Ranking also exposes up to three `entryAlternatives` from later eight-second
regions. These make lower-ranked but musically interesting entrances inspectable;
they do not override the main choices. Skip penalties, score weights and caution
thresholds are unchanged pending controlled feedback. This is broader coverage,
not a claim of reliable semantic recognition or improved listening quality.

On these files, Poker Face has an acoustic energy-rise event at 16.6 seconds. The
expanded search now evaluates it. An energy rise alone does not establish a drop.

## Listening design

24 MP3s, eight groups, three concealed choices per group:

- **Entry, pairs 04/05/08/09:** previous reference versus starting directly at a
  reported moment versus starting earlier so that moment arrives at equal deck
  gains. Outgoing cue, duration, gain curve and rates stay fixed.
- **Ending, pair 04:** hold the incoming 15-second moment at equal gains and vary
  only the outgoing placement: previous ending, two seconds earlier, audible tail.
- **Duration, pairs 05/08/09:** 4/8/16 seconds with a fixed outgoing fade end and
  the incoming 17-second moment at equal deck gains. Start cues necessarily move
  with duration to preserve those anchors. These are not identical audio excerpts.

The 17-second landmarks come from the user's descriptions. The follow-up “around
0:15” is interpreted as Poker Face's vocal entrance for pair 04. These times are
approximate and have not been verified by vocal/drop recognition or direct audio
audition. The exact final “one more time” timestamp remains unknown. Neither a
hand-supplied timestamp nor a detected acoustic boundary is a semantic label.

For a delayed-entry curve, equal gains occur at about 70.7% of the overlap. With
an eight-second blend, a 15-second incoming landmark therefore starts at about
9.34 source seconds at native tempo. This tests whether the important moment
lands during the handoff instead of starting at near-zero gain. Equal gains do
not guarantee equal perceived loudness or prominence.

Six seconds of context surrounds each transition. Processing matches the original
offline renderer: neutral EQ, existing level trim/bass handover, 44.1 kHz stereo
192 kbps MP3. No new grunge/distortion effect is applied. This is not a recording
of the live SoundTouch/master-compressor chain.

The old baseline for pair 09 is a comparison reference, not a recommended mix;
the listener rejected every original variant. A/B/C labels are newly shuffled
within each group. Original round-one files and ratings are preserved.

## Validation

The full desktop suite passed **105 checks**; the production build and whitespace
check passed. The renderer bundle hashes are unchanged because these modules
remain outside default playback.

All 18 section checks pass, including five added checks for later-event retention,
explicit skip limits, unexamined audio, rate-aware gain/landmark alignment and
invalid reference positions. Four tracks reused cached analysis without recomputing
features. Pair ranking took about 39–93 ms in this local run.

All 24 rendered files were verified as stereo 44.1 kHz, with encoded duration
within 100 ms of intended duration. Maximum pre-encoding sample peak was 0.7053;
no sample clipping occurred. The script also verified that fixed variables remain
fixed within each group and that duration variants preserve their source anchors.
All experiments passed the current scorer's hard validity checks. None of these
measurements establishes subjective quality; listening is the next validation.
