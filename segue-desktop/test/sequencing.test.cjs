const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');

// Compile the renderer-safe module with the project's compiler, with no extra
// test loader or dependency on Electron/Angular startup.
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'segue-sequencing-'));
after(() => fs.rmSync(output, { recursive: true, force: true }));
const program = ts.createProgram([path.resolve(__dirname, '../src/sequencing.ts')], {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  rootDir: path.resolve(__dirname, '../..'), outDir: output, strict: true, skipLibCheck: true, types: [],
});
const diagnostics = ts.getPreEmitDiagnostics(program);
assert.equal(diagnostics.length, 0, ts.formatDiagnosticsWithColorAndContext(diagnostics, {
  getCanonicalFileName: name => name, getCurrentDirectory: () => process.cwd(), getNewLine: () => '\n',
}));
assert.equal(program.emit().emitSkipped, false);
const sequencing = require(path.join(output, 'segue-desktop/src/sequencing.js'));
const { rankNextTracks, autoOrderQueue, sequencingMetadata, transitionBetween } = sequencing;
const track = (id, overrides = {}) => ({ id, filename: `Track ${id}`, missing: 0, analysis_status: 'analyzed', bpm: 120, musical_key: 'A minor', energy: 0.5, confidence: 0.9, ...overrides });
const ids = tracks => tracks.map(entry => entry.id);

test('suggestions favor an approved harmonic/tempo match over an unsafe tempo change', () => {
  const anchor = track(1), harmonic = track(2, { musical_key: 'C major', bpm: 121 });
  const tooFast = track(3, { bpm: 180 });
  const ranked = rankNextTracks(anchor, [tooFast, harmonic]);
  assert.deepEqual(ranked.map(entry => entry.track.id), [2, 3]);
  assert.equal(ranked[0].plan.kind, 'crossfade');
  assert.equal(ranked[1].plan.kind, 'crossfade');
  assert.equal(ranked[1].plan.phraseAlignment.enabled, false);
  assert.ok(ranked[0].plan.reasons.includes('Camelot-compatible key change'));
});

test('low confidence gets a gentle native-tempo blend behind reliable beat matches', () => {
  const ranked = rankNextTracks(track(1), [track(2, { confidence: 0.2 }), track(3)]);
  assert.deepEqual(ranked.map(entry => entry.track.id), [3, 2]);
  assert.equal(ranked[1].plan.kind, 'crossfade');
  assert.equal(ranked[1].plan.overlapSeconds, 6);
  assert.equal(ranked[1].plan.phraseAlignment.enabled, false);
  assert.equal(ranked[1].plan.incomingPlaybackRate, 1);
});

test('blend style takes precedence over a higher raw fit score', () => {
 const ranked=rankNextTracks(track(1),[track(2,{confidence:0.34}),track(3,{musical_key:'F# minor'})]);
 assert.deepEqual(ranked.map(entry=>entry.track.id),[3,2]);
 assert.ok(ranked[0].plan.scores.total<ranked[1].plan.scores.total);
 assert.equal(ranked[0].plan.phraseAlignment.enabled,true);
 assert.equal(ranked[1].plan.phraseAlignment.enabled,false);
});

test('pending, missing, and unusable metadata cannot become scored suggestions', () => {
  const invalid = [track(2, {analysis_status: 'pending'}), track(3, {missing: 1}), track(4, {confidence: null}), track(5, {bpm: 0}), track(6, {energy: NaN}), track(7, {confidence: 1.1})];
  assert.deepEqual(rankNextTracks(track(1), invalid), []);
  assert.equal(transitionBetween(track(1), invalid[0]), null);
  assert.equal(sequencingMetadata(invalid[2]), null);
  assert.equal(rankNextTracks(track(1), [track(1), track(8), track(8)]).length, 1);
});

test('auto-order preserves the prefix through the cued track and every queue member', () => {
  const queue = [track(1), track(2), track(3, {bpm: 180}), track(4, {bpm: 121}), track(5, {bpm: 122})];
  const original = ids(queue);
  const result = autoOrderQueue(queue, 2);
  assert.deepEqual(ids(result.tracks), [1, 2, 4, 5, 3]);
  assert.deepEqual(ids(queue), original);
  assert.deepEqual(ids(result.tracks).sort(), original.slice().sort());
});

test('unranked tracks stay at the end in their original relative order', () => {
  const queue = [track(1), track(2, {analysis_status: 'failed'}), track(3, {bpm: 180}), track(4, {analysis_status: 'pending'}), track(5)];
  const result = autoOrderQueue(queue);
  assert.deepEqual(ids(result.tracks), [1, 5, 3, 2, 4]);
  assert.equal(result.unrankedCount, 2);
});

test('empty/single queues and unanalyzed anchors keep their order', () => {
  assert.deepEqual(autoOrderQueue([]).tracks, []);
  assert.deepEqual(ids(autoOrderQueue([track(1)]).tracks), [1]);
  const queue = [track(1, {confidence: null}), track(2), track(3)];
  assert.deepEqual(ids(autoOrderQueue(queue).tracks), [1, 2, 3]);
  assert.equal(autoOrderQueue(queue).waitingForAnchor, true);
});

