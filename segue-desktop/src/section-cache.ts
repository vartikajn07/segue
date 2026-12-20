import { SECTION_VERSION, sectionRegions, type SectionAnalysis } from './section-analysis';

/** Treat persisted data as untrusted; old or incomplete evidence must be recomputed. */
export function validSections(value: unknown, duration: number): value is SectionAnalysis {
  const s = value as SectionAnalysis;
  if (!s || s.version !== SECTION_VERSION || s.duration !== duration || s.hop !== .1 ||
      !Array.isArray(s.frames) || !s.frames.length || s.frames.length > 1052 ||
      JSON.stringify(s.regions) !== JSON.stringify(sectionRegions(duration)) || !Array.isArray(s.events) || s.events.length > 1052) return false;
  const expected = s.regions.flatMap(r => Array.from({length: Math.ceil((r.end-r.start)/s.hop-1e-7)}, (_, i) => r.start+i*s.hop));
  if (expected.length !== s.frames.length) return false;
  const unit = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
  return s.frames.every((f,i) => f && Math.abs(f.time-expected[i])<1e-5 && Number.isFinite(f.rms) && f.rms>=0 &&
    [f.tone,f.flux,f.attack,f.density,f.sustain,f.foreground].every(unit) &&
    Array.isArray(f.bands) && f.bands.length===6 && f.bands.every(unit)) &&
    s.events.every(e => e && Number.isFinite(e.time) && s.regions.some(r=>e.time>=r.start&&e.time<r.end) && unit(e.strength) &&
      ['texture-change','energy-rise','energy-release','pause-start','pause-end','sustained-release'].includes(e.kind));
}

export class SectionCache {
  private db?: Promise<IDBDatabase | null>;
  private open() {
    return this.db ??= new Promise<IDBDatabase | null>(resolve => {
      try {
        const request = indexedDB.open('segue-section-analysis', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('sections');
        request.onsuccess = () => { request.result.onversionchange = () => request.result.close(); resolve(request.result); };
        request.onerror = request.onblocked = () => resolve(null);
      } catch { resolve(null); }
    });
  }
  async get(key: string): Promise<unknown> {
    const db = await this.open(); if (!db) return null;
    return new Promise(resolve => {
      try {
        const request = db.transaction('sections').objectStore('sections').get(key);
        request.onsuccess = () => resolve(request.result ?? null); request.onerror = () => resolve(null);
      } catch { resolve(null); }
    });
  }
  async put(key: string, value: SectionAnalysis) {
    const db = await this.open(); if (!db) return;
    await new Promise<void>(resolve => {
      try {
        const tx = db.transaction('sections', 'readwrite'), store = tx.objectStore('sections');
        store.put(value, key);
        // Bound disk use to 256 edge maps. Eviction affects performance, not correctness.
        const keys = store.getAllKeys();
        keys.onsuccess = () => { for (const old of keys.result.filter(k=>k!==key).slice(0, Math.max(0,keys.result.length-256))) store.delete(old); };
        tx.oncomplete = tx.onabort = tx.onerror = () => resolve();
      } catch { resolve(); }
    });
  }
  close() { void this.db?.then(db=>db?.close()); }
}
