const {test,after}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),ts=require('typescript');
const output=fs.mkdtempSync(path.join(os.tmpdir(),'segue-sections-'));
after(()=>fs.rmSync(output,{recursive:true,force:true}));
const program=ts.createProgram([path.resolve(__dirname,'../src/section-placement.ts'),path.resolve(__dirname,'../src/section-cache.ts')],{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,rootDir:path.resolve(__dirname,'../..'),outDir:output,strict:true,skipLibCheck:true,types:[]});
const errors=ts.getPreEmitDiagnostics(program);assert.equal(errors.length,0,ts.formatDiagnosticsWithColorAndContext(errors,{getCanonicalFileName:n=>n,getCurrentDirectory:()=>process.cwd(),getNewLine:()=> '\n'}));program.emit();
const {analyzeSections,sectionAt,detectSectionEvents}=require(path.join(output,'segue-desktop/src/section-analysis.js'));
const {rankSectionTransitions,scoreSectionCandidate,sectionGains,sectionCuePositions}=require(path.join(output,'segue-desktop/src/section-planner.js'));
const {crossoverPhase,atLandmark}=require('../prototypes/section-aware/experiments.cjs');
function audio(seconds,fn,stereo=false){const sampleRate=12000,data=Float32Array.from({length:seconds*sampleRate},(_,i)=>fn(i/sampleRate));return {sampleRate,length:data.length,duration:seconds,numberOfChannels:stereo?2:1,getChannelData:i=>i?Float32Array.from(data,v=>-v):data};}
function fixture({duration=80,bpm=120,confidence=.9,rms=.2,density=.2,key='A minor',mutate}={}){
 const frames=Array.from({length:duration*10},(_,i)=>({time:i/10,rms,bands:[.05,.1,.2,.3,.25,.1],tone:.6,attack:0,flux:0,density}));if(mutate)frames.forEach(mutate);
 const sections={version:'sections-v2',duration,hop:.1,regions:[{start:0,end:duration}],frames,events:[]};
 return {sections,cues:{duration,levels:Float32Array.from(frames,f=>f.rms),step:.1,reference:rms,threshold:.02,entry:0,exit:duration,peak:.5,silent:rms===0},beats:Array.from({length:Math.floor(duration*bpm/60)},(_,i)=>i*60/bpm),metadata:{id:'test',bpm,key,energy:.5,analysisConfidence:confidence}};
}
function candidate(patch={}){return {outgoing:76,incoming:0,overlapSeconds:4,overlapBars:null,outgoingRate:1,incomingRate:1,beatMatched:false,curve:'smooth',...patch};}
test('equal-loudness spectral changes create boundaries without inventing vocal labels',()=>{
 const s=analyzeSections(audio(6,t=>.3*Math.sin(2*Math.PI*(t<3?220:2200)*t)));
 assert.ok(s.events.some(e=>Math.abs(e.time-3)<.5&&e.kind==='texture-change'));
 assert.ok(sectionAt(s,1).bands[2]>.8);assert.ok(sectionAt(s,4).bands[4]>.8);
 assert.ok(!JSON.stringify(s).includes('vocal'));
});
test('opposite-phase stereo retains real energy and spectral content',()=>{
 const a=analyzeSections(audio(2,t=>.2*Math.sin(2*Math.PI*440*t))),b=analyzeSections(audio(2,t=>.2*Math.sin(2*Math.PI*440*t),true));
 assert.ok(Math.abs(a.frames[8].rms-b.frames[8].rms)<1e-6);assert.deepEqual(a.frames[8].bands,b.frames[8].bands);
});
test('analysis is bounded to track edges and never treats the unexamined middle as silence',()=>{
 const s=analyzeSections(audio(112,t=>.1*Math.sin(2*Math.PI*440*t)));
 assert.equal(s.frames.length,1050);assert.equal(sectionAt(s,48),null);assert.ok(sectionAt(s,60));assert.equal(sectionAt(s,112),null);
 assert.equal(sectionAt(s,NaN),null);assert.throws(()=>analyzeSections({...audio(1,()=>0),sampleRate:0}));
});
test('silence, pauses and energy entrances are distinguished from supported texture',()=>{
 const s=analyzeSections(audio(6,t=>t<2||t>=4?0:.3*Math.sin(2*Math.PI*500*t)));
 assert.ok(s.events.some(e=>e.kind==='pause-end'&&Math.abs(e.time-2)<.6));assert.ok(s.events.some(e=>e.kind==='pause-start'&&Math.abs(e.time-4)<.6));
 assert.ok(s.frames.every(f=>[f.rms,f.tone,f.flux,f.attack,f.density,...f.bands].every(Number.isFinite)));
});
test('all gain shapes are continuous, bounded and equal-power',()=>{
 for(const curve of ['smooth','late-entry','early-entry'])for(let i=0;i<=100;i++){
  const [a,b]=sectionGains(curve,i/100);assert.ok(a>=0&&a<=1&&b>=0&&b<=1);assert.ok(Math.abs(a*a+b*b-1)<1e-10);
 }
 assert.equal(sectionGains('late-entry',0)[0],1);assert.equal(sectionGains('early-entry',1)[1],1);
});
test('combined sustained silence is rejected while a pause bridged by the other track can pass',()=>{
 const outgoing=fixture({mutate:f=>{if(f.time>=77&&f.time<79)f.rms=0}});
 const silent=fixture({mutate:f=>{if(f.time>=1&&f.time<3)f.rms=0}}),steady=fixture();
 assert.equal(scoreSectionCandidate({outgoing,incoming:silent},candidate()),null);
 assert.ok(scoreSectionCandidate({outgoing,incoming:steady},candidate()));
});
test('competing percussion is penalized more than a sparse original-tempo bridge',()=>{
 const outgoing=fixture({density:1}),busy=fixture({bpm:175,density:1}),sparse=fixture({bpm:175,density:0});
 const a=scoreSectionCandidate({outgoing,incoming:busy},candidate()),b=scoreSectionCandidate({outgoing,incoming:sparse},candidate());
 assert.ok(b.score>a.score);assert.ok(a.metrics.rhythmConflict>b.metrics.rhythmConflict);
});
test('an acoustic release is preferred to cutting active material at the same location',()=>{
 const outgoing=fixture(),incoming=fixture();
 const c=candidate({outgoing:72});const active=scoreSectionCandidate({outgoing,incoming},c);
 outgoing.sections.events=[{time:76,strength:1,kind:'energy-release'}];const release=scoreSectionCandidate({outgoing,incoming},c);
 assert.ok(release.score>active.score);assert.ok(release.metrics.endpointRisk<active.metrics.endpointRisk);
});
test('retention, actual playback rates and minimum current position are hard constraints',()=>{
 const outgoing=fixture(),incoming=fixture(),input={outgoing,incoming,outgoingRate:1.5,minimumOutgoing:70,maxIntroSkip:2,maxOutroSkip:2,tempoMatching:false};
 const result=rankSectionTransitions(input);assert.ok(result.candidates.length);
 for(const c of result.candidates){assert.ok(c.outgoing>=70);assert.ok(c.outgoing+c.overlapSeconds*1.5<=80.00001);assert.ok(c.incoming<=2.00001);assert.ok(c.metrics.skipped<=4.00001);}
 assert.equal(rankSectionTransitions({...input,minimumOutgoing:79.9}).candidates.length,0);
});
test('uncertain or irregular grids cannot authorize beat matching; manual bars fall back explicitly',()=>{
 const outgoing=fixture({confidence:.2}),incoming=fixture();
 const result=rankSectionTransitions({outgoing,incoming,overlapBars:8});assert.ok(result.candidates.length);assert.ok(result.candidates.every(c=>!c.beatMatched&&c.overlapBars===null&&c.overlapSeconds===4));assert.match(result.reasons.join(),/Unreliable/);
 outgoing.metadata.analysisConfidence=.9;outgoing.beats=[0,1,3];assert.ok(rankSectionTransitions({outgoing,incoming}).candidates.every(c=>!c.beatMatched));
});
test('tempo-matched candidates stay on bar grids and count the actual outgoing tempo',()=>{
 const outgoing=fixture({bpm:120}),incoming=fixture({bpm:126});
 const result=rankSectionTransitions({outgoing,incoming,overlapBars:4,outgoingRate:1.02},20);
 const matched=result.candidates.filter(c=>c.beatMatched);assert.ok(matched.length);
 for(const c of matched){assert.ok(Math.abs(c.overlapSeconds-960/122.4)<1e-9);assert.ok(Math.abs(c.outgoing/2-Math.round(c.outgoing/2))<1e-6);assert.ok(Math.abs(c.incoming/(240/126)-Math.round(c.incoming/(240/126)))<1e-6);}
});
test('steady content does not gain score by skipping music; rankings are deterministic and diverse',()=>{
 const input={outgoing:fixture(),incoming:fixture(),tempoMatching:false};const r=rankSectionTransitions(input);
 assert.equal(r.candidates[0].metrics.skipped,0);assert.deepEqual(r,rankSectionTransitions(input));assert.equal(r.candidates.length,3);
 assert.equal(new Set(r.candidates.map(c=>JSON.stringify([c.outgoing,c.incoming,c.overlapSeconds,c.curve]))).size,3);
 assert.throws(()=>rankSectionTransitions({...input,overlapBars:4,overlapSeconds:3}));assert.throws(()=>rankSectionTransitions({...input,outgoingRate:NaN}));
});

