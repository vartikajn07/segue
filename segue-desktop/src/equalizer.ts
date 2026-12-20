export const EQ_FREQUENCIES = [31, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export interface EqualizerSettings { enabled: boolean; preamp: number; bands: number[]; }
export const DEFAULT_EQ: EqualizerSettings = { enabled: true, preamp: 0, bands: EQ_FREQUENCIES.map(() => 0) };
export const EQ_PRESETS: Record<string, number[]> = {
  Flat: [0,0,0,0,0,0,0,0,0,0],
  'Bass emphasis': [3,4,2,0,-1,0,0,0,0,0],
  'Vocal clarity': [-2,-2,-1,-2,0,1,3,2,0,-1],
  'Treble reduction': [0,0,0,0,0,0,-1,-2,-4,-5],
};
export function validEqualizer(value: unknown): EqualizerSettings | null {
  const v = value as EqualizerSettings | null;
  return v && typeof v.enabled === 'boolean' && Number.isFinite(v.preamp) && v.preamp >= -12 && v.preamp <= 0
    && Array.isArray(v.bands) && v.bands.length === 10 && v.bands.every(g => Number.isFinite(g) && g >= -6 && g <= 6)
    ? { enabled: v.enabled, preamp: v.preamp, bands: [...v.bands] } : null;
}
export function readEqualizer(storage: Pick<Storage, 'getItem'>): EqualizerSettings {
  try { return validEqualizer(JSON.parse(storage.getItem('segue.eq.v1') ?? 'null')) ?? { ...DEFAULT_EQ, bands: [...DEFAULT_EQ.bands] }; }
  catch { return { ...DEFAULT_EQ, bands: [...DEFAULT_EQ.bands] }; }
}
/** Conservative allowance for overlapping octave bands; applied only for boosts. */
export function eqHeadroom(settings: EqualizerSettings): number {
  return settings.enabled ? 2 * Math.max(0, ...settings.bands) : 0;
}
export interface OutputMeter { peakDb: number; reductionDb: number; }
export class EqualizerOutput {
  readonly input: GainNode;
  private filters: BiquadFilterNode[];
  private compressor: DynamicsCompressorNode;
  private splitter: ChannelSplitterNode;
  private meters: AnalyserNode[];
  private samples = new Float32Array(1024);
  constructor(private context: AudioContext, settings: EqualizerSettings) {
    this.input = context.createGain();
    this.filters = EQ_FREQUENCIES.map(frequency => {
      const filter = context.createBiquadFilter(); filter.type = 'peaking';
      filter.frequency.value = Math.min(frequency, context.sampleRate * .45); filter.Q.value = 1.4;
      return filter;
    });
    this.compressor = context.createDynamicsCompressor();
    this.compressor.threshold.value = -3; this.compressor.knee.value = 0;
    this.compressor.ratio.value = 20; this.compressor.attack.value = .003; this.compressor.release.value = .1;
    let tail: AudioNode = this.input;
    for (const filter of this.filters) { tail.connect(filter); tail = filter; }
    tail.connect(this.compressor); this.compressor.connect(context.destination);
    this.splitter = context.createChannelSplitter(2); this.compressor.connect(this.splitter);
    this.meters = [0,1].map(channel => { const meter = context.createAnalyser(); meter.fftSize = 1024; this.splitter.connect(meter, channel); return meter; });
    this.apply(settings, true);
  }
  apply(settings: EqualizerSettings, immediate = false) {
    const set = (param: AudioParam, value: number) => {
      if (immediate) param.value = value;
      else { param.cancelScheduledValues(this.context.currentTime); param.setTargetAtTime(value, this.context.currentTime, .02); }
    };
    this.filters.forEach((filter, i) => set(filter.gain, settings.enabled ? settings.bands[i] : 0));
    set(this.input.gain, settings.enabled ? 10 ** ((settings.preamp - eqHeadroom(settings)) / 20) : 1);
  }
  meter(): OutputMeter {
    let peak = 0;
    for (const meter of this.meters) { meter.getFloatTimeDomainData(this.samples); for (const sample of this.samples) peak = Math.max(peak, Math.abs(sample)); }
    return { peakDb: Math.max(-60, 20 * Math.log10(Math.max(1e-6, peak))), reductionDb: Math.max(0, -this.compressor.reduction) };
  }
  dispose() { this.input.disconnect(); this.filters.forEach(f => f.disconnect()); this.compressor.disconnect(); this.splitter.disconnect(); this.meters.forEach(m => m.disconnect()); }
}
