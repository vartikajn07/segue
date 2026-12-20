# Segue desktop

Local music playback in Electron/Angular, with folder indexing, cached Essentia
analysis, queue suggestions, and automatic transitions.

## Run

Run these commands **inside the `segue-desktop` subfolder**, not the extracted project root:

```sh
cd segue-desktop
pnpm install
pnpm dev
```

Use the Electron window that opens; a browser-only tab cannot read local music. The sibling `decision-engine`
source is used by the renderer. `pnpm build` builds the renderer; `pnpm package`
builds a Windows installer.

Add music folders, add tracks to the queue, then press **Play**. Clicking a queued
track starts it immediately. **Previous** restarts the current track after three
seconds of playback; otherwise it selects the previous queued track. Pause
preserves the audio clock and any scheduled transition. The position slider seeks
within the current track, and the volume slider controls both decks.

The next queued track is decoded in advance. Playback retains only the current
and incoming deck buffers. Queue edits cancel and replace the scheduled next deck;
removing the current track or clearing the queue stops playback.

## Figma workspace

The desktop interface follows [Segue — Seamless by design](https://www.figma.com/design/ZqJOlzwewjhQ2qHl5IKsLw?node-id=13-20).
Figma icons and fallback cover art are bundled locally, along with Inter (OFL license included).
The native operating system title bar supplies window controls.

- **Mixes** is the two-deck editor. Rename the mix using its title, then **Save**.
  The ellipsis menu opens saved mixes. Queues are saved by file path with transition
  settings in local storage; audio stays in its original folders. Reopening a mix
  skips unavailable paths and reports them. Add their folders and reopen the mix to recover them.
- **New mix** saves the current nonempty draft before starting a fresh queue.
  A storage error leaves that draft intact. Save changes before closing the app.
- **Discover** ranks compatible tracks using the existing decision engine.
- **Library** retains folder scans, cache/retry controls, metadata, filtering and sorting.
- **Edit queue** exposes removal, move up/down, auto-order and undo. Click a queue
  track to play it. The bottom transport stays visible across all views.
- **EQ** in the bottom transport opens the 10-band equalizer.

The length dialog includes Auto and 2/4/8/16 bars; fixed seconds and force-cut
controls remain under **Fine-tune transition & beat grid**.

**Preview transition** loads the selected outgoing/next pair if needed, auditions
three seconds before the exact prepared handoff through two seconds after it,
then restores the outgoing track's position and playing/paused state. From an idle
mix it returns to the first track paused. **Stop preview** restores early; the
transport's **Stop** cancels everything. Queue edits and transition settings lock
while preparing/previewing or actively mixing. EQ and master volume stay available.

Auto retains the engine's recommendation. Fade forces a native-tempo crossfade;
Rise delays the incoming gain build; Blend eases the gain curve at both ends.
Rise and Blend request a crossfade and retain available tempo matching. All
styles retain the existing audible-window and timing fallbacks. Volume selects
equal-power **Smooth overlap** or linear **Gentle dip**. Bass swap chooses a
smoothed handover around the midpoint, a gradual handover across the entire
overlap, or no bass automation. No style boosts the deck gains.

## Equalizer

The 10-band EQ shapes the combined output from 31 Hz to 16 kHz, with ±6 dB per
band. Presets include Flat, Bass emphasis, Vocal clarity, and Treble reduction.
It changes frequency ranges, not independent instrument stems.

Preamp provides 0 to −12 dB attenuation. Auto headroom reserves twice the largest
positive band gain to allow for overlapping filters. The displayed headroom is
additional attenuation: boosts may make the whole mix quieter while increasing
the chosen frequencies relative to others. Band and preamp adjustments settle
smoothly over about 100 ms. EQ remains editable during a transition.

Enable EQ toggles bypass, retaining band/preamp settings for comparison. Reset EQ
restores Flat, 0 dB preamp, and enabled processing. Settings save locally on this
device and persist across tracks, Stop, and application restarts. If saving fails,
the UI explains that settings apply only to the current session.

A fast compressor (−3 dB threshold, 20:1 ratio) stays active even with EQ bypassed.
It reduces large peaks but is not a brick-wall or true-peak limiter. The output
meter samples the louder stereo channel after processing; “Peak reduction” shows
compressor gain reduction. This is a sampled peak meter, not a LUFS reading or a
guarantee that every transient was captured. Pause and Stop show silence.

User EQ follows the master volume and the per-deck transition processing. The
automatic bass handover remains independent of the user's saved curve.

## Manual transition overrides

The **Fine-tune transition & beat grid** controls apply to upcoming transitions for
the current session, including after Stop or a track handoff. **Auto** uses the
engine recommendation, **Force cut** schedules a cut at the outgoing track's end,
and **Force crossfade** requests a blend even when the engine recommends a cut.
Use Next for an immediate track change.

Choose Auto overlap, **2, 4, 8, or 16 bars**, or a duration from 1 to 32 seconds, and turn **Match incoming
tempo** off to keep the incoming track at its original tempo. **Reset to Auto**
restores all defaults. Existing queue previews and suggestions remain engine
recommendations; the player and waveform windows show the actual scheduled plan.

A forced crossfade uses estimated bar/phrase boundaries when reliable timing is available,
otherwise it blends near track end without phrase alignment. Missing/low-confidence
analysis, an excessive matching rate, or a failed pitch-correction worklet makes a
manual blend use the incoming track's original tempo. If the requested overlap
cannot fit the available audio, the player displays its fallback cut. Controls
lock during an active overlap and unlock after handoff.

## Waveforms and beat grids

The A/B deck views show compact waveforms from decoded audio, detected beats,
32-beat phrase markers, the source playhead, and each deck's actual transition
window. Deck labels stay fixed as tracks alternate between them. The incoming
window includes pitch-correction pre-roll and is drawn in that track's source
seconds, so tempo-adjusted decks can have different window widths.

**Transition window** focuses on the actual overlap plus three seconds of context.
The view button cycles to **Whole track** and **Follow beats** (a 16-second window).
Waveforms show stereo RMS energy with faint peak outlines; both come from decoded audio. Click the active waveform to seek, or focus it and use arrow
keys (one second, or five with Shift), Home, or End. The prepared incoming deck
is read-only until it takes over. Pause freezes both views and Stop clears them.

No beat grid is invented when detection is unavailable. Low/unknown-confidence
grids are dashed. Phrase labels start from the first detected beat and assume
4/4; they are timing guides, not a verified musical structure analysis.

## Transitions

The shared decision engine assesses tempo, Camelot key, energy, and analysis
confidence. Auto chooses between three behaviors:

- Beat-matched crossfade: reliable confidence (at least 0.35), a tempo change within
  8%, and enough pair fit. Compares estimated bar and phrase boundaries
  for a 2-, 4-, 8-, or 16-bar overlap. Erratic grids fall back to native tempo.
- Gentle crossfade: lower confidence, unknown analysis, excessive tempo change,
  or weaker pair fit. Starts in the audible outro with a short 4–6 second overlap, keeping
  the incoming track at its original tempo without relying on a beat grid.
- End-of-track cut: a large energy jump combined with weak harmonic fit, or not
  enough decoded/remaining audio to fit the requested overlap.

Bars assume **4/4**: `seconds = bars × 4 × 60 / outgoing BPM`. Outgoing BPM
includes the deck's existing playback-rate adjustment. At 120 BPM the choices
are 4, 8, 16, and 32 seconds; at 90 BPM, 16 bars lasts about 42.67 seconds.
The 32-second limit on manual seconds does not limit manual bars.

Auto uses 2 bars for large energy changes, 4 for moderate energy changes or weaker
harmonic fit, and normally 8 for compatible pairs. It allows 16 only with at least
95% analysis confidence, strong harmonic fit, energy difference at most 0.08 and
a tempo change at most 2%. It tries shorter bar counts when the chosen overlap
cannot fit the remaining audio or a sustained audible window. These are heuristics;
long overlaps can clash when both tracks contain vocals.

Beat-matched bar blends start on estimated downbeats derived from the inferred
phrase phase, and cue the incoming track on an estimated downbeat after any silent
intro/pre-roll. This is not verified time-signature/downbeat detection. Duration
uses the analyzed BPM; variable-tempo recordings may drift. The UI shows both bars
and actual scheduled seconds; waveform windows use the same scheduled times.

A manual bar count stays fixed while it fits. With matching disabled or unavailable,
it can still count outgoing bars at the original incoming tempo; the incoming bars
will not necessarily align. If outgoing timing is unreliable, the UI explains a
four-second fallback and removes the bar label. If the requested duration cannot
fit, the player reports a cut. Manual seconds and bars are mutually exclusive.

By default, crossfades use an equal-power gain curve with a smoothed midpoint 180 Hz bass handover. Volume and Bass swap controls change these curves. Tempo changes above 1%
use a SoundTouch worklet with silent pre-roll to preserve pitch; smaller changes
use native playback rate. Phrase scheduling currently assumes 4/4.

An unavailable pitch-correction worklet, missing beat grid, or no remaining phrase
boundary changes a planned beat-matched blend to a gentle four-second blend when
audio permits. Manual seconds and trusted outgoing bar lengths are preserved when they fit. Turning tempo matching off
also removes phrase alignment. An already adjusted outgoing deck keeps its current
speed; the gentle blend starts the incoming track at native tempo.

The player distinguishes beat-matched blends, gentle blends, and cuts, and shows
the actual scheduled
transition; queue previews describe the metadata-based plan. Unreadable upcoming
tracks are skipped, with a message in the player.

The decoded-audio planner compares entry/exit pairs near the track edges. It
scores energy changes, sustained audible coverage, and level agreement, with a
penalty for skipping more music. Native-tempo mixes use energy boundaries without
trusting the beat grid. Beat-matched mixes also compare estimated phrase anchors;
repeated energy changes can shift their assumed 32-beat phase. This remains a
4/4 heuristic, not verified downbeat, chorus, or vocal detection. The waveform's
regular phrase guides still start at the first detected beat; the highlighted
transition window shows the actual selected cue.

Candidate search extends up to 16 playback seconds before the latest fitting
outgoing cue and up to eight source seconds after the incoming audible cue.
Current playback position, available audio, tempo rates, and manual overlap
settings constrain every candidate. **Why this transition?** shows the decision
reasons; queue previews remain metadata recommendations.

Per-track RMS balancing attenuates louder recordings toward a 0.18 RMS reference,
with up to 6 dB of level adjustment plus sample-peak headroom at 0.7. Quiet tracks
are never amplified. This applies consistently during normal playback, seeks,
and cuts; it is not LUFS normalization or a true-peak limiter. During a crossfade,
a low shelf gradually reduces outgoing bass and restores incoming bass, avoiding
bass boosts. Cancellation restores the outgoing deck's full bass response.

Decoded audio is also checked with a compact stereo RMS envelope. The player
avoids already-faded tails and quiet leading audio when choosing its overlap.
Activity clusters preserve sparse opening beats while ignoring isolated clicks.
Trimming is bounded to the first 20 and last 30 seconds. Both overlap windows must
contain usable audio; otherwise the player reports a cut. These are audio-level
cues, not vocal or song-structure analysis. Clicking a track still plays it from
the beginning, and a forced end-of-track cut preserves the full source duration.

## Section-aware engineering prototype

An offline [section-aware prototype](prototypes/section-aware/README.md) compares
local acoustic events and overlap conflicts while retaining the existing metadata.
Run `pnpm prototype:sections --songs ../songs --pairs 10` to generate concealed
listening comparisons. It requires FFmpeg and does not change default playback.
Use `--out` with a fresh folder to preserve completed rounds. The feedback-driven
second round runs with `pnpm prototype:round2 --songs ../songs`; see the
[placement experiment](prototypes/section-aware/ROUND-2.md) for its controlled cases.

## Checks

Use Node 22.13+ or Node 24 for the SQLite-backed tests:

```sh
pnpm test:mixes
pnpm test:library
pnpm test:analysis
pnpm test:equalizer
pnpm test:audio-cues
pnpm test:mix-planner
pnpm test:sequencing
pnpm test:playback
pnpm test:waveform
pnpm test:sections
pnpm build
```

Playback checks cover transport state, phrase timing, pitch-correction setup,
three-track handoff, queue edits before/during a fade, loading cancellation, and
fallback cuts. The Electron UI was also exercised with generated WAV files,
including a SoundTouch handoff, measured nonzero audio output, and silence after
Stop. Waveform checks also cover peak preservation, beat lookup, zoom bounds,
source-rate transition windows, click/keyboard seeking, deck labels across
handoffs, and responsive/high-DPI rendering. Analysis checks load the real Essentia
WASM runtime in a worker context, verify cacheable beat timestamps across repeated
requests, and check that asset startup failures return an error.

Analysis runs in a copied classic worker with Essentia's worker-compatible UMD
build. Cached beat timestamps are plain arrays, and native vectors are freed after
each request. The `essentia.js-0.1.3-grid-v2` cache version refreshes older analysis
that may have lost its beat grid. Real-song listening and Windows packaging still
need verification.

### Section-aware playback placement

Playback now analyzes the first 45 and last 60 seconds of each decoded track and
compares outgoing/incoming cue pairs across their combined overlap. The selected
volume curve is included in that comparison. Acoustic pauses, releases, texture,
rhythmic density, bass and sustained tonal competition guide placement; these
signals do not identify lyrics, vocals, choruses or instruments reliably.

The existing engine still chooses transition type, duration/bars and tempo rates.
Manual settings and pitch-correction preroll remain authoritative. The search is
bounded to 12 seconds before the outgoing audible ending and 24 seconds beyond
the incoming audible entry. Analysis runs in a Web Worker using copies of edge samples, and is retained with
loaded buffers for seeking, previewing and replanning. IndexedDB stores up to 256
edge maps across app restarts, keyed by SHA-256 of the audio file, sample rate and
analysis version. Changed audio or invalid/obsolete cache entries are analyzed
again; unavailable storage simply disables persistent caching. Missing
section evidence or unsupported candidates retain the existing cue-selection and
playback fallbacks. No DeepChorus dependency is used. The Python recognition
experiments remain offline and are not required to play music.

This completes acoustic placement integration; subjective quality still needs
ordinary listening, and semantic recognition is not claimed by this release.

The v2 edge map includes the offline prototype's conservative acoustic foreground
floor (half the sustained tonal activity) and sustained-release events. Joint
placement penalizes competing foreground and cutting off continuing sustained
material. This does not include the offline SVAD/musicnn models: singing identity,
lyrical phrase endings, chorus and drop labels remain outside this iteration.
Worker failure or timeout preserves the existing playback fallback; Stop and
queue changes cannot start audio from an obsolete analysis result. Cache contents
are local to the application's browser profile; clearing app data removes them.

### Charcoal home interface

The home screen uses a uniform #121212 charcoal surface and #FFFF00 accents,
a custom S mark, two independent full-track waveforms, transition brackets,
a central queue and icon-only transport controls. Musical analysis explanations
and transition-editing panels are omitted from Home. Accessible control names
remain, but native hover tooltips are removed. Artwork currently uses bundled
placeholders, not extracted album covers. Library tools remain available through
Library; saved mixes appear under Playlists. Home uses compact typography and a music-note placeholder; Library shows title,
artist and a rounded yellow Queue button. Shuffle and repeat controls are removed. The analysis and playback engine
are unchanged by the visual redesign.