test('fractional track duration keeps the first outro frame inside its analyzed region',()=>{
 const buffer=audio(112.013,t=>.1*Math.sin(2*Math.PI*200*t));
 const s=analyzeSections(buffer),start=s.regions[1].start;
 assert.ok(sectionAt(s,start));assert.ok(s.frames.every(f=>s.regions.some(r=>f.time>=r.start&&f.time<r.end)));
});

test('later intro events survive crowded early boundaries within a bounded search',()=>{
 const incoming=fixture();
 incoming.sections.events=[...Array.from({length:24},(_,i)=>({time:i*.3,kind:'energy-rise',strength:1})),{time:17,kind:'energy-rise',strength:.8}];
 const positions=sectionCuePositions(incoming,0,24,false,false,4,1);
 assert.ok(positions.includes(17));assert.ok(positions.includes(0));assert.ok(positions.includes(24));
 assert.ok(positions.length<=12);
 assert.deepEqual(positions,sectionCuePositions(incoming,0,24,false,false,4,1));
});

test('17-second entrance is evaluated while explicit retention limits still apply',()=>{
 const outgoing=fixture(),incoming=fixture(),c=candidate({incoming:17});
 assert.ok(scoreSectionCandidate({outgoing,incoming},c));
 assert.equal(scoreSectionCandidate({outgoing,incoming,maxIntroSkip:8},c),null);
 assert.equal(scoreSectionCandidate({outgoing,incoming},candidate({incoming:25})),null);
 const result=rankSectionTransitions({outgoing,incoming,tempoMatching:false,overlapSeconds:4});
 assert.ok(result.entryAlternatives.some(c=>c.incoming>=16));
 assert.equal(result.candidates[0].metrics.skipped,0,'later exploration must not silently replace the full intro on steady content');
 assert.equal(rankSectionTransitions({outgoing,incoming,maxIntroSkip:7}).entryAlternatives.length,0);
});

