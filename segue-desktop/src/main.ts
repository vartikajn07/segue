import { SectionService } from "./section-service";
import { readMixes, trackIdentity, type SavedMix } from './mixes';
import { DEFAULT_SHAPE, type TransitionShape } from './transition-shape';
import { DEFAULT_EQ, EQ_FREQUENCIES, EQ_PRESETS, eqHeadroom, readEqualizer, type EqualizerSettings } from "./equalizer";
import "zone.js";
import { DEFAULT_TRANSITION_OVERRIDES } from "./transition-overrides";
import type { TransitionOverrides } from "./transition-overrides";
import { WaveformComponent } from "./waveform.component";
import { PlaybackController, INITIAL_PLAYBACK_STATE } from "./playback";
import type { DeckId, PlaybackState } from "./playback";
import { createPitchCorrector } from "./playback-worklet";
import { autoOrderQueue, rankNextTracks, sequencingMetadata, transitionBetween } from "./sequencing";
import type { TransitionPlan } from "../../decision-engine/src/types";
import { toCamelot } from "../../decision-engine/src/camelot";
import { bootstrapApplication } from "@angular/platform-browser";
import { DatePipe } from "@angular/common";
import { Component, AfterViewInit, OnDestroy, OnInit, computed, signal, ElementRef, ViewChild } from "@angular/core";

