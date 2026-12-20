const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'segue-playback-'));
after(() => fs.rmSync(output, { recursive: true, force: true }));
const program = ts.createProgram([path.resolve(__dirname, '../src/playback.ts')], {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, rootDir: path.resolve(__dirname, '../..'),
  outDir: output, strict: true, skipLibCheck: true, types: [],
});
const diagnostics = ts.getPreEmitDiagnostics(program);
assert.equal(diagnostics.length, 0, ts.formatDiagnosticsWithColorAndContext(diagnostics, {getCanonicalFileName: x => x, getCurrentDirectory: () => process.cwd(), getNewLine: () => '\n'}));
program.emit();
const { PlaybackController, lastPhraseBoundary, needsPitchCorrection } = require(path.join(output, 'segue-desktop/src/playback.js'));
const track = (id, overrides = {}) => ({ id, filename: `Track ${id}`, analysis_status: 'analyzed', missing: 0, bpm: 120, musical_key: 'A minor', energy: 0.5, confidence: 0.9, ...overrides });
const flush = () => new Promise(resolve => setImmediate(resolve));
class Param {
  constructor() { this.value = 1; this.events = []; }
  setTargetAtTime(value, time, constant) { this.value = value; this.events.push({type: "target", value, time, constant}); }
  setValueAtTime(value, time) { this.value = value; this.events.push({ type: 'value', value, time }); }
  setValueCurveAtTime(values, time, duration) { this.events.push({ type: 'curve', values, time, duration }); }
  cancelScheduledValues(time) { this.events = this.events.filter(event => event.time < time); }
}
class Node {
  constructor() { this.disconnected = false; }
  connect() {}
  disconnect() { this.disconnected = true; }
}
class Source extends Node {
  constructor(context) { super(); this.context = context; this.playbackRate = new Param(); this.onended = null; this.stopTime = Infinity; this.ended = false; }
  start(time, offset) { this.startTime = time; this.offset = offset; this.endTime = time + (this.buffer.duration - offset) / this.playbackRate.value; }
  stop(time = this.context.currentTime) { this.stopTime = time; }
  endIfDue() { if (!this.ended && this.context.currentTime >= Math.min(this.endTime, this.stopTime)) { this.ended = true; this.onended?.(); } }
}
class Context {
  constructor() { this.sampleRate = 48000; this.currentTime = 0; this.state = 'suspended'; this.destination = {}; this.sources = []; this.gains = []; this.filters = []; }
  createGain() { const gain = new Node(); gain.gain = new Param(); this.gains.push(gain); return gain; }
  createBiquadFilter() { const node = new Node(); node.gain = new Param(); node.frequency = new Param(); node.Q = new Param(); this.filters.push(node); return node; }
  createDynamicsCompressor() { const node=new Node(); for(const key of ['threshold','knee','ratio','attack','release'])node[key]=new Param();node.reduction=0;return node; }
  createChannelSplitter() { return new Node(); }
  createAnalyser() { const node=new Node();node.getFloatTimeDomainData=x=>x.fill(0);return node; }
  createBufferSource() { const source = new Source(this); this.sources.push(source); return source; }
  async decodeAudioData(bytes) { return { duration: new Float64Array(bytes)[0], length: 8000, numberOfChannels: 1, getChannelData: () => Float32Array.from({length:8000}, (_, index) => Math.sin(index) * 0.5) }; }
  async resume() { this.state = 'running'; }
  async suspend() { this.state = 'suspended'; }
  async close() { this.state = 'closed'; }
}
function fixture(t, options = {}) {
  const context = new Context(), states = [], pitchRates = [], loads = [];
  let tick;
  const controller = new PlaybackController({ createContext: () => context, setTimer: callback => { tick = callback; return 1; }, clearTimer() {},
    load: options.load ?? (async id => { loads.push(id); return {bytes: new Float64Array([options.duration ?? 80]).buffer, beatTicks: options.beats ?? Array.from({length:160}, (_, index) => index * 0.5)}; }),
    analyzeSections: options.analyzeSections,
    createStretch: options.createStretch ?? (async (_context, rate) => { pitchRates.push(rate); return new Node(); }),
    onState: state => states.push(state),
  });
  t.after(() => controller.dispose());
  return {controller, context, loads, pitchRates, state: () => states.at(-1), async advance(time) { context.currentTime = time; tick(); for (const source of [...context.sources]) source.endIfDue(); await flush(); }};
}

