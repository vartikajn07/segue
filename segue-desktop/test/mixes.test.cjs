const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),ts=require('typescript');
const output=fs.mkdtempSync(path.join(os.tmpdir(),'segue-mixes-'));
after(()=>fs.rmSync(output,{recursive:true,force:true}));
const program=ts.createProgram([path.resolve(__dirname,'../src/mixes.ts')],{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,rootDir:path.resolve(__dirname,'../..'),outDir:output,strict:true,skipLibCheck:true,types:[]});
assert.equal(ts.getPreEmitDiagnostics(program).length,0);program.emit();
const {readMixes,newMixSettings,trackIdentity}=require(path.join(output,'segue-desktop/src/mixes.js'));
const {transitionCurves,DEFAULT_SHAPE}=require(path.join(output,'segue-desktop/src/transition-shape.js'));
test('mix storage preserves paths and validated overrides, rejecting corrupt entries',()=>{
 const mix={id:'test',name:'After hours',paths:['C:\\Music\\song.flac'],updatedAt:'2026-10-18',...newMixSettings()};
 const read=value=>readMixes({getItem:()=>JSON.stringify(value)});
 assert.deepEqual(read([mix]),[mix]);
 assert.deepEqual(read([mix,{...mix,shape:{...mix.shape,volume:'boost'}},{...mix,overrides:{...mix.overrides,overlapBars:3}},{...mix,paths:[3]}]),[mix]);
 assert.throws(()=>read({}));assert.throws(()=>readMixes({getItem:()=>'{bad'}));
});
test('all transition shapes retain exact endpoints and avoid amplification',()=>{
 for(const style of ['auto','fade','rise','blend'])for(const volume of ['smooth','linear'])for(const bass of ['midpoint','gradual','off']){
  const c=transitionCurves({style,volume,bass});
  assert.equal(c.outgoing[0],1);assert.ok(Math.abs(c.outgoing.at(-1))<1e-6);assert.equal(c.incoming[0],0);assert.equal(c.incoming.at(-1),1);
  for(let i=0;i<64;i++){assert.ok(c.outgoing[i]>=0&&c.outgoing[i]<=1);assert.ok(c.incoming[i]>=0&&c.incoming[i]<=1);assert.ok(c.incomingBass[i]>=-9&&c.incomingBass[i]<=0);if(i){assert.ok(c.outgoing[i]<=c.outgoing[i-1]);assert.ok(c.incoming[i]>=c.incoming[i-1]);}}
 }
 const c=transitionCurves(DEFAULT_SHAPE);assert.ok(Math.abs(c.outgoingBass[0])<1e-6);assert.equal(c.outgoingBass.at(-1),-9);assert.ok(Math.abs(c.incomingBass.at(-1))<1e-6);
 assert.ok(transitionCurves({...DEFAULT_SHAPE,style:'rise'}).incoming[32]<c.incoming[32]);
});
test('track labels strip file extensions and numbering without inventing artist metadata',()=>{
 assert.deepEqual(trackIdentity('00 - David Guetta - Titanium.flac'),{artist:'David Guetta',title:'Titanium'});
 assert.deepEqual(trackIdentity('Billie Jean Michael Jackson 128 Kbps.mp3'),{artist:'Local audio',title:'Billie Jean Michael Jackson 128 Kbps'});
});
