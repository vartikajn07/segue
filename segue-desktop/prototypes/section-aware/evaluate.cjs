#!/usr/bin/env node
/** Frozen planner comparison on previously untested ordered pairs; no tuning. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const repo=path.resolve(__dirname,'../../..'),args=process.argv.slice(2);
const option=(key,fallback)=>{const i=args.indexOf(key);return i<0?fallback:args[i+1]??fallback};
const dest=path.resolve(option('--out',path.join(repo,'test-results/unseen-pairs')));
const songs=path.resolve(option('--songs',path.join(repo,'songs')));
const reference=path.resolve(option('--reference',path.join(repo,'test-results/section-prototype/answer-key-and-diagnostics.json')));
const old=JSON.parse(fs.readFileSync(fs.existsSync(reference)?reference:path.join(__dirname,'evaluation-reference.json'),'utf8'));
const files=['segue-desktop/src/section-analysis.ts','segue-desktop/src/section-planner.ts','segue-desktop/src/audio-cues.ts','segue-desktop/src/mix-planner.ts','segue-desktop/src/playback.ts','segue-desktop/src/transition-overrides.ts','segue-desktop/src/transition-shape.ts','decision-engine/src/decision-engine.ts','decision-engine/src/camelot.ts','decision-engine/src/types.ts'];
const digest=()=>Object.fromEntries(files.map(file=>[file,crypto.createHash('sha256').update(fs.readFileSync(path.join(repo,file))).digest('hex')]));
const snapshot=digest();
const runtime=require('./run.cjs');
async function main(){
 if(fs.existsSync(path.join(dest,'answer-key-and-diagnostics.json')))throw Error('Choose a fresh --out folder');
 fs.mkdirSync(dest,{recursive:true});
 const tracks=[];for(const [i,t] of old.tracks.entries()){
  const loaded=await runtime.loadTrack(path.join(songs,t.name),i+1);
  if(loaded.hash!==t.hash)throw Error('Track or analysis changed since reference round: '+t.name);
  tracks.push(loaded);
 }
 const previous=new Set(old.pairs.map(p=>JSON.stringify([p.outgoing,p.incoming])));
 const pairs=[];for(const a of tracks)for(const b of tracks)if(a!==b&&!previous.has(JSON.stringify([a.name,b.name])))pairs.push([a,b]);
 const report={created:new Date().toISOString(),snapshot,
  scope:'Previously untested ORDERED PAIRS using the same five known tracks. Not held-out songs or a broad-genre validation.',
  policy:'Current score-ranked first candidate, no manual cues or retuning. Same 6s context and renderer as baseline. If planner has no candidate use the baseline and report fallback.',
  repeatedControls:'Two groups include a byte-identical concealed repeat; ratings are not independent.',tracks:tracks.map(t=>({name:t.name,hash:t.hash,timing:t.timing})),pairs:[]};
 const notes=['pair,outgoing,incoming,preferred_clip,naturalness_1_to_5,missing_music,comments'];
 const quoted=v=>'"'+String(v).replace(/"/g,'""')+'"';
 for(const [i,[a,b]] of pairs.entries()){
  const start=performance.now(),ranking=runtime.rankSectionTransitions({outgoing:a,incoming:b}),rankMs=performance.now()-start;
  const baseline=await runtime.currentBaseline(a,b),selected=ranking.candidates[0]??baseline;
  const id=String(i+1).padStart(2,'0'),folder=path.join(dest,'pair-'+id);fs.mkdirSync(folder,{recursive:true});
  const options=[{source:'baseline',candidate:baseline},{source:ranking.candidates.length?'prototype-top-ranked':'prototype-fallback',candidate:selected}];
  if(i===2||i===7)options.push({source:'repeat-prototype',candidate:selected});
  const hash=label=>crypto.createHash('sha256').update('unseen-v1'+a.hash+b.hash+label).digest('hex');
  options.sort((x,y)=>hash(x.source).localeCompare(hash(y.source)));
  const clips=[];let repeatedFile=null,repeatedSignal=null;
  for(const [j,c] of options.entries()){
   const clip=String.fromCharCode(65+j),file=path.join(folder,clip+'.mp3');
   let signal;
   if(c.source!=='baseline'&&repeatedFile){fs.copyFileSync(repeatedFile,file);signal=repeatedSignal;}
   else signal=runtime.render(runtime.command,a,b,c.candidate,file,runtime.sectionGains,runtime.levelTrim,6);
   if(c.source!=='baseline'){repeatedFile=file;repeatedSignal=signal;}
   clips.push({clip,...c,signal});
  }
  report.pairs.push({id,outgoing:a.name,incoming:b.name,rankMs,evaluated:ranking.evaluated,rejected:ranking.rejected,fallback:!ranking.candidates.length,clips});
  notes.push([id,a.name,b.name,'','','',''].map(quoted).join(','));
  console.log(JSON.stringify({pair:id,rankMs:Math.round(rankMs),clips:clips.length,fallback:!ranking.candidates.length}));
 }
 if(JSON.stringify(digest())!==JSON.stringify(snapshot))throw Error('Engine files changed during evaluation; discard run');
 fs.writeFileSync(path.join(dest,'answer-key-and-diagnostics.json'),JSON.stringify(report,null,2));
 fs.writeFileSync(path.join(dest,'listening-notes.csv'),notes.join('\n')+'\n');
 fs.writeFileSync(path.join(dest,'LISTEN-FIRST.md'),`# Unseen pairings — fixed engine comparison

Ten new ordered pairings, using the same five tracks. This tests new combinations, not new songs or broad genre coverage. The engine's settings and source hashes are frozen for this run. No song-specific cue timestamps are used.

Compare A/B within each folder; two folders also have C as a concealed repeated control. A few clips are deliberately identical. Ties and “none” are valid—do not force a winner. Letters are independent of earlier packs.

One option uses the existing playback planner and another the prototype's top-ranked choice. Use the same volume and rate continuity, phrase completion, energy flow, and missing music. All renders use the same processing and six seconds of context around the overlap. They approximate playback; they are not recordings of the Electron output chain. No new grunge effect is applied.

Fill listening-notes.csv before viewing answer-key-and-diagnostics.json. Keep this version fixed until the round is rated. Additional tracks from other genres are needed for a separate held-out-song evaluation.
`);
 console.log('Frozen evaluation: '+dest);
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(runtime.dispose);