test('play/pause/resume and volume reflect the audio clock without duplicating sources', async t => {
  const f = fixture(t); f.controller.setQueue([track(1)]); await f.controller.play();
  assert.equal(f.state().status, 'playing'); assert.equal(f.context.sources.length, 1);
  await f.advance(5); assert.ok(Math.abs(f.state().position - 4.97) < 0.01);
  await f.controller.pause(); assert.equal(f.state().status, 'paused'); assert.equal(f.context.state, 'suspended');
  await f.controller.play(); assert.equal(f.context.sources.length, 1); assert.equal(f.state().status, 'playing');
  f.controller.setVolume(0.25); assert.equal(f.context.gains[0].gain.value, 0.25);
  f.controller.stop(); assert.equal(f.state().position, 0); assert.equal(f.state().volume, 0.25); assert.ok(f.context.sources[0].disconnected);
});

test('approved transitions use the last fitting phrase and continue across three queue tracks', async t => {
  const f = fixture(t); f.controller.setQueue([track(1), track(2), track(3)]); await f.controller.play(); await flush();
  assert.equal(f.state().transition.kind, 'crossfade');
  assert.equal(f.state().transition.outgoingPosition, 64);
  assert.equal(f.context.sources.length, 2);
  const curve = f.context.sources[0].context.gains[2].gain.events.find(event => event.type === 'curve');
  assert.equal(curve.values[0], 1); assert.ok(Math.abs(curve.values.at(-1)) < 1e-6);
  await f.advance(70); assert.equal(f.state().trackId, 1); assert.equal(f.state().transition.mixing, true);
  await f.advance(80.04); assert.equal(f.state().trackId, 2); assert.equal(f.state().transition.incomingId, 3);
  assert.equal(f.context.sources[0].buffer, null);
});

test('Auto blends low-confidence and unanalyzed tracks at original tempo near the end', async t => {
  for (const overrides of [{confidence: 0.2}, {analysis_status:'pending'}]) {
    const f = fixture(t); f.controller.setQueue([track(1), track(2, overrides)]); await f.controller.play(); await flush();
    assert.equal(f.state().transition.kind, 'crossfade');
    assert.equal(f.state().transition.phraseAligned, false);
    assert.equal(f.state().transition.outgoingPosition, overrides.confidence ? 74 : 76);
    assert.equal(f.state().transition.overlapSeconds, overrides.confidence ? 6 : 4);
    assert.equal(f.context.sources[1].playbackRate.value, 1); assert.deepEqual(f.pitchRates, []);
    await f.advance(80.04); assert.equal(f.state().trackId, 2);
  }
});

test('larger tempo changes use pitch correction and silent pre-roll', async t => {
  const f = fixture(t); f.controller.setQueue([track(1), track(2, {bpm: 126})]); await f.controller.play(); await flush();
  assert.equal(f.state().transition.kind, 'crossfade'); assert.equal(f.pitchRates.length, 1);
  assert.ok(f.context.sources[1].startTime < f.context.sources[0].startTime + 64);
  assert.equal(needsPitchCorrection(0.99), false); assert.equal(needsPitchCorrection(0.98), true);
});

test('missing phrase grid or unavailable worklet falls back to a gentle native-tempo blend', async t => {
  const noGrid = fixture(t, {beats: []}); noGrid.controller.setQueue([track(1), track(2)]); await noGrid.controller.play(); await flush();
  assert.equal(noGrid.state().transition.kind, 'crossfade');
  assert.equal(noGrid.state().transition.outgoingPosition, 76);
  assert.equal(noGrid.state().transition.phraseAligned, false);
  const failedWorklet = fixture(t, { createStretch: async () => {throw new Error('Unavailable');} });
  failedWorklet.controller.setQueue([track(1), track(2, {bpm: 126})]); await failedWorklet.controller.play(); await flush();
  assert.equal(failedWorklet.state().transition.kind, 'crossfade'); assert.equal(failedWorklet.context.sources[1].playbackRate.value, 1);
  assert.equal(failedWorklet.state().transition.phraseAligned, false);
  assert.equal(failedWorklet.state().transition.overlapSeconds, 4);
});

