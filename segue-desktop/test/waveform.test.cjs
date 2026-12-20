const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),ts=require('typescript');
const output=fs.mkdtempSync(path.join(os.tmpdir(),'segue-waveform-'));
after(()=>fs.rmSync(output,{recursive:true,force:true}));
const program=ts.createProgram([path.resolve(__dirname,'../src/waveform.ts')],{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,outDir:output,strict:true,skipLibCheck:true,types:[]});
assert.equal(ts.getPreEmitDiagnostics(program).length,0);program.emit();
const {buildWaveform,beatIndexAt,waveformBounds,timeAtPixel}=require(path.join(output,'waveform.js'));
const buffer=channels=>({length:channels[0].length,numberOfChannels:channels.length,getChannelData:channel=>Float32Array.from(channels[channel])});

test('compact peaks preserve a transient in the final uneven bucket',()=>{
 const peaks=buildWaveform(buffer([[0,0.3,-0.2,0,0,0,1]]),3);
 assert.equal(peaks.length,6);assert.ok(Math.abs(peaks[2]+0.2)<1e-6);assert.equal(peaks[5],1);
});
test('opposite-phase stereo retains its waveform instead of cancelling to silence',()=>{
 assert.deepEqual(Array.from(buildWaveform(buffer([[1,0.5],[-1,-0.5]]),1)),[-1,1]);
});
test('silent, short, and invalid samples produce finite bounded peaks',()=>{
 assert.deepEqual(Array.from(buildWaveform(buffer([[0]]))),[0,0]);
 assert.deepEqual(Array.from(buildWaveform(buffer([[NaN,Infinity,-4,3]]),1)),[-1,1]);
 const peaks=buildWaveform(buffer([Array(10000).fill(0.2)]));assert.equal(peaks.length,8192);
});
test('beat lookup uses detected timestamps, including pickup silence and uneven intervals',()=>{
 const beats=[0.4,0.9,1.45,2.1];
 assert.equal(beatIndexAt(beats,0.2),null);assert.equal(beatIndexAt(beats,0.4),0);assert.equal(beatIndexAt(beats,1.44),1);assert.equal(beatIndexAt(beats,2.2),3);assert.equal(beatIndexAt([],1),null);
});
test('follow bounds clamp to both ends while keeping a 16-second window',()=>{
 assert.deepEqual(waveformBounds(120,2,true),{start:0,end:16});
 assert.deepEqual(waveformBounds(120,60,true),{start:56,end:72});
 assert.deepEqual(waveformBounds(120,119,true),{start:104,end:120});
 assert.deepEqual(waveformBounds(7,4,true),{start:0,end:7});
 assert.deepEqual(waveformBounds(120,60,false),{start:0,end:120});
});
test('click positions map to source seconds in either view and clamp outside the plot',()=>{
 assert.equal(timeAtPixel(50,100,{start:56,end:72}),64);
 assert.equal(timeAtPixel(-10,100,{start:0,end:120}),0);
 assert.equal(timeAtPixel(110,100,{start:0,end:120}),120);
});
