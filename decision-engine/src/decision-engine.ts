import { harmonicCompatibility } from "./camelot.js";
import type { DecisionOptions, TrackMetadata, TransitionPlan, TransitionBars } from "./types.js";

const DEFAULT_OPTIONS: Required<DecisionOptions> = {
  maxStretchPercent: 8,
  minimumCrossfadeScore: 0.55,
  minimumAnalysisConfidence: 0.35,
};

function clamp(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function rounded(value: number): number {
  return Number(value.toFixed(3));
}

function assertTrack(track: TrackMetadata): void {
  if (!Number.isFinite(track.bpm) || track.bpm <= 0) throw new Error(`${track.id}: bpm must be positive`);
  if (!Number.isFinite(track.energy) || track.energy < 0 || track.energy > 1) {
    throw new Error(`${track.id}: energy must be between 0 and 1`);
  }
}

/** Returns a deterministic, renderer-safe plan. It performs no I/O or audio work. */
export function decideTransition(
  outgoing: TrackMetadata,
  incoming: TrackMetadata,
  options: DecisionOptions = {},
): TransitionPlan {
  assertTrack(outgoing);
  assertTrack(incoming);
  const config = { ...DEFAULT_OPTIONS, ...options };
  const rate = outgoing.bpm / incoming.bpm;
  const stretchPercent = Math.abs(1 - rate) * 100;
  const bpmScore = clamp(1 - stretchPercent / config.maxStretchPercent);
  const harmonic = harmonicCompatibility(outgoing.key, incoming.key);
  const energyDelta = Math.abs(outgoing.energy - incoming.energy);
  const energyScore = 1 - energyDelta;
  const confidence = Math.min(outgoing.analysisConfidence ?? 0, incoming.analysisConfidence ?? 0);
  const total = 0.35 * bpmScore + 0.3 * harmonic + 0.2 * energyScore + 0.15 * confidence;
  const canStretch = stretchPercent <= config.maxStretchPercent;
  const confidenceSafe = confidence >= config.minimumAnalysisConfidence;
  // Rhythm uncertainty rules out beat matching, rather than ruling out all overlap.
  const abruptChange = energyDelta > 0.55 && harmonic < 0.82;
  const beatMatched = !abruptChange && canStretch && confidenceSafe && total >= config.minimumCrossfadeScore;
  const kind = abruptChange ? "hard-cut" : "crossfade";

  const reasons: string[] = [kind === "hard-cut"
    ? "Large energy jump with weak harmonic fit; using an end-of-track cut."
    : beatMatched ? "Beat-matched crossfade at an estimated bar boundary."
    : "Gentle crossfade at original tempos near track end."];
  if (!canStretch) reasons.push(`tempo change ${rounded(stretchPercent)}% exceeds ${config.maxStretchPercent}% limit`);
  if (harmonic >= 0.9) reasons.push("Camelot-compatible key change");
  else if (harmonic >= 0.82) reasons.push("adjacent Camelot wheel move");
  else reasons.push("weak harmonic fit");
  if (confidence < 0.65) reasons.push("analysis confidence is low; using conservative transition settings");
  if (!confidenceSafe) reasons.push(`analysis confidence ${rounded(confidence)} is below ${config.minimumAnalysisConfidence} beat-matching threshold`);
  if (!beatMatched && kind === "crossfade" && !canStretch) reasons.push("Keep original tempos to avoid excessive stretching.");
  if (!beatMatched && kind === "crossfade" && total < config.minimumCrossfadeScore) reasons.push("Pair fit is too weak for a long beat-matched overlap.");

  // Reserve 16 bars for exceptional metadata confidence; audio feasibility is checked by playback.
  const overlapBars: TransitionBars | null = !beatMatched ? null : energyDelta > .55 ? 2
    : energyDelta > .3 || harmonic < .82 ? 4
    : confidence >= .95 && harmonic >= .9 && energyDelta <= .08 && stretchPercent <= 2 ? 16 : 8;
  const overlapSeconds = kind === "hard-cut" ? 0 : overlapBars !== null ? overlapBars * 4 * 60 / outgoing.bpm
    : harmonic >= .82 && energyDelta <= .3 && canStretch ? 6 : 4;
  if (overlapBars) reasons.push(`Bar length: Auto ${overlapBars} bars in 4/4 at the outgoing tempo.`);
  return {
    kind,
    incomingPlaybackRate: beatMatched ? rounded(rate) : 1,
    overlapSeconds, overlapBars,
    phraseAlignment: { beatsPerPhrase: 32, enabled: beatMatched },
    scores: { total: rounded(total), bpm: rounded(bpmScore), harmonic, energy: rounded(energyScore), confidence: rounded(confidence) },
    reasons,
  };
}