test('changing the next queue track cancels old scheduled audio and reschedules its replacement', async t => {
  const f = fixture(t); f.controller.setQueue([track(1), track(2), track(3)]); await f.controller.play(); await flush();
  const cancelled = f.context.sources[1];
  f.controller.setQueue([track(1), track(3), track(2)]); await flush();
  assert.equal(cancelled.buffer, null); assert.ok(cancelled.disconnected);
  assert.equal(f.state().transition.incomingId, 3);
  assert.equal(f.context.sources.filter(source => !source.disconnected).length, 2);
  f.controller.setQueue([track(3), track(2)]); assert.equal(f.state().status, 'idle');
  assert.equal(f.context.sources.filter(source => !source.disconnected).length, 0);
});

test('seek cancels scheduled transitions and preserves paused state', async t => {
  const f = fixture(t); f.controller.setQueue([track(1), track(2)]); await f.controller.play(); await flush();
  await f.controller.pause(); await f.controller.seek(30); await flush();
  assert.equal(f.state().status, 'paused'); assert.ok(Math.abs(f.state().position - 30) < 0.1);
  assert.ok(f.context.sources[0].disconnected); assert.equal(f.context.sources.filter(source => !source.disconnected).length, 2);
  await f.controller.play(); assert.equal(f.state().status, 'playing');
});

test('stop during an asynchronous file read cannot start late audio', async t => {
  let resolve;
  const f = fixture(t, {load: () => new Promise(done => {resolve = done;})});
  f.controller.setQueue([track(1)]); const playing = f.controller.play(); await flush(); f.controller.stop();
  resolve({bytes: new Float64Array([80]).buffer, beatTicks: []}); await playing;
  assert.equal(f.state().status, 'idle'); assert.equal(f.context.sources.length, 0);
});

test('unreadable upcoming tracks are skipped and an empty tail ends playback', async t => {
  const f = fixture(t, {load: async id => { if(id === 2) throw new Error('Missing file'); return {bytes:new Float64Array([80]).buffer, beatTicks:[]}; }});
  f.controller.setQueue([track(1), track(2), track(3)]); await f.controller.play(); await flush(); await flush();
  assert.equal(f.state().transition.incomingId, 3); assert.match(f.state().notice, /Skipping Track 2/);
  await f.advance(80.04); assert.equal(f.state().trackId, 3);
  await f.advance(160.1); assert.equal(f.state().status, 'ended');
  assert.equal(f.context.sources.filter(source => !source.disconnected).length, 0);
});

test('phrase timing accounts for the source offset and actual playback rate', () => {
  const beats = Array.from({length:160}, (_, index) => index * 0.5);
  assert.equal(lastPhraseBoundary(beats, 32, 10, 2, 11, 27), 26);
});

test('editing the queue during a fade restores the outgoing deck through its natural end', async t => {
  const f = fixture(t); f.controller.setQueue([track(1, {energy: 0.1}), track(2, {energy: 0.8}), track(3, {energy: 0.8})]);
  await f.controller.play(); await flush();
  assert.equal(f.state().transition.overlapSeconds, 4);
  await f.advance(77); assert.equal(f.state().transition.mixing, true);
  f.controller.setQueue([track(1, {energy: 0.1}), track(3, {energy: 0.8})]); await flush();
  assert.equal(f.context.sources[0].stopTime, f.context.sources[0].endTime);
  assert.equal(f.state().transition.kind, 'hard-cut');
  assert.equal(f.state().transition.phraseAligned, false);
  await f.advance(78); assert.equal(f.state().trackId, 1);
  await f.advance(80.1); assert.equal(f.state().trackId, 3);
});

