import { SECTION_VERSION, sectionRegions, sectionSamples, type SectionAnalysis } from './section-analysis';
import { SectionCache, validSections } from './section-cache';

/** Worker lifetime belongs to the app. Analysis failures leave playback's fallback available. */
export class SectionService {
  private worker?: Worker;
  private serial = 0;
  private disposed = false;
  private cache = new SectionCache();
  private pending = new Map<number, {resolve: (s: SectionAnalysis | null) => void; timer: ReturnType<typeof setTimeout>}>();
  private active = new Map<string, Promise<SectionAnalysis | null>>();
  private fail() {
    this.worker?.terminate(); this.worker = undefined;
    for (const task of this.pending.values()) { clearTimeout(task.timer); task.resolve(null); }
    this.pending.clear();
  }
  private getWorker() {
    if (!this.worker) {
      this.worker = new Worker(new URL('./section.worker', import.meta.url), {type: 'module'});
      this.worker.onmessage = ({data}) => {
        const task = this.pending.get(data.id); if (!task) return;
        clearTimeout(task.timer); this.pending.delete(data.id); task.resolve(data.result ?? null);
      };
      this.worker.onerror = () => this.fail();
      this.worker.onmessageerror = () => this.fail();
    }
    return this.worker;
  }
  analyze(buffer: AudioBuffer, hash: string): Promise<SectionAnalysis | null> {
    if (this.disposed) return Promise.resolve(null);
    const key = `${SECTION_VERSION}:${buffer.sampleRate}:${hash}`;
    const existing = hash && this.active.get(key); if (existing) return existing;
    const task = this.run(buffer, hash ? key : null).catch(()=>null).finally(()=>this.active.delete(key));
    if (hash) this.active.set(key,task);
    return task;
  }
  private async run(buffer: AudioBuffer, key: string | null) {
    if (key) {
      const cached = await this.cache.get(key);
      if (validSections(cached,buffer.duration)) return cached;
    }
    if (this.disposed) return null;
    // Transfer copies of only the analyzed edges; never detach playback's PCM.
    const regions = sectionRegions(buffer.duration).map(region => {
      const range = sectionSamples(region,buffer.sampleRate,buffer.length);
      return {...range, channels: Array.from({length:buffer.numberOfChannels}, (_, i)=>buffer.getChannelData(i).slice(range.start,range.end))};
    });
    const worker = this.getWorker(), id = ++this.serial;
    const result = await new Promise<SectionAnalysis | null>(resolve => {
      this.pending.set(id,{resolve,timer:setTimeout(()=>this.fail(),30000)});
      try { worker.postMessage({id,sampleRate:buffer.sampleRate,length:buffer.length,duration:buffer.duration,
        numberOfChannels:buffer.numberOfChannels,regions},regions.flatMap(r=>r.channels.map(c=>c.buffer))); }
      catch { this.fail(); }
    });
    if (!validSections(result,buffer.duration) || this.disposed) return null;
    if (key) await this.cache.put(key,result);
    return result;
  }
  dispose() { this.disposed = true; this.fail(); this.cache.close(); this.active.clear(); }
}
