import { windowRms, type AudioCues } from './audio-cues';

export interface MixSelection {
  outgoing: number; incoming: number; score: number; candidates: number;
  estimatedPhrase: boolean;
}
interface MixInput {
  outgoing: AudioCues; incoming: AudioCues;
  outgoingBeats: readonly number[]; incomingBeats: readonly number[];
  outgoingRate: number; incomingRate: number; overlap: number;
  minimumOutgoing: number; fallbackOutgoing: number; fallbackIncoming: number;
  beatMatched: boolean;
}
const clamp = (n: number) => Math.max(0, Math.min(1, n));

/** Energy change around a boundary, not a vocal/chorus detector. */
export function boundaryStrength(cues: AudioCues, time: number): number {
  if (time < 1 || time + 1 > cues.duration) return 0;
  return clamp(Math.abs(windowRms(cues, time, 1) - windowRms(cues, time - 1, 1)) / Math.max(.002, cues.reference));
}

/** Reject sparse or erratic grids before scheduling a tempo-matched overlap. */
export function reliableGrid(beats: readonly number[]): boolean {
  if (beats.length < 33) return false;
  const gaps = beats.slice(1).map((time, index) => time - beats[index]);
  if (gaps.some(gap => !Number.isFinite(gap) || gap <= 0)) return false;
  const median = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  return median >= .2 && median <= 2 && gaps.filter(gap => Math.abs(gap - median) <= median * .2).length / gaps.length >= .85;
}

/** Only infer a 32-beat phase when repeated energy changes support it.
 * Otherwise retain the first-beat grid convention. These are estimated phrases.
 */
export function phraseAnchors(cues: AudioCues, beats: readonly number[]): number[] {
  let phase = 0, best = 0;
  for (let offset = 0; offset < 32; offset++) {
    const values: number[] = [];
    for (let i = offset; i < beats.length; i += 32) {
      if (beats[i] >= 1 && beats[i] < cues.duration - 1) values.push(boundaryStrength(cues, beats[i]));
    }
    const strong = values.filter(value => value >= .2);
    const score = strong.length >= 3 ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
    if (score > best + .03) { best = score; phase = offset; }
  }
  return beats.filter((_, index) => index % 32 === phase);
}

/** Estimated downbeats share the inferred phrase phase; assumes four beats per bar. */
export function barBeats(cues: AudioCues, beats: readonly number[]): number[] {
  const first = phraseAnchors(cues, beats)[0];
  const phase = Math.max(0, beats.indexOf(first)) % 4;
  return beats.filter((_, index) => index % 4 === phase);
}

function activity(cues: AudioCues, start: number, duration: number): number {
  let active = 0;
  for (let i = 0; i < 8; i++) if (windowRms(cues, start + i * duration / 8, duration / 8) >= cues.threshold) active++;
  return active / 8;
}

/** Search near the existing edge cue, never in the middle of the song.
 * Source seconds throughout; overlap is in wall-clock seconds.
 */
export function selectMix(input: MixInput): MixSelection | null {
  const { outgoing: a, incoming: b, overlap, outgoingRate: ar, incomingRate: br } = input;
  if (a.silent || b.silent) return null;
  const aDuration = overlap * ar, bDuration = overlap * br;
  const earliest = Math.max(input.minimumOutgoing, a.exit - aDuration - 16 * ar);
  const latest = a.exit - aDuration;
  const entryLimit = Math.min(b.exit - bDuration, b.entry + 8);
  const outgoing = new Set([input.fallbackOutgoing]), incoming = new Set([input.fallbackIncoming]);
  if (input.beatMatched) {
    for (const time of phraseAnchors(a, input.outgoingBeats)) if (time >= earliest && time <= latest) outgoing.add(time);
    for (const time of phraseAnchors(b, input.incomingBeats)) if (time >= input.fallbackIncoming && time <= entryLimit) incoming.add(time);
  } else {
    // Low-confidence grids do not influence native-tempo mixing.
    for (let time = Math.ceil(earliest * 2) / 2; time <= latest; time += .5) if (boundaryStrength(a, time) >= .2) outgoing.add(time);
    for (let time = Math.ceil(b.entry * 2) / 2; time <= entryLimit; time += .5) if (boundaryStrength(b, time) >= .2) incoming.add(time);
  }
  let best: MixSelection | null = null, candidates = 0;
  for (const exit of outgoing) for (const entry of incoming) {
    if (exit < earliest || exit > latest + .001 || entry < b.entry || entry > entryLimit + .001) continue;
    const aLevel = windowRms(a, exit, aDuration), bLevel = windowRms(b, entry, bDuration);
    if (aLevel < a.threshold || bLevel < b.threshold) continue;
    const coverage = Math.min(activity(a, exit, aDuration), activity(b, entry, bDuration));
    if (coverage < .5) continue;
    candidates++;
    const mismatch = Math.abs(Math.log2(Math.max(.001, aLevel * levelTrim(a)) / Math.max(.001, bLevel * levelTrim(b))));
    const score = coverage * 2 - Math.min(2, mismatch) * .25
      + .7 * (boundaryStrength(a, exit) + boundaryStrength(b, entry))
      - .025 * ((latest - exit) / ar + (entry - b.entry) / br);
    if (!best || score > best.score + .001) best = { outgoing: exit, incoming: entry, score, candidates: 0, estimatedPhrase: input.beatMatched };
  }
  return best ? { ...best, candidates } : null;
}

/** Attenuation only: consistent per-track RMS target with sample-peak headroom.
 * This is bounded RMS balancing, not a LUFS measurement or a true-peak limiter.
 */
export function levelTrim(cues: AudioCues): number {
  if (cues.silent) return 1;
  return Math.min(1, Math.max(.5, .18 / Math.max(.002, cues.reference)), .7 / Math.max(.001, cues.peak));
}
