const {test,after}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),ts=require('typescript');
const output=fs.mkdtempSync(path.join(os.tmpdir(),'segue-cues-'));after(()=>fs.rmSync(output,{recursive:true,force:true}));
const program=ts.createProgram([path.resolve(__dirname,'../src/audio-cues.ts')],{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,outDir:output,strict:true,skipLibCheck:true,types:[]});assert.equal(ts.getPreEmitDiagnostics(program).length,0);program.emit();const {analyzeAudioCues,windowRms}=require(path.join(output,'audio-cues.js'));
function audio(duration,sample,stereo=false){const length=duration*1000;const left=Float32Array.from({length},(_,i)=>sample(i/1000));return {duration,length,numberOfChannels:stereo?2:1,getChannelData:channel=>channel?Float32Array.from(left,x=>-x):left};}

test('quiet intros and already-faded outros produce usable edge cues',()=>{
 const cues=analyzeAudioCues(audio(30,t=>t<4?0:t<20?.5:.5*Math.exp(-(t-20))));
 assert.ok(cues.entry>=3.8&&cues.entry<=4);
 assert.ok(cues.exit>=20.6&&cues.exit<=21.1);
 assert.ok(windowRms(cues,cues.exit-4,4)>cues.threshold);
 assert.ok(windowRms(cues,26,4)<cues.threshold/10);
});
test('full-length steady music preserves source edges',()=>{
 const cues=analyzeAudioCues(audio(10,()=>.4));assert.equal(cues.entry,0);assert.equal(cues.exit,10);assert.equal(cues.silent,false);
});
test('sparse opening drum hits are preserved instead of skipped as silence',()=>{
 const cues=analyzeAudioCues(audio(15,t=>t<3?0:(t-3)%0.5<0.12?.5:0));
 assert.ok(cues.entry>=2.8&&cues.entry<=3);
});
test('opposite-phase stereo remains audible and isolated tail clicks are ignored',()=>{
 const cues=analyzeAudioCues(audio(20,t=>t<12?.4:t>19&&t<19.05?.9:0,true));
 assert.ok(cues.reference>.39);assert.ok(cues.exit<12.3);assert.ok(windowRms(cues,10,1)>.39);
});
test('silent and invalid samples do not invent an audible cue',()=>{
 for(const value of [0,NaN,Infinity]){const cues=analyzeAudioCues(audio(2,()=>value));assert.equal(cues.silent,true);assert.equal(windowRms(cues,0,2),0);}
});
test('trimming is bounded so extended build-ups are not silently skipped',()=>{
 const cues=analyzeAudioCues(audio(100,t=>t>=40&&t<45?.5:0));assert.equal(cues.entry,20);assert.equal(cues.exit,70);
});
test('RMS weighting accounts for partially covered bins and out-of-track silence',()=>{
 const cues=analyzeAudioCues(audio(2,()=>.5));assert.ok(Math.abs(windowRms(cues,.05,.2)-.5)<1e-5);
 assert.ok(Math.abs(windowRms(cues,1.9,.2)-Math.sqrt(.125))<1e-5);
});
