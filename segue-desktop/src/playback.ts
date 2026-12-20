import { DEFAULT_SHAPE, validShape, transitionCurves, type TransitionShape } from "./transition-shape";
import { EqualizerOutput, DEFAULT_EQ, validEqualizer, type EqualizerSettings, type OutputMeter } from "./equalizer";
import { applyTransitionOverrides, DEFAULT_TRANSITION_OVERRIDES, type TransitionOverrides } from "./transition-overrides";
import { buildWaveform, beatIndexAt } from "./waveform";
import { analyzeAudioCues, type AudioCues } from "./audio-cues";
import { selectSectionPlacement } from "./section-placement";
import { type SectionAnalysis } from "./section-analysis";
import { selectMix, levelTrim, reliableGrid, barBeats } from "./mix-planner";
import { decideTransition } from "../../decision-engine/src/decision-engine";
import type { TransitionPlan } from "../../decision-engine/src/types";
import { sequencingMetadata, type SequencingTrack } from "./sequencing";

export interface PlaybackFile { bytes: ArrayBuffer; beatTicks: number[]; }
export interface PlaybackTransition {
  incomingId: number; kind: "crossfade" | "hard-cut"; startsIn: number;
  overlapSeconds: number; overlapBars: number | null; outgoingPosition: number; mixing: boolean; phraseAligned: boolean; reasons: string[];
}
export type DeckId = "A" | "B";
export interface DeckVisualization {
  id: DeckId; trackId: number; filename: string; duration: number; position: number; rate: number;
  mode: "playing" | "paused" | "ready" | "mixing" | "ended";
  peaks: Float32Array; levels?: Float32Array; levelReference?: number; beats: readonly number[]; confidence: number | null;
  beat: number | null; phrase: number | null;
  transitionWindow: { start: number; end: number; kind: "crossfade" | "hard-cut" } | null;
}
export interface PlaybackState {
  equalizer: EqualizerSettings; output: OutputMeter; shape: TransitionShape; previewing: boolean;
  status: "idle" | "loading" | "playing" | "paused" | "ended" | "error";
  trackId: number | null; position: number; duration: number; volume: number;
  transition: PlaybackTransition | null; notice: string; decks: DeckVisualization[]; overrides: TransitionOverrides;
}
export const INITIAL_PLAYBACK_STATE: PlaybackState = {
  shape: { ...DEFAULT_SHAPE }, previewing: false, equalizer: { ...DEFAULT_EQ, bands: [...DEFAULT_EQ.bands] }, output: { peakDb: -60, reductionDb: 0 },
  status: "idle", trackId: null, position: 0, duration: 0, volume: 0.8, transition: null, notice: "", decks: [], overrides: { ...DEFAULT_TRANSITION_OVERRIDES },
};
interface LoadedTrack { track: SequencingTrack; buffer: AudioBuffer; beats: number[]; peaks: Float32Array; cues: AudioCues; sections: SectionAnalysis | null; }
interface Deck extends LoadedTrack {
  label: DeckId;
  source: AudioBufferSourceNode; gain: GainNode; trim: GainNode; bass: BiquadFilterNode; stretch: AudioNode | null;
  startAt: number; offset: number; rate: number; endAt: number;
}
interface Handoff {
  incoming: Deck; plan: TransitionPlan; startAt: number; endAt: number; sourcePosition: number;
}
export interface PlaybackDependencies {
  createContext?: () => AudioContext;
  load: (id: number) => Promise<PlaybackFile>;
  analyzeSections?: (buffer: AudioBuffer, hash: string) => Promise<SectionAnalysis | null>;
  createStretch?: (context: AudioContext, rate: number) => Promise<AudioNode>;
  onState: (state: PlaybackState) => void;
  setTimer?: (callback: () => void) => number;
  clearTimer?: (id: number) => void;
}

export function needsPitchCorrection(rate: number) { return Math.abs(rate - 1) > 0.010001; }

/** Last phrase boundary that leaves a full overlap, rather than cutting a song early. */
export function lastPhraseBoundary(beats: readonly number[], offset: number, startAt: number, rate: number, minimum: number, maximum: number, stride = 32): number | null {
  let result: number | null = null;
  for (let index = 0; index < beats.length; index += stride) {
    const time = startAt + (beats[index] - offset) / rate;
    if (time >= minimum - 1e-7 && time <= maximum + 1e-7) result = time;
  }
  return result;
}

function cutPlan(reason: string): TransitionPlan {
  return { kind: "hard-cut", incomingPlaybackRate: 1, overlapSeconds: 0,
    phraseAlignment: { beatsPerPhrase: 32, enabled: false },
    scores: { total: 0, bpm: 0, harmonic: 0, energy: 0, confidence: 0 }, reasons: [reason] };
}