test('wider search still rejects an overlap entering unexamined audio',()=>{
 const outgoing=fixture(),incoming=fixture();
 incoming.sections.regions=[{start:0,end:20},{start:60,end:80}];
 assert.equal(scoreSectionCandidate({outgoing,incoming},candidate({incoming:17})),null);
 const result=rankSectionTransitions({outgoing,incoming,tempoMatching:false});
 for(const c of [...result.candidates,...result.entryAlternatives])assert.ok(c.incoming+c.overlapSeconds<=20.0001);
});

test('landmark aligns equal gains for each curve and preserves the outgoing ending at real rates',()=>{
 for(const curve of ['smooth','late-entry','early-entry']){
  const base=candidate({outgoing:60,outgoingRate:1.2,incomingRate:.95,curve});
  for(const seconds of [4,8,16]){
   const aligned=atLandmark(base,17,seconds),phase=crossoverPhase(curve);
   const [a,b]=sectionGains(curve,phase);
   assert.ok(Math.abs(a-b)<1e-10);
   assert.ok(Math.abs(aligned.incoming+phase*seconds*.95-17)<1e-10);
   assert.ok(Math.abs(aligned.outgoing+seconds*1.2-(60+4*1.2))<1e-10);
   assert.equal(aligned.beatMatched,false);assert.equal(aligned.overlapBars,null);
  }
 }
});