test('visual deck labels alternate across handoffs and compact peaks survive seeking', async t => {
 const f=fixture(t);f.controller.setQueue([track(1),track(2),track(3)]);await f.controller.play();await flush();
 let a=f.state().decks.find(deck=>deck.id==='A'),b=f.state().decks.find(deck=>deck.id==='B');
 assert.equal(a.trackId,1);assert.equal(b.trackId,2);assert.equal(b.mode,'ready');
 assert.equal(a.transitionWindow.start,64);assert.equal(a.transitionWindow.end,80);
 const peaks=a.peaks;await f.controller.seek(20);await flush();
 assert.equal(f.state().decks.find(deck=>deck.id==='A').peaks,peaks);
 await f.advance(50);assert.ok(f.state().decks.every(deck=>deck.mode==='mixing'));
 await f.advance(60.1); // The seek moved the transition's audio-clock deadline earlier.
 a=f.state().decks.find(deck=>deck.id==='A');b=f.state().decks.find(deck=>deck.id==='B');
 assert.equal(b.trackId,2);assert.equal(a.trackId,3);
 f.controller.stop();assert.deepEqual(f.state().decks,[]);
});

test('transition windows use each deck source rate and include incoming pre-roll alignment', async t => {
 const f=fixture(t);f.controller.setQueue([track(1),track(2,{bpm:126})]);await f.controller.play();await flush();
 const incoming=f.state().decks.find(deck=>deck.id==='B');
 assert.ok(Math.abs(incoming.transitionWindow.start-2)<0.001);
 assert.ok(Math.abs((incoming.transitionWindow.end-incoming.transitionWindow.start)-16*incoming.rate)<0.001);
 await f.controller.pause();assert.ok(f.state().decks.every(deck=>deck.mode==='paused'));
});

test('force cut replaces scheduled crossfade audio, keeps original tempo, and restores Auto', async t => {
 const f=fixture(t);f.controller.setQueue([track(1),track(2,{bpm:126})]);await f.controller.play();await flush();
 const old=f.context.sources[1];assert.equal(f.controller.setTransitionOverrides({mode:'hard-cut'}),true);await flush();
 assert.ok(old.disconnected);assert.equal(f.state().transition.kind,'hard-cut');
 assert.equal(f.state().decks.find(deck=>deck.id==='B').rate,1);
 assert.equal(f.state().transition.outgoingPosition,80);
 f.controller.setTransitionOverrides({mode:'auto'});await flush();assert.equal(f.state().transition.kind,'crossfade');
});

test('manual overlap updates the scheduled window and disabled matching bypasses pitch correction', async t => {
 const f=fixture(t);f.controller.setTransitionOverrides({mode:'crossfade',overlapSeconds:8,overlapBars:null,tempoMatching:false});
 f.controller.setQueue([track(1),track(2,{bpm:126})]);await f.controller.play();await flush();
 assert.equal(f.state().transition.overlapSeconds,8);assert.deepEqual(f.pitchRates,[]);
 assert.equal(f.state().decks.find(deck=>deck.id==='B').rate,1);
 const window=f.state().decks.find(deck=>deck.id==='A').transitionWindow;assert.equal(window.end-window.start,8);
 f.controller.stop();assert.deepEqual(f.state().overrides,{mode:'crossfade',overlapSeconds:8,overlapBars:null,tempoMatching:false});
});

test('force crossfade can blend missing or low-confidence analysis without pretending to beat-match', async t => {
 for(const overrides of [{analysis_status:'pending'},{confidence:0.2},{bpm:180}]){
  const f=fixture(t,{beats:[]});f.controller.setTransitionOverrides({mode:'crossfade',overlapSeconds:4});
  f.controller.setQueue([track(1),track(2,overrides)]);await f.controller.play();await flush();
  assert.equal(f.state().transition.kind,'crossfade');assert.equal(f.state().transition.outgoingPosition,76);
  assert.equal(f.state().decks.find(deck=>deck.id==='B').rate,1);assert.deepEqual(f.pitchRates,[]);
 }
});

test('manual crossfade survives a worklet failure at original tempo', async t => {
 const f=fixture(t,{createStretch:async()=>{throw Error('Unavailable');}});
 f.controller.setTransitionOverrides({mode:'crossfade',overlapSeconds:4});f.controller.setQueue([track(1),track(2,{bpm:126})]);
 await f.controller.play();await flush();assert.equal(f.state().transition.kind,'crossfade');
 assert.equal(f.state().decks.find(deck=>deck.id==='B').rate,1);
 assert.ok(f.state().transition.reasons.some(reason=>reason.includes('original tempo')));
});

