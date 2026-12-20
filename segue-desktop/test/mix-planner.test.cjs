const {test,after}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),ts=require('typescript');
const output=fs.mkdtempSync(path.join(os.tmpdir(),'segue-mix-'));after(()=>fs.rmSync(output,{recursive:true,force:true}));
const program=ts.createProgram([path.resolve(__dirname,'../src/mix-planner.ts')],{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,outDir:output,strict:true,skipLibCheck:true,types:[]});assert.equal(ts.getPreEmitDiagnostics(program).length,0);program.emit();
const {selectMix,levelTrim,phraseAnchors,reliableGrid}=require(path.join(output,'mix-planner.js'));
const {analyzeAudioCues}=require(path.join(output,'audio-cues.js'));
function cues(sample,duration=80){const length=duration*1000,data=Float32Array.from({length},(_,i)=>sample(i/1000));return analyzeAudioCues({duration,length,numberOfChannels:1,getChannelData:()=>data});}
const steady=cues(()=>.4),beats=Array.from({length:160},(_,i)=>i*.5);
function input(overrides={}){return {outgoing:steady,incoming:steady,outgoingBeats:beats,incomingBeats:beats,outgoingRate:1,incomingRate:1,overlap:4,minimumOutgoing:0,fallbackOutgoing:76,fallbackIncoming:0,beatMatched:false,...overrides};}
test('steady tracks retain their edge cues without gratuitous skipping',()=>{const mix=selectMix(input());assert.equal(mix.outgoing,76);assert.equal(mix.incoming,0);});
test('compares boundaries and prefers an audible energy change over a featureless tail',()=>{
 const a=cues(t=>t<72?.4:.2),mix=selectMix(input({outgoing:a}));assert.ok(mix.candidates>1);assert.ok(mix.outgoing>=71.5&&mix.outgoing<=72.5);
});
test('search respects playback rate, current position, intro and outro bounds',()=>{
 const b=cues(t=>t<4?0:t<6?.2:.4);
 const config=input({incoming:b,outgoingRate:1.5,incomingRate:.95,minimumOutgoing:73,fallbackOutgoing:74,fallbackIncoming:b.entry});
 const mix=selectMix(config);assert.ok(mix.outgoing>=73&&mix.outgoing+6<=80);assert.ok(mix.incoming>=b.entry&&mix.incoming<=b.entry+8);assert.ok(mix.incoming+3.8<=b.exit);
 assert.equal(selectMix({...config,minimumOutgoing:79}),null);
});
test('silent windows and isolated clicks cannot form a sustained overlap',()=>{
 assert.equal(selectMix(input({incoming:cues(()=>0)})),null);
 const gaps={...steady,levels:Float32Array.from(steady.levels,(_,i)=>i%40===0?.5:0)};
 assert.equal(selectMix(input({incoming:gaps})),null);
});
test('repeated displaced energy boundaries inform estimated phrase phase',()=>{
 const a=cues(t=>Math.floor((t+14)/16)%2===0?.4:.1,128),grid=Array.from({length:256},(_,i)=>i*.5);
 const anchors=phraseAnchors(a,grid);assert.equal(anchors[0],2);assert.equal(anchors[1],18);
 assert.equal(phraseAnchors(steady,beats)[0],0);
});
test('beat-matched candidates stay on the grid and native mode ignores unreliable grids',()=>{
 const mix=selectMix(input({beatMatched:true,overlap:16,fallbackOutgoing:64}));assert.equal(mix.outgoing,64);assert.equal(mix.incoming,0);assert.equal(mix.estimatedPhrase,true);
 assert.deepEqual(selectMix(input({outgoingBeats:[NaN],incomingBeats:[7]})),selectMix(input()));
 assert.equal(reliableGrid(beats),true);assert.equal(reliableGrid([0,.5]),false);assert.equal(reliableGrid(beats.map((t,i)=>t+(i%2?.2:0))),false);
});
test('level balancing attenuates loud tracks, preserves quiet ones, and reserves peak headroom',()=>{
 assert.ok(Math.abs(levelTrim(cues(()=>.36))-.5)<1e-6);
 assert.equal(levelTrim(cues(()=>.05)),1);
 assert.equal(levelTrim({...steady,reference:.1,peak:1}),.7);
 assert.equal(levelTrim(cues(()=>0)),1);
});
