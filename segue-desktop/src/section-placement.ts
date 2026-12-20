import type { MixSelection } from './mix-planner';
import { scoreSectionCandidate, sectionCuePositions, type SectionPlannerInput } from './section-planner';

interface FixedPlan {
  incomingRate: number; overlap: number; beatMatched: boolean;
  fallbackOutgoing: number; fallbackIncoming: number;
}
/** Joint cue search only. The playback engine owns duration, rates and gain shape. */
export function selectSectionPlacement(input: SectionPlannerInput, plan: FixedPlan): MixSelection | null {
  const a = input.outgoing, b = input.incoming, ar = input.outgoingRate ?? 1;
  const duration = plan.overlap, br = plan.incomingRate;
  if (![ar, br, duration].every(v => Number.isFinite(v) && v > 0)) return null;
  const minimum = Math.max(input.minimumOutgoing ?? 0, a.cues.exit - duration * ar - 12 * ar);
  const ends = sectionCuePositions(a, minimum + duration * ar, a.cues.exit, plan.beatMatched, true, duration, ar);
  const entries = sectionCuePositions(b, Math.max(b.cues.entry, plan.fallbackIncoming),
    Math.min(b.cues.entry + 24 * br, b.cues.exit - duration * br), plan.beatMatched, false, duration, br);
  const pairs = [{ outgoing: plan.fallbackOutgoing, incoming: plan.fallbackIncoming },
    ...ends.flatMap(end => entries.map(incoming => ({ outgoing: end - duration * ar, incoming })))];
  let best: ReturnType<typeof scoreSectionCandidate> = null, candidates = 0;
  for (const pair of pairs) {
    const choice = scoreSectionCandidate(input, { ...pair, overlapSeconds: duration, overlapBars: null,
      outgoingRate: ar, incomingRate: br, beatMatched: plan.beatMatched, curve: 'smooth' });
    if (!choice) continue;
    candidates++;
    if (!best || choice.score > best.score) best = choice;
  }
  return best ? { outgoing: best.outgoing, incoming: best.incoming, score: best.score,
    candidates, estimatedPhrase: plan.beatMatched } : null;
}