test('manual crossfade falls back transparently when there is insufficient remaining audio', async t => {
 const f=fixture(t,{duration:8});f.controller.setTransitionOverrides({mode:'crossfade',overlapSeconds:16});
 f.controller.setQueue([track(1),track(2)]);await f.controller.play();await flush();
 assert.equal(f.state().transition.kind,'hard-cut');assert.match(f.state().transition.reasons[0],/Not enough/);
});

test('invalid overrides and edits during an active overlap leave the active transition unchanged', async t => {
 const f=fixture(t);f.controller.setQueue([track(1),track(2)]);await f.controller.play();await flush();
 assert.equal(f.controller.setTransitionOverrides({overlapSeconds:NaN}),false);
 assert.equal(f.controller.setTransitionOverrides({overlapSeconds:0}),false);
 assert.equal(f.controller.setTransitionOverrides({overlapSeconds:33}),false);
 await f.advance(70);const source=f.context.sources[1];
 assert.equal(f.controller.setTransitionOverrides({mode:'hard-cut'}),false);
 assert.equal(f.state().overrides.mode,'auto');assert.equal(source.disconnected,false);
});

test('rapid override changes cannot schedule an obsolete pending load', async t => {
 let resolve;let reads=0;
 const f=fixture(t,{load:async id=>{
  const file={bytes:new Float64Array([80]).buffer,beatTicks:Array.from({length:160},(_,index)=>index*0.5)};
  if(id===2&&++reads===1)return new Promise(done=>{resolve=()=>done(file);});
  return file;
 }});
 f.controller.setQueue([track(1),track(2)]);await f.controller.play();await flush();
 f.controller.setTransitionOverrides({mode:'hard-cut'});await flush();resolve();await flush();
 assert.equal(f.state().transition.kind,'hard-cut');
 assert.equal(f.context.sources.filter(source=>!source.disconnected).length,2);
});

test('late seeking shortens Auto to four bars while retaining tempo matching', async t => {
 const f=fixture(t);f.controller.setQueue([track(1),track(2,{bpm:126})]);await f.controller.play();await flush();
 await f.controller.seek(70);await flush();
 assert.equal(f.state().transition.kind,'crossfade');assert.equal(f.state().transition.phraseAligned,true);
 assert.equal(f.state().transition.overlapSeconds,8);assert.equal(f.state().transition.outgoingPosition,72);
 assert.equal(f.state().decks.find(d=>d.id==='B').rate,.952);
 await f.advance(7);assert.equal(f.state().transition.mixing,true);
 await f.advance(10.1);assert.equal(f.state().trackId,2);
});

test('Auto cuts when either decoded track cannot fit the gentle overlap', async t => {
 for(const short of [1,2]){
  const f=fixture(t,{load:async id=>({bytes:new Float64Array([id===short?2:80]).buffer,beatTicks:[]})});
  f.controller.setQueue([track(1),track(2,{confidence:0.2})]);await f.controller.play();await flush();
  assert.equal(f.state().transition.kind,'hard-cut');assert.equal(f.state().transition.overlapSeconds,0);
  assert.match(f.state().transition.reasons[0],/Not enough/);
 }
});

test('Auto retains a native-tempo cut for a large energy jump with clashing keys', async t => {
 const f=fixture(t);f.controller.setQueue([track(1,{energy:0.1}),track(2,{energy:0.9,musical_key:'F# minor'})]);
 await f.controller.play();await flush();assert.equal(f.state().transition.kind,'hard-cut');
 assert.equal(f.state().transition.outgoingPosition,80);assert.equal(f.state().decks.find(d=>d.id==='B').rate,1);
});

test('gentle blending overlaps an audible outro and skips a silent incoming intro', async t => {
 const f=fixture(t,{load:async id=>({bytes:new Float64Array([80,id]).buffer,beatTicks:[]})});
 f.context.decodeAudioData=async bytes=>{
  const id=new Float64Array(bytes)[1],length=80000;
  return {duration:80,length,numberOfChannels:1,getChannelData:()=>Float32Array.from({length},(_,i)=>{
   const time=i/1000;return id===1?(time<60?.5:.5*Math.exp(-(time-60))):(time<4?0:.4);
  })};
 };
 f.controller.setQueue([track(1),track(2,{confidence:.2})]);await f.controller.play();await flush();
 const transition=f.state().transition;assert.equal(transition.kind,'crossfade');
 assert.ok(transition.outgoingPosition>54&&transition.outgoingPosition<56);
 assert.ok(f.context.sources[1].offset>3.8&&f.context.sources[1].offset<=4);
 assert.ok(transition.reasons[0].includes('audible outro/intro'));
 const outgoing=f.state().decks.find(d=>d.id==='A');assert.ok(outgoing.transitionWindow.end<63);
 await f.advance(transition.startsIn+3);assert.equal(f.state().transition.mixing,true);
 await f.advance(transition.startsIn+6.1);assert.equal(f.state().trackId,2);
});