function gentlePlan(plan: TransitionPlan, reason: string, overlapSeconds = 4): TransitionPlan {
  return { ...plan, kind: "crossfade", incomingPlaybackRate: 1, overlapSeconds, overlapBars: null,
    phraseAlignment: { ...plan.phraseAlignment, enabled: false },
    reasons: [reason, ...plan.reasons.filter(value => value && !value.startsWith("Bar length:") && !value.includes("Beat-matched") && !value.includes("end-of-track cut"))] };
}

export class PlaybackController {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private equalizerOutput: EqualizerOutput | null = null;
  private current: Deck | null = null;
  private handoff: Handoff | null = null;
  private queue: SequencingTrack[] = [];
  private state: PlaybackState = { ...INITIAL_PLAYBACK_STATE };
  private generation = 0;
  private preparation = 0;
  private nextSignature = "";
  private failed = new Set<number>();
  private disposed = false;
  private completedView: DeckVisualization | null = null;
  private timer: number;
  private previewReturn: { loaded: LoadedTrack; position: number; rate: number; label: DeckId; paused: boolean } | null = null;
  private previewEndsAt = 0;
  private preparationDone: Promise<void> = Promise.resolve();

  constructor(private readonly deps: PlaybackDependencies) {
    this.timer = (deps.setTimer ?? (callback => window.setInterval(callback, 100)))(() => this.tick());
  }

