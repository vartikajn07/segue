const {test,after}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),ts=require('typescript');
const output=fs.mkdtempSync(path.join(os.tmpdir(),'segue-eq-'));after(()=>fs.rmSync(output,{recursive:true,force:true}));
const program=ts.createProgram([path.resolve(__dirname,'../src/equalizer.ts')],{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,outDir:output,strict:true,skipLibCheck:true,types:[]});assert.equal(ts.getPreEmitDiagnostics(program).length,0);program.emit();
const {DEFAULT_EQ,EQ_PRESETS,validEqualizer,readEqualizer,eqHeadroom,EqualizerOutput}=require(path.join(output,'equalizer.js'));
class Param {constructor(){this.value=0;this.events=[];}cancelScheduledValues(time){this.events.push(['cancel',time]);}setTargetAtTime(value,time,constant){this.events.push(['target',value,time,constant]);}}
class Node {constructor(){this.connections=[];for(const name of ['gain','frequency','Q','threshold','knee','ratio','attack','release'])this[name]=new Param();}connect(node,...args){this.connections.push([node,...args]);}disconnect(){this.disconnected=true;}}
function context(){const nodes=[],meters=[];const node=()=>{const n=new Node();nodes.push(n);return n;};return {nodes,meters,sampleRate:32000,currentTime:5,destination:{},createGain:node,createBiquadFilter:node,createChannelSplitter:node,createDynamicsCompressor:()=>{const n=node();n.reduction=-2;return n;},createAnalyser:()=>{const n=node();n.getFloatTimeDomainData=data=>data.fill(meters.indexOf(n)===0?.25:-.75);meters.push(n);return n;}};}
test('stored EQ is validated and copied; malformed or inaccessible storage uses Flat',()=>{
 const v={enabled:false,preamp:-3,bands:[...EQ_PRESETS['Bass emphasis']]};const read=readEqualizer({getItem:()=>JSON.stringify(v)});assert.deepEqual(read,v);
 const copied=validEqualizer(v);copied.bands[0]=0;assert.equal(v.bands[0],3);
 for(const bad of [null,{}, {...v,bands:[1]}, {...v,preamp:1},{...v,bands:Array(10).fill(NaN)}, {...v,bands:Array(10).fill(7)}])assert.equal(validEqualizer(bad),null);
 for(const getItem of [()=>'{bad',()=>{throw Error('denied');}])assert.deepEqual(readEqualizer({getItem}),DEFAULT_EQ);
});
test('boosts reserve headroom while cuts and bypass do not',()=>{
 assert.equal(eqHeadroom(DEFAULT_EQ),0);assert.equal(eqHeadroom({...DEFAULT_EQ,bands:EQ_PRESETS['Bass emphasis']}),8);
 assert.equal(eqHeadroom({...DEFAULT_EQ,bands:Array(10).fill(-6)}),0);assert.equal(eqHeadroom({...DEFAULT_EQ,enabled:false,bands:Array(10).fill(6)}),0);
});
test('EQ updates use smooth targets; bypass flattens every band and preamp',()=>{
 const c=context(),eq=new EqualizerOutput(c,{...DEFAULT_EQ,bands:EQ_PRESETS['Bass emphasis'],preamp:-2});
 assert.ok(Math.abs(eq.input.gain.value-10**(-10/20))<1e-9);
 const filters=c.nodes.filter(n=>n.type==='peaking');assert.equal(filters.length,10);assert.ok(filters.every(n=>n.frequency.value<c.sampleRate/2));
 eq.apply({...DEFAULT_EQ,enabled:false});assert.deepEqual(eq.input.gain.events.at(-1),['target',1,5,.02]);
 assert.ok(filters.every(n=>n.gain.events.at(-1)[1]===0));
 eq.dispose();assert.ok(c.nodes.every(n=>n.disconnected));
});
test('stereo meter reads the louder channel even for opposite polarities',()=>{
 const eq=new EqualizerOutput(context(),DEFAULT_EQ);const meter=eq.meter();assert.ok(Math.abs(meter.peakDb-20*Math.log10(.75))<1e-6);assert.equal(meter.reductionDb,2);
});