test('bass handover is scheduled, restored on cancellation, and all processing nodes are released', async t=>{
 const f=fixture(t);f.controller.setQueue([track(1),track(2)]);await f.controller.play();await flush();
 const [outgoing,incoming]=f.context.filters.slice(10);
 assert.equal(outgoing.type,'lowshelf');assert.equal(outgoing.frequency.value,180);
 assert.equal(outgoing.gain.events.find(e=>e.type==='curve').values.at(-1),-9);
 assert.ok(Math.abs(incoming.gain.events.find(e=>e.type==='curve').values.at(-1))<1e-6);
 await f.advance(70);f.controller.setQueue([track(1)]);await flush();
 assert.equal(outgoing.gain.value,0);assert.equal(outgoing.gain.events.filter(e=>e.type==='curve').length,0);
 assert.equal(incoming.disconnected,true);
 f.controller.stop();assert.ok(f.context.filters.slice(10).every(n=>n.disconnected));
 assert.ok(f.context.gains.slice(2).every(n=>n.disconnected));
});

test('track level trim is stable across seeking and forced cuts have no bass automation', async t=>{
 const f=fixture(t);f.controller.setTransitionOverrides({mode:'hard-cut'});f.controller.setQueue([track(1),track(2)]);await f.controller.play();await flush();
 const trim=f.context.gains[3].gain.value;assert.ok(trim<1&&trim>0);
 assert.ok(f.context.filters.every(n=>n.gain.events.every(e=>e.type!=='curve')));
 await f.controller.seek(10);await flush();assert.equal(f.context.gains[7].gain.value,trim);
});

test('erratic timing grids fall back to a native-tempo fade', async t=>{
 const f=fixture(t,{beats:Array.from({length:160},(_,i)=>i*.5+(i%2?.2:0))});
 f.controller.setQueue([track(1),track(2)]);await f.controller.play();await flush();
 assert.equal(f.state().transition.phraseAligned,false);assert.equal(f.state().transition.kind,'crossfade');
 assert.ok(f.state().transition.reasons.some(r=>r.includes('irregular')));
});

test('a silent long overlap shortens Auto to two audible bars', async t=>{
 const f=fixture(t,{load:async id=>({bytes:new Float64Array([80,id]).buffer,beatTicks:Array.from({length:160},(_,i)=>i*.5)})});
 f.context.decodeAudioData=async bytes=>{
  const id=new Float64Array(bytes)[1],length=80000;
  return {duration:80,length,numberOfChannels:1,getChannelData:()=>Float32Array.from({length},(_,i)=>id===1&&i>=64000&&i<77000?0:.4)};
 };
 f.controller.setQueue([track(1),track(2)]);await f.controller.play();await flush();
 await f.controller.seek(50);await flush();
 assert.equal(f.state().transition.kind,'crossfade');assert.equal(f.state().transition.phraseAligned,true);
 assert.equal(f.state().transition.overlapSeconds,4);assert.equal(f.state().transition.outgoingPosition,76);
 assert.ok(f.state().transition.reasons.some(r=>r.includes('Shortened Auto')));
});

test('EQ edits leave scheduled decks intact and survive pause, seek and Stop', async t=>{
 const f=fixture(t);f.controller.setQueue([track(1),track(2)]);await f.controller.play();await flush();
 const incoming=f.context.sources[1],settings={enabled:true,preamp:-3,bands:[0,3,0,0,0,0,0,0,0,0]};
 assert.equal(f.controller.setEqualizer(settings),true);assert.equal(f.context.sources[1],incoming);assert.equal(incoming.disconnected,false);
 await f.controller.pause();await f.controller.seek(30);await flush();assert.deepEqual(f.state().equalizer,settings);
 f.controller.stop();assert.deepEqual(f.state().equalizer,settings);assert.equal(f.state().output.peakDb,-60);
 assert.equal(f.controller.setEqualizer({...settings,bands:[Infinity]}),false);assert.deepEqual(f.state().equalizer,settings);
});

