# Spotify recording: acoustic investigation, 25 October 2026

This is an offline investigation of the supplied Animals → One More Time screen
recording. It neither identifies Spotify's implementation nor changes Segue's
playback. The assistant analyzed samples mathematically, not by direct listening.

## Findings

The incoming One More Time reference aligns well with the later recording. A
spectral-pattern search over 20–35.5 seconds found an approximate relationship:

`reference time = 1.0415 × decoded-recording time − 3.0974 seconds`

The roughly 4.15% speed difference is consistent with the displayed 123 → 128 BPM
relationship. Similarity was 0.849 for the long window and about 0.923 for the
short late-window search. These are spectral similarity scores, not probabilities
or confidence in an effect label. Repeated musical patterns create alternative
offset matches; the longer window helps constrain them.

As controls, the same search against Billie Jean's spectral features scored only
0.080. A synthetic feature sequence with a known 1.04 rate and −3.1 s offset was
recovered within 0.05% in rate and 19 ms in offset. The synthetic check validates
alignment arithmetic, not real-audio effect identification.

In decoded-recording seconds 6–12, the mixture/reference power ratio was −7.69 dB
at 2–5 kHz and −8.25 dB at 5–10 kHz. In the late 32–35.5 s segment those ratios
were about −1.96 and −2.09 dB. Relative to that late baseline, the earlier high
bands were therefore lower by about **5.7–6.2 dB**. The high-frequency balance
recovers near the middle of the overlap. Early bass is dominated by the other
track, so the large low-frequency ratio must not be interpreted as an incoming
filter boost.

This is **consistent with time-varying treble reduction or filtering opening up**.
It does not distinguish a high shelf from a low-pass filter, establish resonance,
identify the pink curve's parameter, or demonstrate saturation/distortion. The
recording's decoded sample peak was 0.943 with no samples above 0.99; this rules
out neither earlier clipping nor intentional distortion followed by attenuation.

The original Animals file is unavailable, and the supplied One More Time MP3 may
have different mastering/encoding from Spotify. The capture is AAC and includes
two overlapping tracks, possible level/EQ automation and time stretching. Without
an isolated source or bypass capture, the plotted ratio is **not a filter transfer
function**, and residual energy cannot be assigned uniquely to an effect.

## Controlled sounds for the listener

Three concealed 20-second samples use the same local One More Time passage
(source 27–47 seconds): unchanged, an opening high shelf, and an opening low-pass
filter with modest resonance. The filters open over twelve seconds. These are
illustrative candidate sounds, not estimates of Spotify's actual filter settings
or transition. They do not contain the Animals overlap.

Parameters: high shelf at 2500 Hz, −9 → 0 dB; low-pass cutoff 900 → 18000 Hz with
Q=0.9. Output is 44.1 kHz stereo, 24-bit PCM WAV to avoid another lossy encode.
Static gain matches integrated loudness to −20 LUFS (measured −20.00 to −20.01),
with measured true peaks below −5.9 dBTP. No matching compressor/limiter is used.
Integrated matching does not guarantee equal instantaneous perceived loudness.

Ask which sample, if any, resembles the reported sound and where. An “unchanged”
preference can indicate the sound already exists in the track. No match is also
useful. Do not deploy an effect globally based on this diagnostic alone.

## Reproduce

Requirements: Python with NumPy, SciPy and Matplotlib; FFmpeg on PATH.

```sh
python prototypes/effect-study/study.py --recording /path/to/recording.mp4 --reference /path/to/OneMoreTime.mp3 --out /path/to/new-study
```

Choose a fresh output folder. This script is tailored to this approximately
36-second recording, with fixed analysis windows and a refinement range derived
from its coarse scan. It is not a general effect-recognition model. Analysis uses
22.05 kHz stereo power spectra (2048-sample FFT, 512-sample hop), 32 log-spaced
bands with temporal normalization for alignment, then broader bands for reporting.
The decoded audio starts about 79 ms after the video; reported times refer to the
decoded audio. `align.py` also retains the exploratory scan as a separate entry
point using the default research output directory.

The output contains `study.json`, `spectral-comparison.png`, temporary decoded
reference/capture WAVs and `filter-comparisons/A.wav` through `C.wav`. The JSON
reveals the concealed sample identities. The listening archive omits full decoded
source files and names the JSON as the answer key.
