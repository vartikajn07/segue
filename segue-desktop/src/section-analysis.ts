/** Versioned edge analysis. These are acoustic cues, NOT semantic song labels. */
export const SECTION_VERSION = 'sections-v2';
export interface SectionFrame {
  time: number; rms: number; bands: number[]; tone: number; flux: number; attack: number; density: number;
  /** Acoustic sustained foreground proxy, not vocal identification. */
  sustain?: number; foreground?: number;
}
export interface SectionEvent {
  time: number; strength: number;
  kind: 'texture-change' | 'energy-rise' | 'energy-release' | 'pause-start' | 'pause-end' | 'sustained-release';
}
export interface SectionAnalysis {
  version: typeof SECTION_VERSION; duration: number; hop: number;
  regions: { start: number; end: number }[]; frames: SectionFrame[]; events: SectionEvent[];
}
export interface SectionBuffer {
  sampleRate: number; length: number; duration: number; numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
  readChannel?(channel: number, start: number, end: number): Float32Array;
}
const clamp = (n: number) => Math.max(0, Math.min(1, n));
const FFT_SIZE = 2048;
const HOP = .1;
const BAND_EDGES = [30, 80, 200, 500, 1200, 3000, 6001];

/** In-place radix-2 FFT; no model download or external DSP runtime. */
function powerSpectrum(real: Float64Array, imag: Float64Array) {
  const n = real.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [real[i], real[j]] = [real[j], real[i]]; }
  }
  for (let size = 2; size <= n; size *= 2) {
    const angle = -2 * Math.PI / size, wr = Math.cos(angle), wi = Math.sin(angle);
    for (let start = 0; start < n; start += size) {
      let r = 1, im = 0;
      for (let k = 0; k < size / 2; k++) {
        const a = start + k, b = a + size / 2;
        const br = real[b] * r - imag[b] * im, bi = real[b] * im + imag[b] * r;
        real[b] = real[a] - br; imag[b] = imag[a] - bi; real[a] += br; imag[a] += bi;
        const next = r * wr - im * wi; im = r * wi + im * wr; r = next;
      }
    }
  }
}

export function sectionRegions(duration: number) {
  return duration <= 105 ? [{start: 0, end: duration}] : [{start: 0, end: 45}, {start: duration - 60, end: duration}];
}
export function sectionSamples(region: {start: number; end: number}, sampleRate: number, length: number) {
  return {start: Math.max(0, Math.floor(region.start * sampleRate) - FFT_SIZE),
    end: Math.min(length, Math.ceil(region.end * sampleRate) + FFT_SIZE)};
}
/** Analyze only the first 45 and last 60 seconds; union short-track regions. */
export function analyzeSections(buffer: SectionBuffer): SectionAnalysis {
  const { sampleRate, length, duration, numberOfChannels } = buffer;
  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000 || !Number.isFinite(duration) || duration <= 0 ||
      !Number.isInteger(length) || length < 1 || !Number.isInteger(numberOfChannels) || numberOfChannels < 1 ||
      Math.abs(length / sampleRate - duration) > .1) throw new Error('Invalid section audio buffer');
  const regions = sectionRegions(duration);
  // A short window at native rate avoids aliasing and preserves stereo energy.
  // Spectral powers are averaged across channels; opposite-phase stereo does not cancel.

  const frames: SectionFrame[] = [];
  const window = Float64Array.from({length: FFT_SIZE}, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / (FFT_SIZE - 1)));
  const real = new Float64Array(FFT_SIZE), imag = new Float64Array(FFT_SIZE), powers = new Float64Array(FFT_SIZE / 2);
  const round = (n: number) => Number(n.toFixed(5));
  for (const region of regions) {
    const range = sectionSamples(region, sampleRate, length);
    const channels = Array.from({length: numberOfChannels}, (_, i) => buffer.readChannel
      ? buffer.readChannel(i, range.start, range.end) : buffer.getChannelData(i).subarray(range.start, range.end));
    if (channels.some(c => c.length !== range.end - range.start)) throw new Error('Invalid channel length');
    let previous: number[] | null = null, previousRms = 0;
    for (let index = 0; region.start + index * HOP < region.end; index++) {
      const time = region.start + index * HOP, centre = Math.floor((time + HOP / 2) * sampleRate);
      powers.fill(0); let energy = 0, samples = 0;
      for (const channel of channels) {
        real.fill(0); imag.fill(0);
        for (let j = 0; j < FFT_SIZE; j++) {
          const position = centre + j - FFT_SIZE / 2;
          const value = position >= 0 && position < length && Number.isFinite(channel[position - range.start]) ? channel[position - range.start] : 0;
          real[j] = value * window[j];
        }
        // RMS covers the complete hop, even where FFT windows do not overlap.
        const end = Math.min(length, Math.floor((time + HOP) * sampleRate));
        for (let j = Math.floor(time * sampleRate); j < end; j++) { const v = Number.isFinite(channel[j - range.start]) ? channel[j - range.start] : 0; energy += v * v; samples++; }
        powerSpectrum(real, imag);
        for (let j = 1; j < powers.length; j++) powers[j] += (real[j] ** 2 + imag[j] ** 2) / numberOfChannels;
      }
      const bands = Array(6).fill(0) as number[];
      let sum = 0, log = 0, count = 0;
      for (let bin = 1; bin < powers.length; bin++) {
        const hz = bin * sampleRate / FFT_SIZE;
        if (hz < 30 || hz > 6000) continue;
        const power = powers[bin]; sum += power; log += Math.log(power + 1e-12); count++;
        for (let b = 0; b < bands.length; b++) if (hz >= BAND_EDGES[b] && hz < BAND_EDGES[b + 1]) { bands[b] += power; break; }
      }
      const rms = Math.sqrt(energy / Math.max(1, samples));
      for (let b = 0; b < bands.length; b++) bands[b] = sum > 1e-9 ? bands[b] / sum : 0;
      const flux = previous && rms > .002 ? bands.reduce((s, v, b) => s + Math.max(0, v - previous![b]), 0) : 0;
      const attack = previous ? clamp(Math.max(0, rms - previousRms) / Math.max(.01, rms) + flux * .5) : 0;
      const tone = rms > .002 && count ? clamp(1 - Math.exp(log / count) / Math.max(1e-12, sum / count)) : 0;
      frames.push({time, rms: round(rms), bands: bands.map(round), tone: round(tone), flux: round(flux), attack: round(attack), density: 0});
      previous = bands; previousRms = rms;
    }
  }
  const analysis: SectionAnalysis = {version: SECTION_VERSION, duration, hop: HOP, regions, frames, events: []};
  for (const frame of frames) {
    const region = regions.find(r => frame.time >= r.start && frame.time < r.end)!;
    const nearby = framesBetween(analysis, Math.max(region.start, frame.time - 1), Math.min(region.end, frame.time + 1));
    frame.density = round(clamp(nearby.filter(f => f.attack >= .18 && f.rms > .003).length / Math.max(1, nearby.length) * 2));
  }
  for (const region of regions) {
    const local = frames.filter(f => f.time >= region.start && f.time < region.end);
    const levels = local.map(f => f.rms).sort((a,b) => a-b);
    const reference = Math.max(.002, levels[Math.floor(levels.length * .7)] ?? .002);
    for (const f of local) {
      f.sustain = round(f.tone * (1-f.density) * clamp(f.rms/reference));
      // Same conservative acoustic floor as the offline content-map prototype.
      f.foreground = round(f.sustain * .5);
    }
  }
  analysis.events = detectSectionEvents(analysis);
  return analysis;
}

