export type CamelotKey = `${number}${"A" | "B"}`;

/** Cached analysis data needed to make a transition decision. */
export interface TrackMetadata {
  id: string;
  bpm: number;
  /** Musical key, such as `C major` or `F# minor`. */
  key: string;
  /** Normalized 0–1 energy score. Phase 1 can initially derive this from loudness/danceability. */
  energy: number;
  /** Optional analysis confidence from 0–1. Low-confidence tracks get conservative plans. */
  analysisConfidence?: number;
}

export type TransitionBars = 2 | 4 | 8 | 16;

export type TransitionKind = "crossfade" | "hard-cut";

export interface TransitionPlan {
  kind: TransitionKind;
  /** Target playback rate for the incoming deck. 1 means no tempo adjustment. */
  incomingPlaybackRate: number;
  overlapSeconds: number;
  /** Nominal outgoing bars, assuming 4/4. Null/absent means a seconds-based blend. */
  overlapBars?: TransitionBars | null;
  /** When enabled, use estimated bar/phrase boundaries for beat matching; otherwise blend at native tempo near the end. */
  phraseAlignment: {
    beatsPerPhrase: 32;
    enabled: boolean;
  };
  scores: {
    total: number;
    bpm: number;
    harmonic: number;
    energy: number;
    confidence: number;
  };
  reasons: string[];
}

export interface DecisionOptions {
  /** Largest permitted tempo change for a beat-matched crossfade. Defaults to 8%. */
  maxStretchPercent?: number;
  /** Minimum fit for beat matching; otherwise use a short native-tempo blend. Defaults to 0.55. */
  minimumCrossfadeScore?: number;
  /** Below this, use a native-tempo blend instead of trusting beat timing. Defaults to 0.35. */
  minimumAnalysisConfidence?: number;
}
