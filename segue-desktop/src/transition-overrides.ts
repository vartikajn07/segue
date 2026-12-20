import type { TrackMetadata, TransitionPlan, TransitionBars } from "../../decision-engine/src/types";

export interface TransitionOverrides {
  mode: "auto" | "crossfade" | "hard-cut";
  overlapSeconds: number | null;
  overlapBars: TransitionBars | null;
  tempoMatching: boolean;
}
export const DEFAULT_TRANSITION_OVERRIDES: TransitionOverrides = { mode: "auto", overlapSeconds: null, overlapBars: null, tempoMatching: true };

/** Manual blending overrides the recommendation without inventing reliable beat timing. */
export function applyTransitionOverrides(plan: TransitionPlan, from: TrackMetadata | null, to: TrackMetadata | null, settings: TransitionOverrides): TransitionPlan {
  if (settings.mode === "hard-cut") return { ...plan, kind: "hard-cut", incomingPlaybackRate: 1, overlapSeconds: 0, overlapBars: null,
    phraseAlignment: { ...plan.phraseAlignment, enabled: false }, reasons: ["Manual override: end-of-track cut."] };
  let result: TransitionPlan = { ...plan, reasons: [...plan.reasons], phraseAlignment: { ...plan.phraseAlignment } };
  if (settings.mode === "crossfade") {
    const confidence = Math.min(from?.analysisConfidence ?? 0, to?.analysisConfidence ?? 0);
    const rate = from && to ? from.bpm / to.bpm : 1;
    const canMatch = Boolean(from && to && confidence >= 0.35 && Math.abs(rate - 1) <= 0.080001);
    result = { ...result, kind: "crossfade", overlapSeconds: plan.overlapSeconds || 8,
      incomingPlaybackRate: settings.tempoMatching && canMatch ? Number(rate.toFixed(3)) : 1,
      phraseAlignment: { ...plan.phraseAlignment, enabled: canMatch && settings.tempoMatching },
      reasons: ["Manual override: crossfade.", ...plan.reasons.filter(reason => !reason.includes("end-of-track cut"))] };
    if (settings.tempoMatching && !canMatch) result.reasons.push("Tempo matching unavailable for this pair; blending at original tempo.");
  }
  if (result.kind === "crossfade" && settings.overlapSeconds !== null) {
    result.overlapBars = null;
    result.overlapSeconds = settings.overlapSeconds;
    result.reasons.unshift(`Manual overlap: ${settings.overlapSeconds}s.`);
  }
  if (result.kind === "crossfade" && settings.overlapBars !== null) {
    if (from && from.bpm > 0 && (from.analysisConfidence ?? 0) >= .35) {
      result.overlapBars = settings.overlapBars;
      result.overlapSeconds = settings.overlapBars * 240 / from.bpm;
      result.reasons = result.reasons.filter(reason => !reason.startsWith("Bar length:"));
      result.reasons.unshift(`Bar length: Manual ${settings.overlapBars} outgoing bars in 4/4.`);
    } else {
      result.overlapBars = null; result.overlapSeconds = 4;
      result.reasons.unshift("Outgoing tempo is uncertain; requested bars fall back to a 4s blend.");
    }
  }
  if (!settings.tempoMatching && result.kind === "crossfade") {
    if (settings.overlapBars === null && settings.overlapSeconds === null) { result.overlapBars = null; result.overlapSeconds = 4; }
    result.incomingPlaybackRate = 1;
    result.phraseAlignment.enabled = false;
    result.reasons.unshift("Tempo matching disabled; incoming track plays at original tempo.");
  }
  if (!result.overlapBars) result.reasons = result.reasons.filter(reason => !reason.startsWith("Bar length:"));
  return result;
}