test('manual 2, 4, 8 and 16 bar overlaps convert to tempo and align on estimated downbeats', async t=>{
 for(const bpm of [90,120,150])for(const bars of [2,4,8,16]){
  const f=fixture(t,{duration:160,beats:Array.from({length:Math.floor(160*bpm/60)},(_,i)=>i*60/bpm)});
  f.controller.setTransitionOverrides({overlapBars:bars});f.controller.setQueue([track(1,{bpm}),track(2,{bpm})]);await f.controller.play();await flush();
  const transition=f.state().transition;assert.equal(transition.kind,'crossfade');assert.equal(transition.overlapBars,bars);
  assert.ok(Math.abs(transition.overlapSeconds-bars*240/bpm)<1e-8);
  assert.ok(Math.abs(transition.outgoingPosition/(240/bpm)-Math.round(transition.outgoingPosition/(240/bpm)))<1e-6);
  const window=f.state().decks[0].transitionWindow;assert.ok(Math.abs(window.end-window.start-transition.overlapSeconds)<1e-6);
 }
});
test('bar conversion uses the tempo actually heard after a stretched handoff', async t=>{
 const f=fixture(t);f.controller.setTransitionOverrides({overlapBars:4});f.controller.setQueue([track(1),track(2,{bpm:126}),track(3)]);await f.controller.play();await flush();
 await f.advance(80.1);assert.equal(f.state().trackId,2);assert.equal(f.state().transition.overlapBars,4);
 assert.ok(Math.abs(f.state().transition.overlapSeconds-4*240/(126*.952))<1e-6);
});
test('manual bars stay measured against outgoing tempo when matching is disabled or the worklet fails', async t=>{
 for(const disabled of [true,false]){
  const f=fixture(t,{createStretch:async()=>{throw Error('Unavailable');}});f.controller.setTransitionOverrides({overlapBars:8,tempoMatching:!disabled});
  f.controller.setQueue([track(1),track(2,{bpm:126})]);await f.controller.play();await flush();
  assert.equal(f.state().transition.overlapBars,8);assert.equal(f.state().transition.overlapSeconds,16);
  assert.equal(f.state().transition.phraseAligned,false);assert.equal(f.state().decks[1].rate,1);
 }
});
test('unreliable outgoing timing falls back transparently and does not label seconds as bars', async t=>{
 for(const beats of [[],Array.from({length:160},(_,i)=>i*.5)]){
  const f=fixture(t,{beats});f.controller.setTransitionOverrides({overlapBars:16});f.controller.setQueue([track(1,{confidence:.2}),track(2)]);await f.controller.play();await flush();
  assert.equal(f.state().transition.overlapBars,null);assert.equal(f.state().transition.overlapSeconds,4);
  assert.ok(f.state().transition.reasons.some(r=>r.includes('requested bars fall back')));
 }
});
test('manual bars exceeding available audio report a cut, and seconds/bar choices replace each other', async t=>{
 const f=fixture(t,{duration:20});f.controller.setTransitionOverrides({overlapBars:16});f.controller.setQueue([track(1),track(2)]);await f.controller.play();await flush();
 assert.equal(f.state().transition.kind,'hard-cut');assert.equal(f.state().transition.overlapBars,null);
 assert.equal(f.controller.setTransitionOverrides({overlapBars:3}),false);
 f.controller.setTransitionOverrides({overlapSeconds:8});await flush();assert.equal(f.state().overrides.overlapBars,null);assert.equal(f.state().transition.overlapSeconds,8);
 f.controller.setTransitionOverrides({overlapBars:2});await flush();assert.equal(f.state().overrides.overlapSeconds,null);assert.equal(f.state().transition.overlapBars,2);
});