/** Unanalyzed middle sections return no evidence, never an invented silent frame. */
export function sectionAt(analysis: SectionAnalysis, time: number): SectionFrame | null {
  if (!Number.isFinite(time) || time < 0 || time >= analysis.duration || !analysis.regions.some(r => time >= r.start && time < r.end)) return null;
  let lo = 0, hi = analysis.frames.length;
  while (lo < hi) { const m = (lo + hi) >>> 1; if (analysis.frames[m].time <= time + 1e-7) lo = m + 1; else hi = m; }
  const frame = analysis.frames[lo - 1];
  return frame && time - frame.time < analysis.hop + 1e-6 ? frame : null;
}
function framesBetween(analysis: SectionAnalysis, start: number, end: number): SectionFrame[] {
  const result: SectionFrame[] = [];
  for (let t = start; t < end - 1e-6; t += analysis.hop) { const f = sectionAt(analysis, t); if (f) result.push(f); }
  return result;
}
export function detectSectionEvents(analysis: SectionAnalysis): SectionEvent[] {
  const events: SectionEvent[] = [];
  const mean = (frames: SectionFrame[], fn: (f: SectionFrame) => number) => frames.reduce((s, f) => s + fn(f), 0) / Math.max(1, frames.length);
  for (const region of analysis.regions) {
    const levels = framesBetween(analysis, region.start, region.end).map(f => f.rms).sort((a,b) => a-b);
    const reference = levels[Math.floor(levels.length * .7)] || .01;
    const silence = Math.max(.002, reference * .08);
    const candidates: SectionEvent[] = [];
    for (let t = region.start + .6; t < region.end - .6; t += analysis.hop) {
      const before = framesBetween(analysis, t - .6, t), after = framesBetween(analysis, t, t + .6);
      if (before.length < 5 || after.length < 5) continue;
      const a = mean(before, f => f.rms), b = mean(after, f => f.rms);
      const change = (b - a) / Math.max(.005, reference);
      const texture = Array.from({length:6}, (_, band) => Math.abs(mean(before,f=>f.bands[band]) - mean(after,f=>f.bands[band]))).reduce((s,v)=>s+v,0) / 2;
      const rhythm = Math.abs(mean(before,f=>f.density)-mean(after,f=>f.density));
      let kind: SectionEvent['kind'] = 'texture-change';
      if (a < silence && b >= silence * 2) kind = 'pause-end';
      else if (b < silence && a >= silence * 2) kind = 'pause-start';
      else if (mean(before, f=>f.sustain ?? 0) - mean(after, f=>f.sustain ?? 0) > .3) kind = 'sustained-release';
      else if (change > .25) kind = 'energy-rise';
      else if (change < -.25) kind = 'energy-release';
      const release = Math.max(0, mean(before, f=>f.sustain ?? 0)-mean(after, f=>f.sustain ?? 0));
      const strength = clamp(Math.max(Math.abs(change) * .65, texture, rhythm * .6, release));
      if (strength >= .18 || kind.startsWith('pause')) candidates.push({time:Number(t.toFixed(5)), kind, strength:kind.startsWith('pause') ? Math.max(.6,strength) : strength});
    }
    // Keep distinct acoustic changes, not every neighboring sample of the same change.
    const selected: SectionEvent[] = [];
    for (const event of candidates.sort((a,b)=>b.strength-a.strength || a.time-b.time)) {
      if (selected.every(e=>Math.abs(e.time-event.time)>=.8)) selected.push(event);
    }
    events.push(...selected);
  }
  return events.sort((a,b)=>a.time-b.time);
}
