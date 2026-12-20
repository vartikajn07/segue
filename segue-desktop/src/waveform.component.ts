import { trackIdentity } from './mixes';
import { transitionCurves, DEFAULT_SHAPE, type TransitionShape } from './transition-shape';
import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, EventEmitter, Input, OnChanges, OnDestroy, Output, ViewChild } from "@angular/core";
import type { DeckId, DeckVisualization } from "./playback";
import { timeAtPixel, waveformBounds } from "./waveform";

@Component({
  selector: "segue-waveform", standalone: true, changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="deck-waveform" [class.peach]="roleLabel === 'INCOMING'" [class.mixing]="deck?.mode === 'mixing'">
      <div class="deck-identity"><img class="cover" src="assets/design/track-placeholder.svg" alt="" /><div><div class="deck-title-row"><strong>{{ trackName ? identity(trackName).title : 'No track selected' }}</strong>@if (trackName) {<span class="deck-track-details"><span>{{ bpm !== null && bpm > 0 ? bpm.toFixed(0) : '—' }} BPM</span><span aria-hidden="true">·</span><span aria-label="Track length">{{ (deck?.duration ?? durationSeconds ?? 0) > 0 ? time(deck?.duration ?? durationSeconds ?? 0) : '—' }}</span></span>}</div><small>{{ trackName ? identity(trackName).artist : '' }}</small><span class="deck-state">{{ roleLabel === 'INCOMING' ? 'Up next' : deck?.mode === 'paused' ? 'Paused' : deck ? 'Playing' : 'Ready' }}</span></div></div>
      <canvas #plot class="waveform-canvas" [class.seekable]="seekable" [attr.role]="seekable ? 'slider' : 'img'" [attr.tabindex]="seekable ? 0 : null" [attr.aria-label]="'Deck ' + label + ' waveform' + (seekable ? ', click or use arrow keys to seek' : '')" [attr.aria-valuemin]="seekable ? 0 : null" [attr.aria-valuemax]="seekable ? deck?.duration : null" [attr.aria-valuenow]="seekable ? deck?.position : null" [attr.aria-valuetext]="seekable && deck ? time(deck.position) : null" (click)="seekAt($event)" (keydown)="seekKey($event)">Audio waveform and detected beat grid.</canvas>
      <div class="deck-times"><span>{{ time(deck?.position ?? 0) }}</span><span>{{ time(deck?.duration ?? 0) }}</span></div>
    </section>`,
})
export class WaveformComponent implements AfterViewInit, OnChanges, OnDestroy {
  @Input() roleLabel = 'OUTGOING';
  @Input() trackName = '';
  @Input() bpm: number | null = null;
  @Input() durationSeconds: number | null = null;
  @Input() shape: TransitionShape = DEFAULT_SHAPE;
  identity = trackIdentity;
  @Input() label: DeckId = "A";
  @Input() deck: DeckVisualization | null = null;
  @Input() seekable = false;
  @Output() seek = new EventEmitter<number>();
  @ViewChild("plot", { static: true }) plot?: ElementRef<HTMLCanvasElement>;
  follow = false;
  transitionView = false;
  cycleView() { if (this.transitionView) { this.transitionView = false; this.follow = false; } else if (!this.follow) this.follow = true; else { this.follow = false; this.transitionView = true; } this.redraw(); }
  viewLabel() { return this.transitionView ? 'Transition window' : this.follow ? 'Follow beats' : 'Whole track'; }
  private bounds() {
    const deck = this.deck!;
    if (this.transitionView && deck.transitionWindow) {
      const window = deck.transitionWindow;
      return { start: Math.max(0, window.start - 3 * deck.rate), end: Math.min(deck.duration, Math.max(window.end, window.start + .1) + 3 * deck.rate) };
    }
    return waveformBounds(deck.duration, deck.position, this.follow);
  }
  private resize?: ResizeObserver;
  private frame: number | null = null;
  ngAfterViewInit() { this.resize = new ResizeObserver(() => this.redraw()); this.resize.observe(this.plot!.nativeElement); this.redraw(); }
  ngOnChanges() { this.redraw(); }
  ngOnDestroy() { this.resize?.disconnect(); if (this.frame !== null) cancelAnimationFrame(this.frame); }
  setFollow(value: boolean) { this.follow = value; this.redraw(); }
  time(value: number) { const seconds = Math.max(0, Math.floor(value)); return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`; }
  private redraw() {
    if (!this.plot || this.frame !== null) return;
    this.frame = requestAnimationFrame(() => { this.frame = null; this.draw(); });
  }
  seekAt(event: MouseEvent) {
    if (!this.seekable || !this.deck || !this.plot) return;
    const rectangle = this.plot.nativeElement.getBoundingClientRect();
    this.seek.emit(timeAtPixel(event.clientX - rectangle.left - 12, rectangle.width - 24, this.bounds()));
  }
  seekKey(event: KeyboardEvent) {
    if (!this.seekable || !this.deck) return;
    const step = event.shiftKey ? 5 : 1;
    const next = event.key === "ArrowLeft" ? this.deck.position - step : event.key === "ArrowRight" ? this.deck.position + step : event.key === "Home" ? 0 : event.key === "End" ? this.deck.duration : null;
    if (next === null) return;
    event.preventDefault(); this.seek.emit(Math.max(0, Math.min(this.deck.duration, next)));
  }
  private draw() {
    const canvas = this.plot!.nativeElement, width = canvas.clientWidth, height = 128;
    if (!width) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) { canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio); }
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0); context.clearRect(0, 0, width, height);
    const deck = this.deck;
    if (!deck || deck.duration <= 0) {
      context.strokeStyle = '#77776f'; context.beginPath(); context.moveTo(12,64); context.lineTo(width-12,64); context.stroke(); return;
    }
    const left = 12, plotWidth = width - 24, middle = 64, amplitude = 50;
    const bounds = this.bounds(), span = bounds.end - bounds.start;
    const xAt = (time: number) => left + (time - bounds.start) / span * plotWidth;
    context.save(); context.beginPath(); context.rect(left, 0, plotWidth, 128); context.clip();
    const blend = deck.transitionWindow;
    const bins = deck.peaks.length / 2;
    for (let pixel = 0; pixel < Math.floor(plotWidth); pixel += 5) {
      const start = bounds.start + pixel / plotWidth * span, end = bounds.start + (pixel + 5) / plotWidth * span;
      const from = Math.max(0, Math.floor(start / deck.duration * bins)), to = Math.min(bins, Math.max(from + 1, Math.ceil(end / deck.duration * bins)));
      let minimum = 0, maximum = 0;
      for (let bin = from; bin < to; bin++) { minimum = Math.min(minimum, deck.peaks[bin * 2]); maximum = Math.max(maximum, deck.peaks[bin * 2 + 1]); }
      context.fillStyle = blend && end >= blend.start && start <= blend.end ? "#ffff00" : "#ecece7";
      context.globalAlpha = .3;
      context.fillRect(left + pixel, middle - maximum * amplitude, 2, Math.max(2, (maximum - minimum) * amplitude));
      context.globalAlpha = .9;
      if (deck.levels?.length) {
        const first = Math.max(0, Math.floor(start / deck.duration * deck.levels.length));
        const last = Math.min(deck.levels.length, Math.max(first + 1, Math.ceil(end / deck.duration * deck.levels.length)));
        let energy = 0;
        for (let i = first; i < last; i++) energy += deck.levels[i];
        const height = Math.min(1, energy / Math.max(1, last - first) / Math.max(.01, deck.levelReference ?? .2) * .55) * amplitude;
        context.fillRect(left + pixel, middle - height, 2, Math.max(2, height * 2));
      } else context.fillRect(left + pixel, middle - maximum * amplitude, 2, Math.max(2, (maximum - minimum) * amplitude));
      context.globalAlpha = 1;
    }
    if (blend) {
      const x1 = Math.max(left,xAt(blend.start)), x2 = Math.min(width-left,Math.max(x1+3,xAt(blend.end)));
      context.strokeStyle = '#ffff00'; context.lineWidth = 2;
      context.beginPath(); context.moveTo(x1,14); context.lineTo(x1,26); context.moveTo(x1,20); context.lineTo(x2,20); context.moveTo(x2,14); context.lineTo(x2,26); context.stroke();
    }
    if (deck.position >= bounds.start && deck.position <= bounds.end) {
      const x = xAt(deck.position); context.strokeStyle = "#ffff00"; context.lineWidth = 2;
      context.beginPath(); context.moveTo(x, 18); context.lineTo(x, 120); context.stroke();
      context.fillStyle = "#ffff00"; context.beginPath(); context.moveTo(x - 4, 18); context.lineTo(x + 4, 18); context.lineTo(x, 24); context.fill();
    }
    context.restore();
  }
}
