// A copied classic worker: Essentia's browser builds use importScripts.
const CONFIDENCE_MAX = 5.32;
const clamp = value => Math.max(0, Math.min(1, value));
let runtime;

addEventListener("message", async ({ data }) => {
  let essentia, signal;
  const vectors = [];
  try {
    if (!runtime) {
      // Load inside the request handler so startup failures reach the UI.
      runtime = new Promise((resolve, reject) => {
        // The web-only build assumes document exists; the UMD build supports workers.
        self.exports = {};
        self.Module = {
          onRuntimeInitialized: () => resolve(self.Module),
          onAbort: reason => reject(new Error(String(reason))),
        };
        importScripts("./essentia/essentia-wasm.umd.js", "./essentia/essentia.js-core.js");
      });
    }
    essentia = new self.Essentia(await runtime);
    signal = essentia.arrayToVector(new Float32Array(data.monoBuffer));
    const collect = result => {
      for (const value of Object.values(result)) if (value && typeof value.delete === "function") vectors.push(value);
      return result;
    };
    const rhythm = collect(essentia.RhythmExtractor2013(signal, 208, "multifeature", 40));
    const key = collect(essentia.KeyExtractor(signal));
    const dance = collect(essentia.Danceability(signal));
    // IPC stores plain arrays; a typed array would silently lose the cached grid.
    const beatTicks = rhythm.ticks.size() ? Array.from(essentia.vectorToArray(rhythm.ticks)) : [];
    postMessage({ id: data.id, ok: true, result: {
      bpm: rhythm.bpm,
      musicalKey: `${key.key} ${key.scale}`,
      energy: clamp(dance.danceability / 3),
      confidence: clamp(rhythm.confidence / CONFIDENCE_MAX),
      beatTicks,
      durationSeconds: data.durationSeconds,
    } });
  } catch (error) {
    runtime = undefined;
    postMessage({ id: data.id, ok: false, error: error instanceof Error ? error.message : String(error) });
  } finally {
    for (const vector of new Set(vectors)) vector.delete();
    signal?.delete();
    essentia?.delete();
  }
});