test('invalid landmarks cannot create negative source positions or invent alignment',()=>{
 assert.throws(()=>atLandmark(candidate(),1,16),/Insufficient/);
 assert.throws(()=>atLandmark(candidate(),NaN),/Invalid/);
 assert.throws(()=>atLandmark(candidate(),17,0),/Invalid/);
 assert.throws(()=>atLandmark(candidate({incomingRate:0}),17),/Invalid/);
 assert.throws(()=>crossoverPhase('unknown'),/Unknown/);
});

const {selectSectionPlacement}=require(path.join(output,'segue-desktop/src/section-placement.js'));
test('live placement preserves the fixed overlap and honors the scheduling floor',()=>{
 const outgoing=fixture(),incoming=fixture();
 const input={outgoing,incoming,outgoingRate:1,minimumOutgoing:72,overlapSeconds:4};
 const plan={incomingRate:1,overlap:4,beatMatched:false,fallbackOutgoing:76,fallbackIncoming:0};
 const choice=selectSectionPlacement(input,plan);
 assert.ok(choice);assert.ok(choice.outgoing>=72&&choice.outgoing+4<=80);
 assert.ok(choice.incoming>=0&&choice.incoming+4<=80);
 assert.equal(selectSectionPlacement({...input,minimumOutgoing:79},plan),null);
});
test('live placement uses the audible gain shape when judging overlap gaps',()=>{
 const outgoing=fixture(),incoming=fixture();
 const plan={incomingRate:1,overlap:4,beatMatched:false,fallbackOutgoing:76,fallbackIncoming:0};
 assert.equal(selectSectionPlacement({outgoing,incoming,overlapSeconds:4,gains:()=>[0,0]},plan),null);
});

const {validSections}=require(path.join(output,'segue-desktop/src/section-cache.js'));
test('cached evidence requires matching version, duration and complete finite foreground frames',()=>{
 const s=analyzeSections(audio(3,t=>.3*Math.sin(2*Math.PI*440*t)));
 assert.equal(validSections(s,3),true);
 assert.equal(validSections({...s,version:'sections-v1'},3),false);
 assert.equal(validSections(s,4),false);
 assert.equal(validSections({...s,frames:s.frames.slice(1)},3),false);
 const bad=structuredClone(s);bad.frames[0].foreground=NaN;
 assert.equal(validSections(bad,3),false);
});
test('edge-only worker samples produce the same evidence as the full buffer',()=>{
 const a=audio(110,t=>.2*Math.sin(2*Math.PI*440*t));
 const full=analyzeSections(a);
 const sparse=analyzeSections({...a,getChannelData:()=>{throw Error('full read');},
   readChannel:(channel,start,end)=>a.getChannelData(channel).slice(start,end)});
 assert.deepEqual(sparse,full);
 assert.equal(validSections(sparse,110),true);
});
test('sustained foreground competition influences joint placement without claiming vocals',()=>{
 const outgoing=fixture({mutate:f=>{f.sustain=.9;f.foreground=.5}});
 const busy=fixture({mutate:f=>{f.sustain=.9;f.foreground=.5}});
 const clear=fixture({mutate:f=>{f.sustain=0;f.foreground=0}});
 const c=candidate({outgoing:72});
 const first=scoreSectionCandidate({outgoing,incoming:busy},c);
 const second=scoreSectionCandidate({outgoing,incoming:clear},c);
 assert.ok(first.metrics.foregroundConflict>second.metrics.foregroundConflict);
 assert.ok(first.score<second.score);
 assert.ok(first.metrics.sustainCutoff>0);
});