test('preview auditions the prepared pair then restores a paused position without advancing the queue', async t => {
 const f=fixture(t);f.controller.setQueue([track(1),track(2),track(3)]);
 await f.controller.preparePreview(1);assert.equal(f.state().status,'paused');
 await f.controller.seek(12);await flush();
 const before=f.state(), cue=before.transition.outgoingPosition;
 assert.equal(await f.controller.previewTransition(),true);
 assert.equal(f.state().previewing,true);assert.equal(f.state().status,'playing');
 assert.equal(f.state().transition.outgoingPosition,cue);assert.ok(Math.abs(f.state().position-(cue-3))<.01);
 assert.equal(f.controller.setTransitionOverrides({mode:'hard-cut'}),false);
 const handoff=f.state().transition;
 await f.advance(handoff.startsIn+handoff.overlapSeconds+2.5);await flush();
 assert.equal(f.state().previewing,false);assert.equal(f.state().trackId,1);assert.equal(f.state().status,'paused');
 assert.ok(Math.abs(f.state().position-12)<.01);assert.equal(f.state().transition.incomingId,2);
 assert.equal(f.context.sources.filter(s=>!s.disconnected).length,2);
});

test('stopping a preview restores playing state; Stop cancels it permanently', async t => {
 const f=fixture(t);f.controller.setQueue([track(1),track(2)]);await f.controller.play();await flush();await f.advance(10);
 const position=f.state().position;
 await f.controller.previewTransition();await f.controller.stopPreview();
 assert.equal(f.state().status,'playing');assert.ok(Math.abs(f.state().position-position)<.01);
 await f.controller.previewTransition();f.controller.stop();await f.controller.stopPreview();
 assert.equal(f.state().status,'idle');assert.equal(f.state().previewing,false);
 assert.equal(f.context.sources.filter(s=>!s.disconnected).length,0);
});

test('Stop during preview worklet creation prevents late audio from starting', async t => {
 let release, held=false;
 const f=fixture(t,{createStretch:async()=>held?new Promise(r=>{release=r}):new Node()});
 f.controller.setQueue([track(1),track(2,{bpm:126})]);await f.controller.play();await flush();
 held=true;const pending=f.controller.previewTransition();await flush();f.controller.stop();release(new Node());await pending;
 assert.equal(f.state().status,'idle');assert.equal(f.state().previewing,false);assert.equal(f.context.sources.filter(s=>!s.disconnected).length,0);
});

test('style, volume and bass selections change scheduled audio and persist across Stop', async t => {
 const f=fixture(t);f.controller.setQueue([track(1),track(2,{bpm:126})]);await f.controller.play();await flush();
 const shape={style:'fade',volume:'linear',bass:'off'};
 assert.equal(f.controller.setTransitionShape(shape),true);await flush();
 assert.equal(f.state().transition.phraseAligned,false);assert.equal(f.state().decks[1].rate,1);
 const curves=f.context.gains.filter(g=>!g.disconnected).flatMap(g=>g.gain.events.filter(e=>e.type==='curve'));
 assert.ok(curves.some(c=>Math.abs(c.values[32]-32/63)<1e-6));
 assert.ok(f.context.filters.filter(n=>!n.disconnected && n.type==='lowshelf').every(n=>n.gain.events.filter(e=>e.type==='curve').every(e=>e.values.every(v=>v===0))));
 const transition=f.state().transition;await f.advance(transition.startsIn+1);
 assert.equal(f.controller.setTransitionShape({...shape,bass:'midpoint'}),false);
 f.controller.stop();assert.deepEqual(f.state().shape,shape);
 assert.equal(f.controller.setTransitionShape({...shape,style:'bogus'}),false);
});

test('Stop during background section analysis prevents late playback', async t => {
 let finish, entered;
 const started=new Promise(resolve=>entered=resolve);
 const f=fixture(t,{analyzeSections:async (_buffer,hash)=>{
   assert.match(hash,/^[a-f0-9]{64}$/);entered();return new Promise(resolve=>finish=resolve);
 }});
 f.controller.setQueue([track(1)]);
 const playing=f.controller.play();await started;
 f.controller.stop();finish(null);await playing;
 assert.equal(f.context.sources.length,0);assert.equal(f.state().status,'idle');
});
test('section worker failure leaves ordinary playback available', async t => {
 const f=fixture(t,{analyzeSections:async ()=>{throw Error('worker unavailable');}});
 f.controller.setQueue([track(1)]);await f.controller.play();
 assert.equal(f.state().status,'playing');assert.equal(f.context.sources.length,1);
});