test('equal fits have deterministic natural-name and ID ordering', () => {
  const candidates = [track(10), track(2), track(4, {filename: 'Track 2'})];
  const ranked = rankNextTracks(track(1), candidates).map(entry => entry.track.id);
  assert.deepEqual(ranked, [2, 4, 10]);
  assert.deepEqual(rankNextTracks(track(1), candidates.slice().reverse()).map(entry => entry.track.id), ranked);
});

function component(storage = { setItem() {} }) {
  const vm = require('node:vm');
  const source = fs.readFileSync(path.resolve(__dirname, '../src/main.ts'), 'utf8');
  const body = source.slice(source.indexOf('export class AppComponent'), source.indexOf('bootstrapApplication(AppComponent)'))
    .replace('export class AppComponent implements OnInit, OnDestroy', 'class AppComponent')
    .replace('new Worker(new URL("assets/analysis.worker.js", document.baseURI), { type: "classic" })', 'new Worker()');
  const equalizer = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/equalizer.ts'), 'utf8'), {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS}}).outputText, equalizer);
  const context = { localStorage: storage, crypto: { randomUUID: () => "mix-1" }, DEFAULT_SHAPE: { style: "auto", volume: "smooth", bass: "midpoint" }, DEFAULT_TRANSITION_OVERRIDES: {mode:"auto",overlapBars:null,overlapSeconds:null,tempoMatching:true}, ViewChild: () => () => {}, ...equalizer.exports, ...sequencing, INITIAL_PLAYBACK_STATE: {}, PlaybackController: class { setQueue() {} stop() {} play() {} setTransitionOverrides() {} setTransitionShape() {} }, createPitchCorrector: () => {}, Worker: class {}, computed: fn => fn, signal: initial => {
    let value = initial; const read = () => value; read.set = next => value = next; read.update = fn => value = fn(value); return read;
  } };
  vm.createContext(context);
  vm.runInContext(ts.transpile(body, { target: ts.ScriptTarget.ES2022 }) + '\nthis.app = new AppComponent();', context);
  return context.app;
}

test('queue auto-order undo restores IDs while retaining freshly analyzed metadata', () => {
  const app = component(); app.queue.set([track(1), track(2, {bpm: 180}), track(3)]);
  app.autoOrder(); assert.deepEqual(Array.from(app.queue(), entry => entry.id), [1, 3, 2]);
  app.queue.update(queue => queue.map(entry => ({...entry, confidence: 0.95})));
  app.undoAutoOrder(); assert.deepEqual(Array.from(app.queue(), entry => entry.id), [1, 2, 3]);
  assert.ok(app.queue().every(entry => entry.confidence === 0.95));
});

test('suggestions exclude the prefix and moving next inserts without duplicates', () => {
  const app = component(); const all = [track(1), track(2), track(3), track(4)];
  app.tracks.set(all); app.queue.set(all.slice(0, 3)); app.currentTrackId.set(2);
  assert.deepEqual(Array.from(app.suggestions(), entry => entry.track.id), [3, 4]);
  app.queueNext(all[3]); assert.deepEqual(Array.from(app.queue(), entry => entry.id), [1, 2, 4, 3]);
  app.queueNext(all[2]); assert.deepEqual(Array.from(app.queue(), entry => entry.id), [1, 2, 3, 4]);
  app.currentTrackId.set(null);
  assert.equal(app.suggestionAnchor().id, 4);
  assert.equal(app.suggestions().length, 0);
});


test('new mix preserves the current draft and never clears the queue if storage fails', () => {
  const app = component({setItem(){throw Error('Quota exceeded')}});
  app.queue.set([track(1,{file_path:'C:/Music/song.mp3'})]);
  app.playback.set({status:'paused',transition:null,overrides:{mode:'auto',overlapBars:null,overlapSeconds:null,tempoMatching:true},shape:{style:'auto',volume:'smooth',bass:'midpoint'}});
  app.mixName.set('Keep this');app.newMix();
  assert.equal(app.queue().length,1);assert.equal(app.mixName(),'Keep this');assert.match(app.status(),/Could not save/);
});

test('saving uses stable paths, updates the existing mix, and opens without unavailable tracks', () => {
  let stored;const app=component({setItem(key,value){stored=JSON.parse(value)}});
  app.queue.set([track(1,{file_path:'C:/Music/song.mp3'})]);
  app.playback.set({status:'idle',transition:null,overrides:{mode:'crossfade',overlapBars:4,overlapSeconds:null,tempoMatching:true},shape:{style:'rise',volume:'smooth',bass:'off'}});
  app.mixName.set('After hours');assert.equal(app.saveMix(),true);
  assert.equal(stored.length,1);assert.deepEqual(stored[0].paths,['C:/Music/song.mp3']);assert.equal(stored[0].overrides.overlapBars,4);
  app.mixName.set('Renamed');app.saveMix();assert.equal(stored.length,1);assert.equal(stored[0].name,'Renamed');
  const mix={...stored[0],paths:[...stored[0].paths,'C:/Music/missing.mp3']};
  app.tracks.set([track(99,{file_path:'C:/Music/song.mp3'})]);
  app.mixDialog={nativeElement:{close(){}}};app.openMix(mix);
  assert.deepEqual(Array.from(app.queue(),t=>t.id),[99]);assert.match(app.status(),/unavailable/);
});
