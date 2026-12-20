/** Compact stereo energy envelope used to avoid mixing inside silent/faded tails. */
export interface AudioCues {
  levels: Float32Array;
  step: number;
  reference: number;
  peak: number;
  threshold: number;
  entry: number;
  exit: number;
  duration: number;
  silent: boolean;
}

export function analyzeAudioCues(buffer: Pick<AudioBuffer, "length" | "duration" | "numberOfChannels" | "getChannelData">): AudioCues {
  const bins = Math.max(1, Math.min(buffer.length, Math.ceil(buffer.duration / 0.1)));
  const levels = new Float32Array(bins), step = buffer.duration / bins;
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
  let peak = 0;
  for (let bin = 0; bin < bins; bin++) {
    const start = Math.floor(bin * buffer.length / bins), end = Math.floor((bin + 1) * buffer.length / bins);
    let energy = 0;
    for (const channel of channels) for (let index = start; index < end; index++) {
      const value = Number.isFinite(channel[index]) ? channel[index] : 0;
      energy += value * value;
      peak = Math.max(peak, Math.abs(value));
    }
    levels[bin] = Math.sqrt(energy / Math.max(1, (end - start) * channels.length));
  }
  const body = Array.from(levels).filter(value => value >= 0.0001).sort((a, b) => a - b);
  const reference = body.length ? body[Math.floor((body.length - 1) * 0.7)] : 0;
  const threshold = Math.max(0.002, reference * 0.2);
  // Require a cluster of activity: sparse opening beats count, isolated clicks do not.
  const required = Math.max(1, Math.ceil(0.3 / step)), horizon = Math.max(required, Math.ceil(0.9 / step));
  const activity: number[] = [];
  let first = -1, last = -1;
  for (let bin = 0; bin < bins; bin++) {
    while (activity.length && bin - activity[0] >= horizon) activity.shift();
    if (levels[bin] >= threshold) {
      activity.push(bin);
      if (activity.length >= required) { if (first < 0) first = activity[0]; last = bin; }
    }
  }
  // Start an outgoing fade while the music still has body, before its natural
  // fade has reduced it to a barely audible tail. Entry detection stays looser.
  const strongThreshold = Math.max(threshold, reference * 0.5), strong: number[] = [];
  let lastStrong = -1;
  for (let bin = 0; bin < bins; bin++) {
    while (strong.length && bin - strong[0] >= horizon) strong.shift();
    if (levels[bin] >= strongThreshold) {
      strong.push(bin);
      if (strong.length >= required) lastStrong = bin;
    }
  }
  if (lastStrong >= 0) last = lastStrong;
  // Limit trimming to the track edges; never jump over an extended musical build-up.
  const entry = first < 0 ? 0 : Math.min(20, Math.max(0, first * step - 0.1));
  const exit = last < 0 ? buffer.duration : Math.max(buffer.duration - 30, Math.min(buffer.duration, (last + 1) * step + 0.1));
  return { levels, step, reference, peak, threshold, entry, exit, duration: buffer.duration, silent: last < 0 };
}

/** RMS over source seconds, including any silence outside the decoded track. */
export function windowRms(cues: AudioCues, start: number, duration: number): number {
  if (duration <= 0) return 0;
  let energy = 0;
  const first = Math.max(0, Math.floor(start / cues.step)), last = Math.min(cues.levels.length, Math.ceil((start + duration) / cues.step));
  for (let bin = first; bin < last; bin++) {
    const seconds = Math.max(0, Math.min(start + duration, (bin + 1) * cues.step) - Math.max(start, bin * cues.step));
    energy += cues.levels[bin] ** 2 * seconds;
  }
  return Math.sqrt(energy / duration);
}
