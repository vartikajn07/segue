/** Compact extrema preserve transients and opposite-phase stereo without retaining PCM. */
export function buildWaveform(buffer: Pick<AudioBuffer, "length" | "numberOfChannels" | "getChannelData">, maximumBins = 4096): Float32Array {
  const bins = Math.min(buffer.length, Math.max(1, Math.floor(maximumBins)));
  const peaks = new Float32Array(bins * 2);
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel));
  for (let bin = 0; bin < bins; bin++) {
    const start = Math.floor(bin * buffer.length / bins), end = Math.floor((bin + 1) * buffer.length / bins);
    let minimum = 0, maximum = 0;
    for (const channel of channels) {
      for (let index = start; index < end; index++) {
        const sample = Number.isFinite(channel[index]) ? Math.max(-1, Math.min(1, channel[index])) : 0;
        minimum = Math.min(minimum, sample); maximum = Math.max(maximum, sample);
      }
    }
    peaks[bin * 2] = minimum; peaks[bin * 2 + 1] = maximum;
  }
  return peaks;
}

export function beatIndexAt(beats: readonly number[], position: number): number | null {
  let low = 0, high = beats.length - 1, found = -1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    if (beats[middle] <= position) { found = middle; low = middle + 1; } else high = middle - 1;
  }
  return found < 0 ? null : found;
}

export interface WaveformBounds { start: number; end: number; }
export function waveformBounds(duration: number, position: number, follow: boolean): WaveformBounds {
  const span = follow ? Math.min(16, duration) : duration;
  const start = Math.max(0, Math.min(position - span * 0.25, duration - span));
  return { start: follow ? start : 0, end: follow ? start + span : duration };
}
export function timeAtPixel(x: number, width: number, bounds: WaveformBounds): number {
  return bounds.start + Math.max(0, Math.min(1, width > 0 ? x / width : 0)) * (bounds.end - bounds.start);
}