  private audio() {
    if (!this.context) {
      this.context = (this.deps.createContext ?? (() => new AudioContext()))();
      this.master = this.context.createGain(); this.master.gain.value = this.state.volume;
      this.equalizerOutput = new EqualizerOutput(this.context, this.state.equalizer);
      this.master.connect(this.equalizerOutput.input);
    }
    return this.context;
  }
  private emit() {
    this.state.output = this.state.status === "playing" && this.equalizerOutput ? this.equalizerOutput.meter() : { peakDb: -60, reductionDb: 0 };
    const now = this.context?.currentTime ?? 0;
    if (this.current) {
      this.state.position = Math.min(this.current.buffer.duration, Math.max(0, this.current.offset + Math.max(0, now - this.current.startAt) * this.current.rate));
      this.state.duration = this.current.buffer.duration;
    }
    this.state.transition = this.handoff ? {
      incomingId: this.handoff.incoming.track.id, kind: this.handoff.plan.kind,
      startsIn: Math.max(0, this.handoff.startAt - now), overlapSeconds: this.handoff.plan.overlapSeconds, overlapBars: this.handoff.plan.overlapBars ?? null,
      outgoingPosition: this.handoff.sourcePosition, mixing: now >= this.handoff.startAt,
      phraseAligned: this.handoff.plan.phraseAlignment.enabled,
      reasons: [...this.handoff.plan.reasons],
    } : null;
    this.state.decks = this.current ? [this.visualize(this.current, now)] : this.completedView ? [this.completedView] : [];
    if (this.handoff) this.state.decks.push(this.visualize(this.handoff.incoming, now));
    this.deps.onState({ ...this.state });
  }
  private visualize(deck: Deck, now: number): DeckVisualization {
    const incoming = this.handoff?.incoming === deck;
    const position = Math.min(deck.buffer.duration, Math.max(deck.offset, deck.offset + Math.max(0, now - deck.startAt) * deck.rate));
    const beats = deck.track.analysis_status === "analyzed" ? deck.beats : [];
    const index = beatIndexAt(beats, position);
    const mixing = this.handoff !== null && now >= this.handoff.startAt;
    let transitionWindow: DeckVisualization["transitionWindow"] = null;
    if (this.handoff) {
      const start = incoming ? deck.offset + (this.handoff.startAt - deck.startAt) * deck.rate : this.handoff.sourcePosition;
      transitionWindow = { start, end: Math.min(deck.buffer.duration, start + this.handoff.plan.overlapSeconds * deck.rate), kind: this.handoff.plan.kind };
    }
    return {
      id: deck.label, trackId: deck.track.id, filename: deck.track.filename,
      duration: deck.buffer.duration, position, rate: deck.rate,
      mode: this.state.status === "paused" ? "paused" : mixing ? "mixing" : incoming ? "ready" : "playing",
      peaks: deck.peaks, levels: deck.cues.levels, levelReference: deck.cues.reference, beats, confidence: deck.track.analysis_status === "analyzed" ? deck.track.confidence : null,
      beat: index === null ? null : index + 1, phrase: index === null ? null : Math.floor(index / 32) + 1,
      transitionWindow,
    };
  }
  private signature(track: SequencingTrack | undefined) {
    return track ? JSON.stringify([track.id, track.analysis_status, track.bpm, track.musical_key, track.energy, track.confidence]) : "";
  }
  private nextTrack() {
    if (!this.current) return undefined;
    const index = this.queue.findIndex(track => track.id === this.current!.track.id);
    return index < 0 ? undefined : this.queue.slice(index + 1).find(track => !this.failed.has(track.id));
  }
  setQueue(queue: readonly SequencingTrack[]) {
    this.queue = [...queue];
    this.failed = new Set([...this.failed].filter(id => queue.some(track => track.id === id)));
    if (this.state.trackId !== null && !queue.some(track => track.id === this.state.trackId)) { this.stop(); return; }
    if (this.current) {
      const updated = this.queue.find(track => track.id === this.current!.track.id);
      if (updated) this.current.track = updated;
      void this.prepareNext();
    }
  }
  private release(deck: Deck) {
    deck.source.onended = null;
    try { deck.source.stop(); } catch { /* already ended */ }
    deck.source.disconnect(); deck.stretch?.disconnect(); deck.gain.disconnect(); deck.trim.disconnect(); deck.bass.disconnect();
    deck.source.buffer = null;
    // Only the current and incoming deck retain decoded playback buffers.
  }
  private cancelHandoff() {
    const handoff = this.handoff;
    this.handoff = null;
    if (!handoff) return;
    this.release(handoff.incoming);
    if (this.current && this.context) {
      this.current.gain.gain.cancelScheduledValues(0);
      this.current.gain.gain.setValueAtTime(1, this.context.currentTime);
      this.current.bass.gain.cancelScheduledValues(0);
      this.current.bass.gain.setValueAtTime(0, this.context.currentTime);
      // A second stop call replaces the earlier scheduled fade-end stop.
      this.current.source.stop(this.current.endAt);
    }
  }
  private reset() {
    this.generation++; this.preparation++; this.nextSignature = "";
    this.cancelHandoff();
    if (this.current) this.release(this.current);
    this.current = null; this.completedView = null;
  }
  stop() {
    this.previewReturn = null; this.reset(); this.state = { ...INITIAL_PLAYBACK_STATE, shape: { ...this.state.shape }, volume: this.state.volume, equalizer: this.state.equalizer, overrides: { ...this.state.overrides } };
    this.emit();
  }
  setTransitionShape(shape: TransitionShape): boolean {
    if (!validShape(shape) || this.state.previewing || this.state.transition?.mixing) return false;
    this.state.shape = { ...shape };
    this.nextSignature = ''; this.emit(); void this.prepareNext(); return true;
  }
  setTransitionOverrides(patch: Partial<TransitionOverrides>): boolean {
    if (this.state.previewing) return false;
    if (this.handoff && this.context && this.context.currentTime >= this.handoff.startAt && this.context.currentTime < this.handoff.endAt) {
      this.state.notice = "The transition is already mixing. Change settings after this handoff."; this.emit(); return false;
    }
    const overrides = { ...this.state.overrides, ...patch };
    if (patch.overlapBars !== undefined && patch.overlapSeconds === undefined) overrides.overlapSeconds = null;
    if (patch.overlapSeconds !== undefined && patch.overlapBars === undefined) overrides.overlapBars = null;
    if (!["auto", "crossfade", "hard-cut"].includes(overrides.mode) || typeof overrides.tempoMatching !== "boolean" ||
      (overrides.overlapBars !== null && ![2, 4, 8, 16].includes(overrides.overlapBars)) ||
      (overrides.overlapBars !== null && overrides.overlapSeconds !== null) ||
      (overrides.overlapSeconds !== null && (!Number.isFinite(overrides.overlapSeconds) || overrides.overlapSeconds < 1 || overrides.overlapSeconds > 32))) {
      this.state.notice = "Choose 2, 4, 8, or 16 bars, 1–32 seconds, or Auto."; this.emit(); return false;
    }
    if (JSON.stringify(overrides) === JSON.stringify(this.state.overrides)) return true;
    this.state.overrides = overrides; this.state.notice = "";
    this.emit(); void this.prepareNext(); return true;
  }
  setEqualizer(value: EqualizerSettings): boolean {
    const settings = validEqualizer(value);
    if (!settings) return false;
    this.state.equalizer = settings; this.equalizerOutput?.apply(settings); this.emit(); return true;
  }
  setVolume(value: number) {
    if (!Number.isFinite(value)) return;
    this.state.volume = Math.max(0, Math.min(1, value));
    if (this.master && this.context) this.master.gain.setValueAtTime(this.state.volume, this.context.currentTime);
    this.emit();
  }
  async pause() {
    if (!this.context || this.state.status !== "playing") return;
    this.state.status = "paused"; this.emit();
    await this.context.suspend();
    this.emit();
  }
  async play(id?: number, paused = false) {
    if (this.disposed) return;
    if (this.state.status === "paused" && (id === undefined || id === this.state.trackId)) {
      if (paused) await this.audio().suspend(); else await this.audio().resume();
      if (this.current && !this.disposed) { this.state.status = paused ? "paused" : "playing"; this.emit(); }
      return;
    }
    const track = this.queue.find(track => track.id === (id ?? this.state.trackId)) ?? (id === undefined ? this.queue[0] : undefined);
    if (!track) return;
    if (this.state.status === "playing" && this.state.trackId === track.id) return;
    this.reset(); this.failed.delete(track.id);
    const generation = this.generation;
    this.state = { ...this.state, status: "loading", trackId: track.id, position: 0, duration: 0, notice: "" };
    this.emit();
    try {
      const context = this.audio(); if (paused) await context.suspend(); else await context.resume();
      const loaded = await this.load(track, generation);
      if (!loaded || generation !== this.generation) return;
      this.current = this.createDeck(loaded, context.currentTime + 0.03, 0, 1, 1, null);
      this.state.status = paused ? "paused" : "playing"; this.emit(); void this.prepareNext();
    } catch (error) {
      if (generation !== this.generation) return;
      this.reset(); this.state.status = "error"; this.state.notice = `Unable to play ${track.filename}: ${error instanceof Error ? error.message : String(error)}`;
      this.emit();
    }
  }
  private async load(track: SequencingTrack, generation: number): Promise<LoadedTrack | null> {
    const file = await this.deps.load(track.id);
    if (generation !== this.generation || this.disposed) return null;
    let hash = '';
    if (this.deps.analyzeSections) {
      try { hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', file.bytes)), b=>b.toString(16).padStart(2,'0')).join(''); }
      catch { /* Cache unavailable: still analyze in the background worker. */ }
    }
    if (generation !== this.generation || this.disposed) return null;
    const buffer = await this.audio().decodeAudioData(file.bytes);
    if (generation !== this.generation || this.disposed) return null;
    const beats = file.beatTicks.filter(tick => Number.isFinite(tick) && tick >= 0 && tick < buffer.duration);
    // Bounded edge analysis is reused by previews, seeks and replanning on this buffer.
    let sections: SectionAnalysis | null = null;
    try { sections = await this.deps.analyzeSections?.(buffer, hash) ?? null; } catch { /* Unsupported audio retains the existing cue fallback. */ }
    if (generation !== this.generation || this.disposed) return null;
    return { track, buffer, sections, peaks: buildWaveform(buffer), cues: analyzeAudioCues(buffer), beats: beats.every((tick, index) => index === 0 || tick > beats[index - 1]) ? beats : [] };
  }
  private createDeck(loaded: LoadedTrack, startAt: number, offset: number, rate: number, volume: number, stretch: AudioNode | null, label: DeckId = "A"): Deck {
    const context = this.audio(), source = context.createBufferSource(), gain = context.createGain();
    source.buffer = loaded.buffer; source.playbackRate.setValueAtTime(rate, startAt);
    const trim = context.createGain(), bass = context.createBiquadFilter();
    trim.gain.value = levelTrim(loaded.cues);
    bass.type = "lowshelf"; bass.frequency.value = 180; bass.gain.setValueAtTime(0, startAt);
    gain.gain.setValueAtTime(volume, startAt);
    gain.connect(bass); bass.connect(trim); trim.connect(this.master!);
    if (stretch) { source.connect(stretch); stretch.connect(gain); } else source.connect(gain);
    const deck: Deck = { ...loaded, label, source, gain, trim, bass, stretch, startAt, offset, rate, endAt: startAt + (loaded.buffer.duration - offset) / rate };
    source.onended = () => this.ended(deck);
    source.start(startAt, offset);
    return deck;
  }
  private prepareNext() { this.preparationDone = this.prepareNextInternal(); return this.preparationDone; }
  private async prepareNextInternal() {
    const outgoing = this.current, next = this.nextTrack();
    if (!outgoing || this.disposed || this.state.previewing) return;
    const signature = this.signature(outgoing.track) + ":" + this.signature(next) + ":" + JSON.stringify(this.state.overrides) + ":" + JSON.stringify(this.state.shape);
    if (signature === this.nextSignature) return;
    this.nextSignature = signature;
    const preparation = ++this.preparation, generation = this.generation;
    this.cancelHandoff(); this.emit();
    if (!next) return;
    let stretch: AudioNode | null = null;
    const valid = () => preparation === this.preparation && generation === this.generation && outgoing === this.current && !this.disposed;
    try {
      const loaded = await this.load(next, generation);
      if (!loaded || !valid()) return;
      const fromMetadata = sequencingMetadata(outgoing.track), to = sequencingMetadata(next);
      const from = fromMetadata ? { ...fromMetadata, bpm: fromMetadata.bpm * outgoing.rate } : null;
      const overrides = { ...this.state.overrides };
      // Match the tempo actually heard on the outgoing deck, including its current rate.
      let plan = from && to ? decideTransition(from, to)
        : gentlePlan(cutPlan(""), "Analysis unavailable; gentle crossfade at original tempos.");
      plan = applyTransitionOverrides(plan, from, to, overrides);
      if (this.state.shape.style === 'fade' && plan.kind === 'crossfade') {
        plan = gentlePlan(plan, 'Fade blends at original tempo.', plan.overlapSeconds);
      }
      const manualBars = overrides.overlapBars !== null && from && (from.analysisConfidence ?? 0) >= .35 && reliableGrid(outgoing.beats) ? overrides.overlapBars : null;
      const fallbackOverlap = () => manualBars && from ? manualBars * 240 / from.bpm : overrides.overlapBars !== null ? 4 : overrides.mode === "crossfade" ? plan.overlapSeconds : overrides.overlapSeconds ?? 4;
      if (plan.kind === "crossfade" && plan.phraseAlignment.enabled && (!reliableGrid(outgoing.beats) || !reliableGrid(loaded.beats))) {
        plan = gentlePlan(plan, "Detected beat grid unavailable or irregular; gentle crossfade at original tempos.", fallbackOverlap());
      }
      if (plan.kind === "crossfade" && needsPitchCorrection(plan.incomingPlaybackRate)) {
        try {
          if (!this.deps.createStretch) throw new Error("Pitch correction is unavailable");
          stretch = await this.deps.createStretch(this.audio(), plan.incomingPlaybackRate);
        } catch {
          plan = gentlePlan(plan, "Pitch correction unavailable; gentle crossfade at original tempo.", fallbackOverlap());
        }
        if (!valid()) { stretch?.disconnect(); return; }
      }
      if (overrides.overlapBars !== null && !manualBars && plan.kind === "crossfade") {
        plan = gentlePlan(plan, "Outgoing beat grid or tempo is unreliable; requested bars fall back to a 4s blend.");
        stretch?.disconnect(); stretch = null;
      }
      const now = this.audio().currentTime;
      let startAt = outgoing.endAt, offset = 0;
      const outgoingBars = barBeats(outgoing.cues, outgoing.beats), incomingBars = barBeats(loaded.cues, loaded.beats);
      const boundaryFor = (seconds: number, preroll: number) => lastPhraseBoundary(
        plan.overlapBars ? outgoingBars : outgoing.beats, outgoing.offset, outgoing.startAt, outgoing.rate,
        now + .5 + preroll, outgoing.startAt + (outgoing.cues.exit - outgoing.offset) / outgoing.rate - seconds,
        plan.overlapBars ? 1 : 32);
      const automaticBars = overrides.overlapBars === null && overrides.overlapSeconds === null;
      if (plan.overlapBars && automaticBars && from) {
        const requested = plan.overlapBars;
        for (const bars of [16, 8, 4, 2] as const) {
          if (bars > requested) continue;
          const seconds = bars * 240 / from.bpm;
          if (boundaryFor(seconds, stretch ? .35 : 0) !== null && (loaded.cues.exit - loaded.cues.entry) / plan.incomingPlaybackRate >= seconds + (stretch ? .35 : 0)) {
            plan = { ...plan, overlapBars: bars, overlapSeconds: seconds };
            if (bars < requested) plan.reasons.unshift(`Shortened Auto from ${requested} to ${bars} bars to fit the remaining audio.`);
            break;
          }
        }
      }
      if (plan.kind === "crossfade") {
        // End the blend before the recording's already faded/silent tail.
        const audibleEndAt = outgoing.startAt + (outgoing.cues.exit - outgoing.offset) / outgoing.rate;
        const preroll = stretch ? 0.35 : 0;
        const boundary = plan.phraseAlignment.enabled ? boundaryFor(plan.overlapSeconds, preroll) : null;
        const firstBeat = (plan.overlapBars ? incomingBars : loaded.beats).find(beat => beat >= loaded.cues.entry + preroll * plan.incomingPlaybackRate);
        offset = plan.phraseAlignment.enabled && firstBeat !== undefined ? Math.max(0, firstBeat - preroll * plan.incomingPlaybackRate) : 0;
        const enoughIncoming = (loaded.buffer.duration - offset) / plan.incomingPlaybackRate >= plan.overlapSeconds + preroll;
        if (plan.phraseAlignment.enabled && (boundary === null || firstBeat === undefined || !enoughIncoming)) {
          plan = gentlePlan(plan, "Beat-matched overlap cannot fit; gentle crossfade at original tempo.", fallbackOverlap());
          stretch?.disconnect(); stretch = null; offset = 0;
        }
        if (plan.phraseAlignment.enabled) startAt = boundary!;
        else if (audibleEndAt - plan.overlapSeconds >= now + 0.5 && loaded.cues.exit - loaded.cues.entry >= plan.overlapSeconds) {
          startAt = Math.min(outgoing.endAt, audibleEndAt) - plan.overlapSeconds;
          offset = loaded.cues.entry;
        } else {
          plan = cutPlan("Not enough remaining overlap audio; using an end-of-track cut.");
          stretch?.disconnect(); stretch = null; offset = 0;
        }
        if (plan.kind === "crossfade") {
          if (outgoing.cues.silent || loaded.cues.silent) {
            plan = cutPlan("No audible overlap remains at this position; using an end-of-track cut.");
            stretch?.disconnect(); stretch = null; offset = 0; startAt = outgoing.endAt;
          } else if (outgoing.cues.exit < outgoing.buffer.duration - 0.2 || loaded.cues.entry > 0.2) {
            plan = { ...plan, reasons: ["Crossfade uses audible outro/intro cues to avoid quiet tails and leading silence.", ...plan.reasons] };
          }
        }
      }
      if (plan.kind === "crossfade") {
        if (manualBars) plan.overlapBars = manualBars;
        let preroll = stretch ? .35 : 0;
        const choose = () => {
          const input = { outgoing: outgoing.cues, incoming: loaded.cues,
          outgoingBeats: outgoing.beats, incomingBeats: loaded.beats,
          outgoingRate: outgoing.rate, incomingRate: plan.incomingPlaybackRate, overlap: plan.overlapSeconds,
          minimumOutgoing: outgoing.offset + (now + .5 + preroll - outgoing.startAt) * outgoing.rate,
          fallbackOutgoing: outgoing.offset + (startAt - outgoing.startAt) * outgoing.rate,
          fallbackIncoming: offset + preroll * plan.incomingPlaybackRate,
          beatMatched: plan.phraseAlignment.enabled };
          const curves = transitionCurves(this.state.shape);
          const sections = outgoing.sections && loaded.sections ? selectSectionPlacement({
            outgoing: { cues: outgoing.cues, sections: outgoing.sections, beats: outgoing.beats, metadata: fromMetadata },
            incoming: { cues: loaded.cues, sections: loaded.sections, beats: loaded.beats, metadata: to },
            outgoingRate: outgoing.rate, minimumOutgoing: input.minimumOutgoing,
            overlapSeconds: plan.overlapSeconds,
            gains: phase => {
              const position = phase * 63, i = Math.min(62, Math.floor(position)), t = position - i;
              return [curves.outgoing[i] * (1-t) + curves.outgoing[i+1] * t,
                curves.incoming[i] * (1-t) + curves.incoming[i+1] * t];
            }
          }, input) : null;
          return sections ?? selectMix(input);
        };
        let choice = choose();
        if (!choice && plan.phraseAlignment.enabled && plan.overlapBars && automaticBars && from) {
          const requested = plan.overlapBars;
          for (const bars of [8, 4, 2] as const) {
            if (bars >= requested) continue;
            const seconds = bars * 240 / from.bpm, boundary = boundaryFor(seconds, preroll);
            if (boundary === null) continue;
            plan = { ...plan, overlapBars: bars, overlapSeconds: seconds }; startAt = boundary;
            choice = choose();
            if (choice) { plan.reasons.unshift(`Shortened Auto to ${bars} bars for a sustained audible overlap.`); break; }
          }
        }
        if (!choice && plan.phraseAlignment.enabled) {
          plan = gentlePlan(plan, "No sustained phrase overlap; trying a gentle crossfade at original tempo.", fallbackOverlap());
          stretch?.disconnect(); stretch = null; preroll = 0;
          startAt = outgoing.startAt + (outgoing.cues.exit - outgoing.offset) / outgoing.rate - plan.overlapSeconds;
          offset = loaded.cues.entry;
          choice = choose();
        }
        if (choice) {
          if (manualBars) plan.overlapBars = manualBars;
          startAt = outgoing.startAt + (choice.outgoing - outgoing.offset) / outgoing.rate;
          offset = choice.incoming - preroll * plan.incomingPlaybackRate;
          plan = { ...plan, reasons: [...plan.reasons.filter(reason => !reason.startsWith("Bar length:")),
            ...(plan.overlapBars ? [`Bar length: ${plan.overlapBars} outgoing bars in 4/4 (${plan.overlapSeconds.toFixed(2)}s).`] : []),
            `Compared ${choice.candidates} audible entry/exit pairs${choice.estimatedPhrase ? " using estimated bar and phrase boundaries" : " using acoustic boundaries"}.`,
            `RMS level balancing; ${this.state.shape.bass === 'off' ? 'original bass on both decks' : this.state.shape.bass === 'midpoint' ? 'bass handover around the midpoint' : 'gradual bass handover across the overlap'}.`] };
        } else {
          plan = cutPlan("No sustained audible overlap found; using an end-of-track cut.");
          stretch?.disconnect(); stretch = null; offset = 0; startAt = outgoing.endAt;
        }
      }
      if (!valid()) { stretch?.disconnect(); return; }
      // If decoding finished after the outgoing track ended, the ended handler will advance.
      if (startAt < now + 0.03) { stretch?.disconnect(); this.nextSignature = ""; return; }
      const actualPreroll = stretch ? 0.35 : 0;
      const incoming = this.createDeck(loaded, startAt - actualPreroll, offset, plan.incomingPlaybackRate, plan.kind === "crossfade" ? 0 : 1, stretch, outgoing.label === "A" ? "B" : "A");
      const endAt = startAt + plan.overlapSeconds;
      this.handoff = { incoming, plan, startAt, endAt, sourcePosition: outgoing.offset + (startAt - outgoing.startAt) * outgoing.rate };
      if (plan.kind === "crossfade") {
        this.scheduleShape(outgoing, incoming, startAt, plan.overlapSeconds);
        outgoing.source.stop(endAt);
      }
      this.emit();
    } catch (error) {
      stretch?.disconnect();
      if (!valid()) return;
      this.failed.add(next.id); this.nextSignature = "";
      this.state.notice = `Skipping ${next.filename}: ${error instanceof Error ? error.message : String(error)}`;
      this.emit(); void this.prepareNext();
    }
  }
  private scheduleShape(outgoing: Deck, incoming: Deck, startAt: number, seconds: number) {
    const curves = transitionCurves(this.state.shape);
    outgoing.gain.gain.setValueCurveAtTime(curves.outgoing, startAt, seconds);
    incoming.gain.gain.setValueCurveAtTime(curves.incoming, startAt, seconds);
    incoming.bass.gain.setValueAtTime(curves.incomingBass[0], incoming.startAt);
    outgoing.bass.gain.setValueCurveAtTime(curves.outgoingBass, startAt, seconds);
    incoming.bass.gain.setValueCurveAtTime(curves.incomingBass, startAt, seconds);
  }
  async preparePreview(id?: number) { await this.play(id, true); await this.preparationDone; }
  /** Audition the exact prepared pair, then restore the original position and pause state. */
  async previewTransition(): Promise<boolean> {
    if (!this.current || !this.handoff || this.state.previewing || this.state.transition?.mixing) return false;
    const current = this.current, handoff = this.handoff;
    const saved = { loaded: { ...current }, position: this.state.position, rate: current.rate, label: current.label, paused: this.state.status !== 'playing' };
    const incomingLoaded = { ...handoff.incoming }, plan = handoff.plan;
    const preroll = handoff.startAt - handoff.incoming.startAt;
    const lead = Math.min(3, handoff.sourcePosition / current.rate);
    const offset = handoff.sourcePosition - lead * current.rate;
    this.reset(); this.previewReturn = saved; this.state.previewing = true;
    const generation = this.generation;
    this.state.status = 'loading'; this.emit();
    let outgoingStretch: AudioNode | null = null, incomingStretch: AudioNode | null = null;
    try {
      const context = this.audio();
      if (needsPitchCorrection(current.rate)) outgoingStretch = await this.deps.createStretch!(context, current.rate);
      if (needsPitchCorrection(plan.incomingPlaybackRate)) incomingStretch = await this.deps.createStretch!(context, plan.incomingPlaybackRate);
      if (generation !== this.generation || this.disposed) { outgoingStretch?.disconnect(); incomingStretch?.disconnect(); return false; }
      await context.resume();
      if (generation !== this.generation || this.disposed) { outgoingStretch?.disconnect(); incomingStretch?.disconnect(); return false; }
      const start = context.currentTime + .4, startAt = start + lead, endAt = startAt + plan.overlapSeconds;
      this.current = this.createDeck(saved.loaded, start, offset, current.rate, 1, outgoingStretch, current.label);
      const incoming = this.createDeck(incomingLoaded, startAt - preroll, incomingLoaded.offset, plan.incomingPlaybackRate, plan.kind === 'crossfade' ? 0 : 1, incomingStretch, incomingLoaded.label);
      this.handoff = { incoming, plan, startAt, endAt, sourcePosition: handoff.sourcePosition };
      if (plan.kind === 'crossfade') { this.scheduleShape(this.current, incoming, startAt, plan.overlapSeconds); this.current.source.stop(endAt); }
      this.previewEndsAt = Math.min(endAt + 2, incoming.endAt);
      this.state.status = 'playing'; this.emit(); return true;
    } catch (error) {
      outgoingStretch?.disconnect(); incomingStretch?.disconnect();
      if (generation !== this.generation) return false;
      await this.stopPreview(); this.state.notice = 'Unable to preview this transition. Try playing the mix again.'; this.emit(); return false;
    }
  }
  async stopPreview() {
    const saved = this.previewReturn;
    if (!saved) return;
    this.previewReturn = null; this.reset(); this.state.previewing = false;
    const generation = this.generation;
    this.state.status = 'loading'; this.emit();
    let stretch: AudioNode | null = null;
    try {
      const context = this.audio();
      if (needsPitchCorrection(saved.rate)) stretch = await this.deps.createStretch!(context, saved.rate);
      if (generation !== this.generation || this.disposed) { stretch?.disconnect(); return; }
      if (saved.paused) await context.suspend(); else await context.resume();
      if (generation !== this.generation || this.disposed) { stretch?.disconnect(); return; }
      this.current = this.createDeck(saved.loaded, context.currentTime + .03, saved.position, saved.rate, 1, stretch, saved.label);
      this.state.trackId = saved.loaded.track.id; this.state.status = saved.paused ? 'paused' : 'playing'; this.emit(); await this.prepareNext();
    } catch {
      stretch?.disconnect(); if (generation !== this.generation) return;
      this.stop(); this.state.notice = 'Preview stopped. Press Play to resume the mix.'; this.emit();
    }
  }
  private promote() {
    const handoff = this.handoff;
    if (!handoff) return;
    this.handoff = null;
    if (this.current) this.release(this.current);
    this.current = handoff.incoming;
    this.state.trackId = this.current.track.id; this.state.notice = "";
    this.nextSignature = ""; this.emit(); void this.prepareNext();
  }
  private ended(deck: Deck) {
    if (deck !== this.current || this.state.previewing) return;
    if (this.handoff) { this.promote(); return; }
    const next = this.nextTrack();
    if (next) { void this.play(next.id); return; }
    this.state.position = deck.buffer.duration; this.state.duration = deck.buffer.duration;
    this.completedView = { ...this.visualize(deck, deck.endAt), mode: "ended", position: deck.buffer.duration, transitionWindow: null };
    this.release(deck); this.current = null; this.preparation++;
    this.state.status = "ended"; this.emit();
  }
  private tick() {
    if (this.disposed) return;
    if (this.state.previewing) {
      if (this.state.status === 'playing' && this.audio().currentTime >= this.previewEndsAt) void this.stopPreview();
      else this.emit();
      return;
    }
    if (this.state.status === "playing" && this.handoff && this.audio().currentTime >= this.handoff.endAt) this.promote();
    if (this.state.status === "playing") this.emit();
  }
  async seek(position: number) {
    const outgoing = this.current;
    if (!outgoing || !Number.isFinite(position)) return;
    const paused = this.state.status === "paused", rate = outgoing.rate;
    const offset = Math.max(0, Math.min(position, Math.max(0, outgoing.buffer.duration - 0.05)));
    const loaded: LoadedTrack = { track: outgoing.track, buffer: outgoing.buffer, beats: outgoing.beats, peaks: outgoing.peaks, cues: outgoing.cues, sections: outgoing.sections };
    this.reset(); const generation = this.generation;
    let stretch: AudioNode | null = null;
    try {
      if (needsPitchCorrection(rate)) stretch = await this.deps.createStretch?.(this.audio(), rate) ?? null;
      if (generation !== this.generation || this.disposed) { stretch?.disconnect(); return; }
      this.current = this.createDeck(loaded, this.audio().currentTime + 0.03, offset, stretch || !needsPitchCorrection(rate) ? rate : 1, 1, stretch, outgoing.label);
      this.state.status = paused ? "paused" : "playing"; this.emit(); void this.prepareNext();
    } catch (error) {
      stretch?.disconnect(); if (generation !== this.generation) return;
      this.state.status = "error"; this.state.notice = `Unable to seek: ${error instanceof Error ? error.message : String(error)}`; this.emit();
    }
  }
  async next() {
    const index = this.queue.findIndex(track => track.id === this.state.trackId);
    const next = this.queue[index + 1];
    if (next) await this.play(next.id); else this.stop();
  }
  async previous() {
    if (this.current && this.state.position > 3) { await this.seek(0); return; }
    const index = this.queue.findIndex(track => track.id === this.state.trackId);
    const previous = this.queue[Math.max(0, index - 1)];
    if (previous && previous.id !== this.state.trackId) await this.play(previous.id);
    else if (this.current) await this.seek(0);
  }
  async dispose() {
    this.disposed = true; this.stop();
    (this.deps.clearTimer ?? (id => window.clearInterval(id)))(this.timer);
    this.equalizerOutput?.dispose(); this.master?.disconnect();
    await this.context?.close();
  }
}
