# Product references retained for later implementation

User direction, 24 October 2026:

- Keep engineering improvements as the current focus. No UI changes in this round.
- The supplied Spotify recording is the reference for the future waveform/deck
  layout and behavior; colors can differ. Retain the rest of Segue's design context.
- Show two stacked, synchronized waveforms with a shared moving playhead, visible
  overlap span and separate automation curves. Curves must represent processing
  actually scheduled by Segue. Do not assign an effect label from color alone.
- Keep everyday listening UI simple; avoid adding musical analysis jargon.

Recording: `Screen_Recording_20261024_180234_Spotify.mp4`, uploaded as
`sediment://file_0000000000988211bdc90d43bef77d48` (about 36 seconds).
Visual inspection showed Animals → One More Time, a 16-bar overlap, separate
cyan/yellow/pink curves, with the pink incoming ramp first and outgoing ramp later.
The user reports the pink automation produces the “grunge” they hear. No effect
name was exposed in the inspected frames. Audio was not directly auditioned here;
filtering, saturation and stretch artifacts remain hypotheses, not findings.

Before implementing an equivalent effect, identify the processing through an
effect control label/documentation or a supported audio investigation. Evaluate it
at fixed cue timing and matched loudness. It is optional, not universal, and should
not be used to conceal poor placement. Reliable vocal/chorus/drop recognition and
source separation are still separate pending capabilities.

25 October follow-up: [signal analysis](../effect-study/README.md) found a changing
high-frequency balance consistent with treble reduction/filtering. It did not
establish saturation, resonance, the exact filter or the pink curve's parameter.
Candidate filter samples were generated for user listening; no new effect was
added to the engine. Direct auditory perception remains unavailable in this session.
