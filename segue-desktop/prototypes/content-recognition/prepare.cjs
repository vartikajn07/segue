#!/usr/bin/env node
/** Preserve the existing engine's decisions and inferred bar grid as placement constraints. */
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),zlib=require('node:zlib'),crypto=require('node:crypto'),ts=require('typescript');
const repo=path.resolve(__dirname,'../../..'),dest=path.join(repo,'test-results/content-recognition');
fs.mkdirSync(dest,{recursive:true});
const original=JSON.parse(fs.readFileSync(path.join(repo,'test-results/section-prototype/answer-key-and-diagnostics.json')));
const unseen=JSON.parse(fs.readFileSync(path.join(repo,'test-results/unseen-pairs/answer-key-and-diagnostics.json')));
const compiled=fs.mkdtempSync(path.join(os.tmpdir(),'segue-grid-'));
try{
 const program=ts.createProgram([path.join(repo,'segue-desktop/src/mix-planner.ts')],{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,rootDir:repo,outDir:compiled,strict:true,skipLibCheck:true,types:[]});
 const errors=ts.getPreEmitDiagnostics(program);if(errors.length)throw Error('Grid helper typecheck failed');program.emit();
 const {barBeats}=require(path.join(compiled,'segue-desktop/src/mix-planner.js'));
 const tracks=original.tracks.map(t=>{
  const cached=JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(repo,'.section-cache',t.hash+'.json.gz'))));
  const file=path.join(repo,'songs',t.name),audioSha256=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const cues={...cached.cues,levels:Float32Array.from(cached.cues.levels)};
  return {name:t.name,file,audioSha256,cues:{duration:cues.duration,entry:cues.entry,exit:cues.exit,reference:cues.reference,peak:cues.peak},
   bars:barBeats(cues,cached.metadata.beatTicks),metadata:t.metadata};
 });
 const pairs=[...original.pairs,...unseen.pairs].map((p,i)=>{
  const reference=p.clips.find(c=>c.source==='baseline');if(!reference)throw Error('Missing existing-engine baseline');
  const c=reference.candidate;
  return {id:String(i+1).padStart(2,'0'),outgoing:p.outgoing,incoming:p.incoming,
   plan:Object.fromEntries(['kind','outgoing','incoming','overlapSeconds','overlapBars','outgoingRate','incomingRate','beatMatched','curve'].filter(k=>k in c).map(k=>[k,c[k]]))};
 });
 for(const [file,hash] of Object.entries(unseen.snapshot)){
  if(crypto.createHash('sha256').update(fs.readFileSync(path.join(repo,file))).digest('hex')!==hash)throw Error('Existing engine differs from frozen baseline: '+file);
 }
 fs.writeFileSync(path.join(dest,'inputs.json'),JSON.stringify({engineSnapshot:unseen.snapshot,tracks,pairs},null,2));
 console.log('Prepared '+tracks.length+' recordings and '+pairs.length+' unchanged engine plans.');
}finally{fs.rmSync(compiled,{recursive:true,force:true});}
