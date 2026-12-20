import { decideTransition } from "../../decision-engine/src/decision-engine";
import type { TrackMetadata, TransitionPlan } from "../../decision-engine/src/types";

export interface SequencingTrack {
  id: number;
  filename: string;
  missing: number;
  analysis_status: string;
  bpm: number | null;
  musical_key: string | null;
  energy: number | null;
  confidence: number | null;
}

export interface SuggestedTrack<T extends SequencingTrack> {
  track: T;
  plan: TransitionPlan;
}

/** Missing confidence is not a confident result. Never use stale pending metadata. */
export function sequencingMetadata(track: SequencingTrack): TrackMetadata | null {
  const { bpm, energy, confidence } = track;
  if (track.missing || track.analysis_status !== "analyzed" || bpm === null || !Number.isFinite(bpm) || bpm <= 0 ||
      energy === null || !Number.isFinite(energy) || energy < 0 || energy > 1 ||
      confidence === null || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) return null;
  return { id: String(track.id), bpm, key: track.musical_key || "Unknown", energy, analysisConfidence: confidence };
}

export function transitionBetween(outgoing: SequencingTrack, incoming: SequencingTrack): TransitionPlan | null {
  const from = sequencingMetadata(outgoing), to = sequencingMetadata(incoming);
  return from && to ? decideTransition(from, to) : null;
}

export function rankNextTracks<T extends SequencingTrack>(anchor: T, candidates: readonly T[]): SuggestedTrack<T>[] {
  const from = sequencingMetadata(anchor);
  if (!from) return [];
  const seen = new Set([anchor.id]);
  const ranked: SuggestedTrack<T>[] = [];
  for (const track of candidates) {
    if (seen.has(track.id)) continue;
    seen.add(track.id);
    const to = sequencingMetadata(track);
    if (to) ranked.push({ track, plan: decideTransition(from, to) });
  }
  // Prefer beat-matched blends, then gentle blends, then cuts, followed by pair fit.
  const preference = (plan: TransitionPlan) => plan.kind === "hard-cut" ? 0 : plan.phraseAlignment.enabled ? 2 : 1;
  return ranked.sort((a, b) =>
    preference(b.plan) - preference(a.plan) ||
    b.plan.scores.total - a.plan.scores.total ||
    a.track.filename.localeCompare(b.track.filename, undefined, { numeric: true }) || a.track.id - b.track.id);
}

/** Greedily choose each next transition. This is not a global playlist optimizer. */
export function autoOrderQueue<T extends SequencingTrack>(queue: readonly T[], currentId: number | null = null): {
  tracks: T[]; waitingForAnchor: boolean; unrankedCount: number;
} {
  const anchorIndex = Math.max(0, queue.findIndex(track => track.id === currentId));
  const prefix = queue.slice(0, anchorIndex + 1), remaining = queue.slice(anchorIndex + 1);
  const anchor = prefix.at(-1);
  const unrankedCount = remaining.filter(track => !sequencingMetadata(track)).length;
  if (!anchor || !sequencingMetadata(anchor)) return { tracks: [...queue], waitingForAnchor: Boolean(anchor), unrankedCount };
  const ordered = [...prefix];
  let outgoing = anchor;
  while (remaining.length) {
    const best = rankNextTracks(outgoing, remaining)[0];
    if (!best) break;
    ordered.push(best.track);
    remaining.splice(remaining.findIndex(track => track.id === best.track.id), 1);
    outgoing = best.track;
  }
  // Keep every unrankable track, in its original relative order.
  return { tracks: [...ordered, ...remaining], waitingForAnchor: false, unrankedCount };
}