@Component({
  selector: "app-root", standalone: true, imports: [DatePipe, WaveformComponent],
  templateUrl: './app.html',
})
export class AppComponent implements OnInit, AfterViewInit, OnDestroy {
  readonly tracks = signal<TrackSummary[]>([]); readonly roots = signal<LibraryRoot[]>([]); readonly queue = signal<TrackSummary[]>([]); readonly searchQuery = signal(""); readonly currentTrackId = signal<number | null>(null); readonly busy = signal(false); readonly status = signal("Choose a folder to begin."); readonly analysisTrackName = signal<string | null>(null); private unsubscribe?: () => void; private analysisInFlight = false; private readonly analysisWorker = new Worker(new URL("assets/analysis.worker.js", document.baseURI), { type: "classic" });
  readonly playback = signal<PlaybackState>({ ...INITIAL_PLAYBACK_STATE });
  private readonly sections = new SectionService();
  private readonly player = new PlaybackController({
    analyzeSections: (buffer, hash) => this.sections.analyze(buffer, hash),
    load: id => window.segue.readTrackForPlayback(id), createStretch: createPitchCorrector,
    onState: state => {
      const ended = state.status === 'ended' && this.playback().status !== 'ended';
      this.playback.set(state);
      if (ended && this.repeatQueue() && this.queue().length) queueMicrotask(() => {
        if (this.repeatQueue() && this.playback().status === 'ended') void this.player.play(this.queue()[0]?.id);
      });
      if (state.trackId !== null && state.trackId !== this.currentTrackId()) {
        this.previousQueueOrder.set(null); this.currentTrackId.set(state.trackId);
      }
    },
  });
  readonly view = signal<'mix' | 'library' | 'discover' | 'eq' | 'playlists'>('mix');
  importantStatus() { return /failed|could not|unable|unavailable/i.test(this.status()) ? this.status() : ''; }
  readonly userName = signal('');
  readonly nameDraft = signal('');
  readonly nameError = signal('');
  @ViewChild('welcomeDialog') welcomeDialog?: ElementRef<HTMLDialogElement>;
  ngAfterViewInit() {
    try {
      const name = localStorage.getItem('segue.user-name.v1');
      if (name?.trim()) this.userName.set(name.trim().slice(0,60));
    } catch { /* The prompt can still open if local storage is unavailable. */ }
    if (!this.userName()) this.welcomeDialog?.nativeElement.showModal();
  }
  saveUserName(event: Event) {
    event.preventDefault();
    const name = this.nameDraft().trim().replace(/\s+/g, ' ').slice(0,60);
    if (!name) { this.nameError.set('Please enter your name.'); return; }
    try { localStorage.setItem('segue.user-name.v1', name); }
    catch { this.nameError.set('Could not save your name. Please try again, or choose Not now.'); return; }
    this.userName.set(name); this.nameError.set('');
    this.welcomeDialog?.nativeElement.close();
  }
  readonly trackMenu = signal<number | null>(null);
  readonly repeatQueue = signal(false);
  shuffleQueue() {
    if (this.controlsLocked()) return;
    const items = [...this.queue()], current = items.findIndex(t => t.id === this.playback().trackId);
    const start = Math.max(0, current + 1);
    for (let i = items.length - 1; i > start; i--) {
      const j = start + Math.floor(Math.random() * (i - start + 1));
      [items[i], items[j]] = [items[j], items[i]];
    }
    this.queue.set(items); this.player.setQueue(items);
  }
  readonly mixName = signal('My mix');
  readonly mixId = signal<string | null>(null);
  readonly savedMixes = signal<SavedMix[]>([]);
  readonly queueEditing = signal(false);
  readonly menuOpen = signal(false);
  readonly previewBusy = signal(false);
  readonly pendingBars = signal('auto');
  @ViewChild('lengthDialog') lengthDialog?: ElementRef<HTMLDialogElement>;
  @ViewChild('mixDialog') mixDialog?: ElementRef<HTMLDialogElement>;
  private dialogOpener: HTMLElement | null = null;
  readonly styles = ['auto', 'fade', 'rise', 'blend'] as const;
  identity(filename: string) { return trackIdentity(filename); }
  cover(_index: number) { return 'assets/design/track-placeholder.svg'; }
  outgoingTrack(): TrackSummary | null { return this.currentTrack() ?? this.queue()[0] ?? null; }
  incomingTrack(): TrackSummary | null {
    const transition = this.playback().transition;
    if (transition) return this.queue().find(t => t.id === transition.incomingId) ?? null;
    return this.queue()[this.queue().findIndex(t => t.id === this.outgoingTrack()?.id) + 1] ?? null;
  }
  visualFor(track: TrackSummary | null) { return this.playback().decks.find(d => d.trackId === track?.id) ?? null; }
  controlsLocked() { return this.previewBusy() || this.playback().previewing || !!this.playback().transition?.mixing || this.playback().status === 'loading'; }
  mixMinutes() { return Math.round(this.queue().reduce((sum, t) => sum + (t.duration_seconds ?? 0), 0) / 60); }
  lengthLabel() {
    const o = this.playback().overrides, t = this.playback().transition;
    if (o.mode === 'hard-cut') return 'Cut';
    if (o.overlapBars) return o.overlapBars + ' bars';
    if (o.overlapSeconds) return o.overlapSeconds + ' seconds';
    return t ? (t.overlapBars ? t.overlapBars + ' bars' : t.overlapSeconds + ' seconds') : 'Auto length';
  }
  durationGuidance(selection?: string) {
    const t = this.playback().transition, outgoing = this.outgoingTrack();
    if (!selection && t) return t.kind === 'hard-cut' ? 'End-of-track cut · no overlap.' : `${this.overlapLabel(t)} · ${t.phraseAligned ? 'beat-matched' : 'original tempos'}.`;
    const bars = selection?.startsWith('bars:') ? Number(selection.slice(5)) : this.playback().overrides.overlapBars;
    const bpm = (outgoing?.bpm ?? 0) * (this.visualFor(outgoing)?.rate ?? 1);
    if (bars && bpm) return `About ${(bars * 240 / bpm).toFixed(1)} seconds at ${Math.round(bpm)} BPM.`;
    return 'Auto finds an audible overlap for these tracks.';
  }
  openLength() {
    this.pendingBars.set(String(this.overlapSelection()));
    this.dialogOpener = document.activeElement as HTMLElement;
    this.lengthDialog?.nativeElement.showModal();
  }
  closeDialog(dialog: HTMLDialogElement) { dialog.close(); this.dialogOpener?.focus(); }
  applyLength() { this.setTransitionOverlap(this.pendingBars()); this.closeDialog(this.lengthDialog!.nativeElement); }
  showMixes() { this.menuOpen.set(false); this.dialogOpener = document.activeElement as HTMLElement; this.mixDialog?.nativeElement.showModal(); }
  setStyle(style: TransitionShape['style']) {
    if (this.controlsLocked()) return;
    this.player.setTransitionShape({ ...this.playback().shape, style });
    this.player.setTransitionOverrides({ mode: style === 'auto' ? 'auto' : 'crossfade' });
  }
  setShape(key: 'volume' | 'bass', value: string) { this.player.setTransitionShape({ ...this.playback().shape, [key]: value } as TransitionShape); }
  async previewTransition() {
    if (this.previewBusy()) return;
    if (this.playback().previewing) { this.previewBusy.set(true); try { await this.player.stopPreview(); } finally { this.previewBusy.set(false); } return; }
    this.previewBusy.set(true);
    try {
      if (!this.playback().transition) await this.player.preparePreview(this.outgoingTrack()?.id);
      if (!await this.player.previewTransition()) this.status.set('Preview needs two playable tracks and a prepared transition.');
    } finally { this.previewBusy.set(false); }
  }
  newMix() {
    if (this.controlsLocked()) return;
    // Preserve the current draft before clearing it.
    if (this.queue().length && !this.saveMix()) return;
    this.player.stop(); this.clearQueue(); this.mixId.set(null); this.mixName.set('My mix');
    this.player.setTransitionOverrides({ ...DEFAULT_TRANSITION_OVERRIDES }); this.player.setTransitionShape({ ...DEFAULT_SHAPE });
    this.view.set('library'); this.menuOpen.set(false); this.status.set('New mix ready. Add tracks from your library.');
  }
  saveMix(): boolean {
    if (!this.queue().length) return false;
    const mix: SavedMix = { id: this.mixId() ?? crypto.randomUUID(), name: this.mixName().trim().slice(0, 100) || 'Untitled mix',
      paths: this.queue().map(t => t.file_path), overrides: { ...this.playback().overrides }, shape: { ...this.playback().shape }, updatedAt: new Date().toISOString() };
    const mixes = [mix, ...this.savedMixes().filter(m => m.id !== mix.id)];
    try { localStorage.setItem('segue.mixes.v1', JSON.stringify(mixes)); }
    catch { this.status.set('Could not save this mix. Your queue is still here; free device storage and try again.'); return false; }
    this.savedMixes.set(mixes); this.mixId.set(mix.id); this.mixName.set(mix.name); this.status.set(`Saved “${mix.name}” on this device.`); return true;
  }
  openMix(mix: SavedMix) {
    if (this.controlsLocked()) return;
    if (this.queue().length && mix.id !== this.mixId() && !this.saveMix()) return;
    this.player.stop(); const byPath = new Map(this.tracks().map(t => [t.file_path, t]));
    const tracks = [...new Set(mix.paths)].flatMap(p => byPath.has(p) ? [byPath.get(p)!] : []);
    this.queue.set(tracks); this.currentTrackId.set(null); this.previousQueueOrder.set(null); this.syncPlaybackQueue();
    this.player.setTransitionOverrides(mix.overrides); this.player.setTransitionShape(mix.shape);
    this.mixId.set(mix.id); this.mixName.set(mix.name); this.view.set('mix');
    this.closeDialog(this.mixDialog!.nativeElement);
    this.status.set(`Opened “${mix.name}”.${mix.paths.length > tracks.length ? ' Some tracks are unavailable; add their music folders to restore them.' : ''}`);
  }
  moveQueue(index: number, delta: number) {
    if (this.controlsLocked()) return;
    const next = index + delta, queue = [...this.queue()];
    if (next < 0 || next >= queue.length) return;
    [queue[index], queue[next]] = [queue[next], queue[index]];
    this.previousQueueOrder.set(null); this.queue.set(queue); this.syncPlaybackQueue();
  }
  readonly eqFrequencies = EQ_FREQUENCIES;
  readonly eqPresetNames = Object.keys(EQ_PRESETS);
  readonly eqSaveNotice = signal('');
  eqPresetName() { return this.eqPresetNames.find(name => EQ_PRESETS[name].every((gain, i) => gain === this.playback().equalizer.bands[i])) ?? 'Custom'; }
  headroom() { return eqHeadroom(this.playback().equalizer); }
  changeEq(patch: Partial<EqualizerSettings>) {
    if (!this.player.setEqualizer({ ...this.playback().equalizer, ...patch })) return;
    try { localStorage.setItem('segue.eq.v1', JSON.stringify(this.playback().equalizer)); this.eqSaveNotice.set(''); }
    catch { this.eqSaveNotice.set('EQ is active, but settings could not be saved on this device.'); }
  }
  changeEqBand(index: number, gain: number) { const bands = [...this.playback().equalizer.bands]; bands[index] = gain; this.changeEq({ bands }); }
  applyEqPreset(name: string) { if (EQ_PRESETS[name]) this.changeEq({ bands: [...EQ_PRESETS[name]] }); }
  resetEq() { this.changeEq({ ...DEFAULT_EQ, bands: [...DEFAULT_EQ.bands] }); }
  playbackTime(value: number) { const seconds = Math.max(0, Math.floor(value)); return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`; }
  deckVisual(id: DeckId) { return this.playback().decks.find(deck => deck.id === id) ?? null; }
  canSeekDeck(id: DeckId) { const deck = this.deckVisual(id); return Boolean(deck && deck.trackId === this.playback().trackId && (this.playback().status === "playing" || this.playback().status === "paused")); }
  volumePercent() { return Math.round(this.playback().volume * 100); }
  incomingTrackName(id: number) { return this.queue().find(track => track.id === id)?.filename ?? "next track"; }
  async togglePlayback() { if (this.playback().status === "playing") await this.player.pause(); else await this.player.play(this.currentTrackId() ?? undefined); }
  stopPlayback() { this.player.stop(); }
  async nextPlayback() { if (this.playback().trackId === null) { await this.player.play(this.currentTrackId() ?? this.queue()[0]?.id); return; } await this.player.next(); }
  async previousPlayback() { await this.player.previous(); }
  async seekPlayback(value: string) { await this.player.seek(Number(value)); }
  setPlaybackVolume(value: string) { this.player.setVolume(Number(value)); }
  readonly barOptions = [2, 4, 8, 16];
  overlapSelection() { const o = this.playback().overrides; return o.overlapBars !== null ? `bars:${o.overlapBars}` : o.overlapSeconds ?? 'auto'; }
  overlapLabel(plan: { overlapSeconds: number; overlapBars?: number | null }) { return `${plan.overlapBars ? plan.overlapBars + ' bars · ' : ''}${Number(plan.overlapSeconds.toFixed(2))}s`; }
  readonly overlapOptions = [1, 2, 4, 8, 12, 16, 24, 32];
  setTransitionMode(value: string) { this.player.setTransitionOverrides({ mode: value as TransitionOverrides["mode"] }); }
  setTransitionOverlap(value: string) {
    if (value.startsWith('bars:')) this.player.setTransitionOverrides({ overlapBars: Number(value.slice(5)) as 2 | 4 | 8 | 16, overlapSeconds: null });
    else this.player.setTransitionOverrides({ overlapSeconds: value === 'auto' ? null : Number(value), overlapBars: null });
  }
  setTempoMatching(value: boolean) { this.player.setTransitionOverrides({ tempoMatching: value }); }
  resetTransitionOverrides() { this.player.setTransitionShape({ ...DEFAULT_SHAPE }); this.player.setTransitionOverrides({ ...DEFAULT_TRANSITION_OVERRIDES }); }
  private syncPlaybackQueue() { this.player.setQueue(this.queue()); }
  analyzedCount() { return this.tracks().filter(track => track.analysis_status === "analyzed").length; }
  analyzingCount() { return this.tracks().filter(track => track.analysis_status === "analyzing").length; }
  sqliteDate(value: string) { return value.replace(" ", "T") + "Z"; }
  cacheLabel(track: TrackSummary) {
    if (track.analysis_status === "analyzed") return `Cached · ${track.analysis_version || "Unknown version"}`;
    if (track.analysis_status === "failed") return "Analysis failed";
    if (track.analysis_status === "analyzing") return "Building analysis cache…";
    return track.analyzed_at ? "Cache needs refreshing" : "Awaiting first analysis";
  }
  pendingCount() { return this.tracks().filter((track) => track.analysis_status === "pending").length; }
  failedCount() { return this.tracks().filter((track) => track.analysis_status === "failed").length; }
  readonly statusFilter = signal("all");
  readonly minBpm = signal<number | null>(null);
  readonly maxBpm = signal<number | null>(null);
  readonly camelotFilter = signal("all");
  readonly minConfidence = signal<number | null>(null);
  readonly sortBy = signal("filename");
  readonly descending = signal(false);
  readonly camelotKeys = Array.from({ length: 12 }, (_, index) => [`${index + 1}A`, `${index + 1}B`]).flat();
  numberFilter(value: string) { return value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : null; }
  camelotKey(track: TrackSummary) { return track.analysis_status === "analyzed" && track.musical_key ? toCamelot(track.musical_key) : null; }
  detailNumber(track: TrackSummary, value: number | null) { return track.analysis_status === "analyzed" && value !== null && Number.isFinite(value) ? String(Math.round(value)) : "—"; }
  detailPercent(track: TrackSummary, value: number | null) { return track.analysis_status === "analyzed" && value !== null && Number.isFinite(value) ? `${Math.round(value * 100)}%` : "—"; }
  durationLabel(track: TrackSummary) {
    if (track.analysis_status !== "analyzed" || track.duration_seconds === null || !Number.isFinite(track.duration_seconds)) return "—";
    const seconds = Math.floor(track.duration_seconds);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  }
  resetFilters() { this.searchQuery.set(""); this.statusFilter.set("all"); this.minBpm.set(null); this.maxBpm.set(null); this.camelotFilter.set("all"); this.minConfidence.set(null); this.sortBy.set("filename"); this.descending.set(false); }
  filteredTracks() {
    const term = this.searchQuery().trim().toLowerCase();
    const min = this.minBpm(), max = this.maxBpm(), confidence = this.minConfidence();
    const numericFields: Record<string, keyof TrackSummary> = { bpm: "bpm", energy: "energy", duration: "duration_seconds", confidence: "confidence" };
    const value = (track: TrackSummary): string | number | null => {
      if (this.sortBy() === "filename") return track.filename;
      if (track.analysis_status !== "analyzed") return null;
      if (this.sortBy() === "key") { const key = this.camelotKey(track); return key ? Number(key.slice(0, -1)) * 2 + (key.endsWith("B") ? 1 : 0) : null; }
      const field = track[numericFields[this.sortBy()]];
      return typeof field === "number" && Number.isFinite(field) ? field : null;
    };
    return this.tracks().filter(track => {
      if (!track.filename.toLowerCase().includes(term)) return false;
      if (this.statusFilter() !== "all" && track.analysis_status !== this.statusFilter()) return false;
      if (min !== null && (track.analysis_status !== "analyzed" || track.bpm === null || track.bpm < min)) return false;
      if (max !== null && (track.analysis_status !== "analyzed" || track.bpm === null || track.bpm > max)) return false;
      if (confidence !== null && (track.analysis_status !== "analyzed" || track.confidence === null || track.confidence < confidence)) return false;
      return this.camelotFilter() === "all" || this.camelotKey(track) === this.camelotFilter();
    }).sort((a, b) => {
      const left = value(a), right = value(b);
      if (left === null && right !== null) return 1;
      if (right === null && left !== null) return -1;
      const order = typeof left === "number" && typeof right === "number" ? left - right : String(left ?? "").localeCompare(String(right ?? ""), undefined, { numeric: true });
      return (this.descending() ? -order : order) || a.filename.localeCompare(b.filename, undefined, { numeric: true }) || a.id - b.id;
    });
  }
  readonly previousQueueOrder = signal<number[] | null>(null);
  readonly suggestionAnchor = computed(() => this.currentTrack() ?? this.queue().at(-1) ?? null);
  readonly suggestions = computed(() => {
    const anchor = this.suggestionAnchor();
    if (!anchor) return [];
    const anchorIndex = this.queue().findIndex(track => track.id === anchor.id);
    const excluded = new Set(this.queue().slice(0, anchorIndex + 1).map(track => track.id));
    return rankNextTracks(anchor, this.tracks().filter(track => !excluded.has(track.id))).slice(0, 5);
  });
  readonly queueEntries = computed(() => this.queue().map((track, index, queue) => ({
    track, plan: index > 0 ? transitionBetween(queue[index - 1], track) : null,
  })));
  readonly canAutoOrder = computed(() => {
    const queue = this.queue();
    const index = Math.max(0, queue.findIndex(track => track.id === this.currentTrackId()));
    return queue.length > index + 1 && Boolean(sequencingMetadata(queue[index])) &&
      queue.slice(index + 1).some(track => Boolean(sequencingMetadata(track)));
  });
  canSequence(track: TrackSummary) { return Boolean(sequencingMetadata(track)); }
  fitPercent(plan: TransitionPlan) { return Math.round(plan.scores.total * 100); }
  transitionSummary(plan: TransitionPlan) {
    if (plan.kind === "hard-cut") return "Hard cut · no tempo adjustment";
    if (!plan.phraseAlignment.enabled) return `Gentle crossfade · ${this.overlapLabel(plan)} · original tempo`;
    const change = (plan.incomingPlaybackRate - 1) * 100;
    return `Beat-matched crossfade · ${this.overlapLabel(plan)} · tempo ${change >= 0 ? "+" : ""}${change.toFixed(1)}%`;
  }
  queueNext(track: TrackSummary) {
    const anchor = this.suggestionAnchor();
    if (!anchor || anchor.id === track.id) return;
    this.previousQueueOrder.set(null);
    this.queue.update(queue => {
      const remaining = queue.filter(entry => entry.id !== track.id);
      const index = remaining.findIndex(entry => entry.id === anchor.id);
      remaining.splice(index + 1, 0, track);
      return remaining;
    });
    this.syncPlaybackQueue();
    this.status.set(`${track.filename} queued after ${anchor.filename}.`);
  }
  autoOrder() {
    if (!this.canAutoOrder()) return;
    const queue = this.queue(), result = autoOrderQueue(queue, this.currentTrackId());
    if (result.tracks.every((track, index) => track.id === queue[index].id)) { this.status.set("The queue is already in the suggested order."); return; }
    this.previousQueueOrder.set(queue.map(track => track.id));
    this.queue.set(result.tracks); this.syncPlaybackQueue();
    this.status.set(`Queue ordered by transition fit.${result.unrankedCount ? ` ${result.unrankedCount} tracks awaiting usable analysis kept at the end.` : ""}`);
  }
  undoAutoOrder() {
    const previous = this.previousQueueOrder();
    if (!previous) return;
    const byId = new Map(this.queue().map(track => [track.id, track]));
    this.queue.set(previous.flatMap(id => { const track = byId.get(id); return track ? [track] : []; }));
    this.previousQueueOrder.set(null); this.syncPlaybackQueue(); this.status.set("Previous queue order restored.");
  }
  currentTrack() { return this.queue().find((track) => track.id === this.currentTrackId()) ?? null; }
  isQueued(id: number) { return this.queue().some((track) => track.id === id); }
  analysisLabel(track: TrackSummary) { return track.analysis_status === "analyzed" && track.bpm ? `${Math.round(track.bpm)} BPM` : track.analysis_status; }
  async ngOnInit() {
    try { this.savedMixes.set(readMixes(localStorage)); } catch { this.status.set('Saved mixes could not be read on this device.'); }
    if (!window.segue) { this.status.set('Open the Electron desktop window to access your local music. Run pnpm dev from segue-desktop.'); return; }
 try { this.player.setEqualizer(readEqualizer(localStorage)); } catch { /* Storage can be unavailable. */ } await this.refresh(); void this.processPendingTracks(); this.unsubscribe = window.segue.onLibraryChanged(() => { void this.refresh().then(() => this.processPendingTracks()); }); }
  ngOnDestroy() { this.unsubscribe?.(); this.analysisWorker.terminate(); this.sections.dispose(); void this.player.dispose(); }
  setSearch(value: string) { this.searchQuery.set(value); }
  addToQueue(track: TrackSummary) { if (!this.isQueued(track.id)) { this.previousQueueOrder.set(null); this.queue.update((queue) => [...queue, track]); this.syncPlaybackQueue(); this.status.set(`${track.filename} added to queue.`); } }
  removeFromQueue(id: number) { this.previousQueueOrder.set(null); this.queue.update((queue) => queue.filter((track) => track.id !== id)); if (this.currentTrackId() === id) this.currentTrackId.set(null); this.syncPlaybackQueue(); }
  clearQueue() { this.previousQueueOrder.set(null); this.queue.set([]); this.currentTrackId.set(null); this.syncPlaybackQueue(); this.status.set("Queue cleared."); }
  cueTrack(track: TrackSummary) { this.previousQueueOrder.set(null); this.currentTrackId.set(track.id); this.status.set(`Playing ${track.filename}.`); void this.player.play(track.id); }
  async retryFailed() {
    if (this.busy()) return;
    this.busy.set(true);
    try { const count = await window.segue.retryFailedAnalysis(); this.status.set(`${count} failed ${count === 1 ? "track" : "tracks"} returned to analysis.`); await this.refresh(); void this.processPendingTracks(); }
    catch { this.status.set("Unable to retry failed tracks. Please try again."); }
    finally { this.busy.set(false); }
  }
  async retryTrack(track: TrackSummary) {
    if (this.busy()) return;
    this.busy.set(true);
    try { const retried = await window.segue.retryTrackAnalysis(track.id); this.status.set(retried ? `${track.filename} returned to analysis.` : "This track no longer needs a retry."); await this.refresh(); void this.processPendingTracks(); }
    catch { this.status.set(`Unable to retry ${track.filename}.`); }
    finally { this.busy.set(false); }
  }
  async rescanFolder(root: LibraryRoot) {
    if (this.busy()) return;
    this.busy.set(true); this.status.set(`Rescanning ${root.path}…`);
    try { const result = await window.segue.scanLibrary(root.path); await this.refresh(); this.status.set(`Rescan complete: ${result.audioFilesFound} audio files. Unchanged tracks keep their cached analysis.`); void this.processPendingTracks(); }
    catch { this.status.set(`Unable to rescan ${root.path}. Check that the folder is available and readable.`); await this.refresh(); }
    finally { this.busy.set(false); }
  }
  async removeFolder(root: LibraryRoot) {
    if (this.busy()) return;
    this.busy.set(true);
    try { const result = await window.segue.removeLibraryRoot(root.path); await this.refresh(); this.status.set(`Folder removed. ${result.removedTracks} tracks removed from the library. Music files and cached analysis kept.`); }
    catch { this.status.set(`Unable to remove ${root.path}. Please try again.`); }
    finally { this.busy.set(false); }
  }
  async chooseFolder() { if (this.busy()) return; this.busy.set(true); this.status.set("Scanning local music files…"); try { const result = await window.segue.chooseLibraryFolder(); if (result) this.status.set(`Found ${result.audioFilesFound} supported audio files.`); else this.status.set("Folder selection cancelled."); await this.refresh(); void this.processPendingTracks(); } catch { this.status.set("Unable to scan this folder."); } finally { this.busy.set(false); } }
  async refresh() {
    const [tracks, roots] = await Promise.all([window.segue.listTracks(), window.segue.listLibraryRoots()]);
    this.tracks.set(tracks); this.roots.set(roots);
    const byId = new Map(tracks.map(track => [track.id, track]));
    if (this.queue().some(track => !byId.has(track.id))) this.previousQueueOrder.set(null);
    this.queue.update(queue => queue.flatMap(track => { const latest = byId.get(track.id); return latest ? [latest] : []; }));
    if (!this.queue().some(track => track.id === this.currentTrackId())) this.currentTrackId.set(null);
    this.syncPlaybackQueue();
  }
  async processPendingTracks() {
    if (this.analysisInFlight) return;
    this.analysisInFlight = true;
    try {
      while (true) {
        const track = await window.segue.claimPendingAnalysis();
        if (!track) break;
        this.analysisTrackName.set(track.filename); await this.refresh();
        try {
          const bytes = await window.segue.readTrackForAnalysis(track.id);
          const context = new AudioContext({ sampleRate: 44100 });
          try {
            const decoded = await context.decodeAudioData(bytes);
            const mono = this.downmixToMono(decoded);
            const result = await this.analyzeMono(track.id, mono, decoded.duration);
            await window.segue.completeTrackAnalysis(track.id, result);
          } finally { await context.close(); }
        } catch (error) {
          console.error(`Analysis failed for ${track.filename}`, error);
          await window.segue.failTrackAnalysis(track.id);
        }
        await this.refresh();
      }
    } finally { this.analysisTrackName.set(null); this.analysisInFlight = false; }
  }
  downmixToMono(audio: AudioBuffer) {
    const mono = new Float32Array(audio.length);
    for (let channel = 0; channel < audio.numberOfChannels; channel += 1) { const samples = audio.getChannelData(channel); for (let index = 0; index < audio.length; index += 1) mono[index] += samples[index] / audio.numberOfChannels; }
    return mono;
  }
  analyzeMono(id: number, mono: Float32Array, durationSeconds: number): Promise<AnalysisResult> {
    return new Promise((resolve, reject) => {
      this.analysisWorker.onmessage = ({ data }) => data.ok ? resolve(data.result as AnalysisResult) : reject(new Error(data.error || "Essentia analysis failed."));
      this.analysisWorker.onerror = (event) => reject(event.error || new Error(event.message));
      this.analysisWorker.postMessage({ id, monoBuffer: mono.buffer, durationSeconds }, [mono.buffer]);
    });
  }
}
bootstrapApplication(AppComponent).catch(console.error);
