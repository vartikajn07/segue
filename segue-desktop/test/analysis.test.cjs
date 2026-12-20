const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function worker(failImport = false) {
  let handler;
  const messages = [];
  const sandbox = { console, setTimeout, clearTimeout, performance, TextDecoder, TextEncoder, atob, btoa, location: {href: 'file:///analysis.worker.js'},
    addEventListener: (event, callback) => { if (event === 'message') handler = callback; },
    postMessage: message => messages.push(message),
  };
  sandbox.self = sandbox;
  const context = vm.createContext(sandbox);
  sandbox.importScripts = (...scripts) => {
    if (failImport) throw new Error('Missing analysis asset');
    for (const script of scripts) vm.runInContext(fs.readFileSync(path.join(__dirname, '../node_modules/essentia.js/dist', path.basename(script)), 'utf8'), context, {filename: script});
  };
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/analysis.worker.js'), 'utf8'), context);
  return { context, messages, request: data => handler({data}) };
}

test('classic worker initializes the real worker-compatible WASM build and returns cacheable beat ticks', async () => {
  const w = worker();
  const sampleRate = 44100, seconds = 12;
  const mono = new Float32Array(sampleRate * seconds);
  for (let i = 0; i < mono.length; i++) {
    const beatPhase = (i % (sampleRate / 2)) / sampleRate;
    mono[i] = 0.4 * Math.exp(-beatPhase * 60) * Math.sin(2 * Math.PI * 110 * i / sampleRate);
  }
  for (const id of [1, 2]) {
    await w.request({id, monoBuffer: mono.buffer, durationSeconds: seconds});
    const message = w.messages.at(-1);
    assert.equal(message.ok, true, message.error);
    assert.equal(message.id, id);
    assert.ok(Number.isFinite(message.result.bpm));
    assert.ok(Array.isArray(message.result.beatTicks));
    assert.ok(message.result.beatTicks.length > 10);
    assert.ok(message.result.beatTicks.every((t, i, ticks) => t >= 0 && (i === 0 || t > ticks[i - 1])));
    assert.equal(message.result.durationSeconds, seconds);
  }
});

test('asset startup failures return an error for each request instead of hanging the library', async () => {
  const w = worker(true);
  for (const id of [1, 2]) {
    await w.request({id, monoBuffer: new Float32Array(10).buffer, durationSeconds: 1});
    assert.equal(w.messages.at(-1).ok, false);
    assert.match(w.messages.at(-1).error, /Missing analysis asset/);
    assert.equal(w.messages.at(-1).id, id);
  }
});

test('the build copies a classic worker and the app loads that asset directly', () => {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '../angular.json'), 'utf8'));
  const assets = config.projects['segue-desktop'].architect.build.options.assets;
  assert.ok(assets.some(asset => asset.glob === 'analysis.worker.js' && asset.output === 'assets'));
  assert.ok(assets.some(asset => asset.glob === 'essentia-wasm.umd.js'));
  const app = fs.readFileSync(path.join(__dirname, '../src/main.ts'), 'utf8');
  assert.match(app, /new Worker\(new URL\("assets\/analysis.worker.js", document.baseURI\), \{ type: "classic" \}\)/);
});
