#!/usr/bin/env node
/** Offline engineering harness. Requires Node 22+, installed project deps and ffmpeg on PATH. */
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm'),zlib=require('node:zlib'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const ts=require('typescript');
const root=path.resolve(__dirname,'../..'),repo=path.resolve(root,'..');
const args=process.argv.slice(2);
function option(name,fallback){const i=args.indexOf(name);return i<0?fallback:args[i+1]??fallback;}
const songs=path.resolve(option('--songs',path.join(repo,'songs'))),dest=path.resolve(option('--out',path.join(repo,'test-results/section-prototype')));
const cache=path.resolve(option('--cache',path.join(repo,'.section-cache')));
const pairLimit=Number(option('--pairs','10'));if(!Number.isInteger(pairLimit)||pairLimit<1||pairLimit>100)throw Error('--pairs must be 1–100');
const analyzeOnly=args.includes('--analyze-only');
fs.mkdirSync(dest,{recursive:true});fs.mkdirSync(cache,{recursive:true});
const compiled=fs.mkdtempSync(path.join(os.tmpdir(),'segue-section-build-'));
const program=ts.createProgram([path.join(root,'src/section-planner.ts'),path.join(root,'src/playback.ts')],{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,rootDir:repo,outDir:compiled,strict:true,skipLibCheck:true,types:[]});
const diagnostics=ts.getPreEmitDiagnostics(program);if(diagnostics.length)throw Error(ts.formatDiagnosticsWithColorAndContext(diagnostics,{getCanonicalFileName:n=>n,getCurrentDirectory:()=>process.cwd(),getNewLine:()=> '\n'}));program.emit();
const mod=name=>require(path.join(compiled,'segue-desktop/src',name+'.js'));
const {analyzeSections,SECTION_VERSION}=mod('section-analysis');
const {rankSectionTransitions,scoreSectionCandidate,sectionGains}=mod('section-planner');
const {analyzeAudioCues}=mod('audio-cues'),{levelTrim}=mod('mix-planner');
const {PlaybackController}=mod('playback');
const {offlineBaseline,render}=require('./support.cjs');
const workerSource=fs.readFileSync(path.join(root,'src/analysis.worker.js'),'utf8');
const analysisHash=crypto.createHash('sha256').update(fs.readFileSync(path.join(root,'src/section-analysis.ts'))).update(workerSource).update(fs.readFileSync(path.join(root,'src/audio-cues.ts'))).update('stereo-44100-v1').digest('hex');
function command(exe,args,maxBuffer=512*1024*1024){const r=spawnSync(exe,args,{maxBuffer});if(r.error)throw r.error;if(r.status!==0)throw Error(`${exe}: ${r.stderr.toString().slice(-1500)}`);return r.stdout;}
function decode(file){
 const bytes=command('ffmpeg',['-v','error','-i',file,'-f','f32le','-ac','2','-ar','44100','pipe:1']);
 const raw=new Float32Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/4),length=raw.length/2;
 const channels=[new Float32Array(length),new Float32Array(length)],mono=new Float32Array(length);
 for(let i=0;i<length;i++){channels[0][i]=raw[2*i];channels[1][i]=raw[2*i+1];mono[i]=(raw[2*i]+raw[2*i+1])*.5;}
 return {mono,buffer:{duration:length/44100,length,sampleRate:44100,numberOfChannels:2,getChannelData:i=>channels[i]}};
}
function worker(){
 let handler,message;const sandbox={console,setTimeout,clearTimeout,performance,TextDecoder,TextEncoder,atob,btoa,location:{href:'file:///analysis.worker.js'},addEventListener:(event,fn)=>{if(event==='message')handler=fn},postMessage:m=>{message=m}};
 sandbox.self=sandbox;const context=vm.createContext(sandbox);
 sandbox.importScripts=(...scripts)=>{for(const script of scripts)vm.runInContext(fs.readFileSync(path.join(root,'node_modules/essentia.js/dist',path.basename(script)),'utf8'),context)};
 vm.runInContext(workerSource,context);
 return async (mono,duration)=>{await handler({data:{id:1,monoBuffer:mono.buffer,durationSeconds:duration}});if(!message.ok)throw Error(message.error);return message.result};
}
const analyze=worker();
async function loadTrack(file,id){
 const key=crypto.createHash('sha256').update(fs.readFileSync(file)).update(analysisHash).digest('hex');
 const cached=path.join(cache,key+'.json.gz');let data,hit=false,analysisMs=0,metadataMs=0;
 if(fs.existsSync(cached)){
  try{data=JSON.parse(zlib.gunzipSync(fs.readFileSync(cached)));hit=data.sections.version===SECTION_VERSION&&data.hash===key;}catch{}
 }
 const decodeStart=performance.now(),{mono,buffer}=decode(file),decodeMs=performance.now()-decodeStart;
 if(!hit){
  let start=performance.now();const metadata=await analyze(mono,buffer.duration);metadataMs=performance.now()-start;
  start=performance.now();const sections=analyzeSections(buffer);analysisMs=performance.now()-start;
  const cues=analyzeAudioCues(buffer);
  data={hash:key,metadata,sections,cues:{...cues,levels:Array.from(cues.levels)}};
  const temporary=cached+'.tmp';fs.writeFileSync(temporary,zlib.gzipSync(JSON.stringify(data)));fs.renameSync(temporary,cached);
 }
 console.log(JSON.stringify({track:path.basename(file),cacheHit:hit,decodeMs:Math.round(decodeMs),metadataMs:Math.round(metadataMs),sectionMs:Math.round(analysisMs),cacheBytes:fs.statSync(cached).size}));
 const metadata={id:String(id),bpm:data.metadata.bpm,key:data.metadata.musicalKey,energy:data.metadata.energy,analysisConfidence:data.metadata.confidence};
 return {id,file,name:path.basename(file),buffer,metadata,beats:data.metadata.beatTicks,sections:data.sections,cues:{...data.cues,levels:Float32Array.from(data.cues.levels)},timing:{cacheHit:hit,decodeMs,metadataMs,analysisMs,cacheBytes:fs.statSync(cached).size},hash:key};
}
async function main(){
 if(fs.existsSync(path.join(dest,'answer-key-and-diagnostics.json')))throw Error('Output already contains a listening round. Use --out with a new folder to preserve its clips and feedback.');
 const files=fs.readdirSync(songs).filter(n=>/\.(mp3|flac|wav|m4a|ogg)$/i.test(n)).sort().map(n=>path.join(songs,n));
 if(files.length<2)throw Error('Provide at least two audio files in --songs');
 const tracks=[];for(let i=0;i<files.length;i++)tracks.push(await loadTrack(files[i],i+1));
 const report={version:SECTION_VERSION,created:new Date().toISOString(),limits:'Acoustic proxies only. No semantic vocal/chorus/drop/instrument labels. Offline renders use ffmpeg atempo, neutral EQ and common midpoint bass shaping, not the live SoundTouch/compressor chain.',tracks:tracks.map(t=>({name:t.name,hash:t.hash,duration:t.buffer.duration,metadata:t.metadata,frames:t.sections.frames.length,events:t.sections.events,timing:t.timing})),pairs:[]};
 if(!analyzeOnly){
  // Round-robin offsets cover both outgoing and incoming roles before repeats.
  const pairs=[];for(let offset=1;offset<tracks.length;offset++)for(let i=0;i<tracks.length;i++)pairs.push([tracks[i],tracks[(i+offset)%tracks.length]]);
  const notes=['pair,outgoing,incoming,preferred_clip,continuity_1_to_5,phrase_completion_1_to_5,clashes_1_to_5,missing_music,comments'];
  for(const [index,[a,b]] of pairs.slice(0,pairLimit).entries()){
   const input={outgoing:a,incoming:b},start=performance.now(),ranking=rankSectionTransitions(input),rankMs=performance.now()-start;
   const baseline=await offlineBaseline(PlaybackController,a,b);
   const baselineScore=baseline.kind==='crossfade'?scoreSectionCandidate(input,baseline):null;
   const options=[{label:'baseline',candidate:baseline},...ranking.candidates.map((c,i)=>({label:'candidate-'+(i+1),candidate:c}))];
   // Deterministic concealed order for listening; key is separate from the ratings sheet.
   options.sort((x,y)=>crypto.createHash('sha256').update(a.hash+b.hash+x.label).digest('hex').localeCompare(crypto.createHash('sha256').update(a.hash+b.hash+y.label).digest('hex')));
   const pair=String(index+1).padStart(2,'0'),folder=path.join(dest,'pair-'+pair);fs.mkdirSync(folder,{recursive:true});
   const clips=[];
   for(const [i,entry] of options.entries()){
    const name=String.fromCharCode(65+i),file=path.join(folder,name+'.mp3');
    const signal=render(command,a,b,entry.candidate,file,sectionGains,levelTrim);
    clips.push({clip:name,source:entry.label,candidate:entry.candidate,signal});
   }
   report.pairs.push({id:pair,outgoing:a.name,incoming:b.name,rankMs,evaluated:ranking.evaluated,rejected:ranking.rejected,reasons:ranking.reasons,entryAlternatives:ranking.entryAlternatives,baselineScore,clips});
   const quote=v=>'"'+String(v).replace(/"/g,'""')+'"';notes.push([pair,a.name,b.name,'','','','','',''].map(quote).join(','));
   console.log(JSON.stringify({pair,outgoing:a.name,incoming:b.name,evaluated:ranking.evaluated,rankMs:Math.round(rankMs),clips:clips.length,best:ranking.candidates[0]&&{seconds:ranking.candidates[0].overlapSeconds,score:ranking.candidates[0].score,skipped:ranking.candidates[0].metrics.skipped}}));
  }
  fs.writeFileSync(path.join(dest,'listening-notes.csv'),notes.join('\n')+'\n');
 }
 fs.writeFileSync(path.join(dest,'answer-key-and-diagnostics.json'),JSON.stringify(report,null,2));
 fs.writeFileSync(path.join(dest,'LISTEN-FIRST.md'),`# Section-aware listening comparisons\n\nEach numbered folder contains A/B/C/D audio clips for one pair. One is the current playback planner; up to three are section-aware candidates. Order is concealed and repeatable. See listening-notes.csv for the track pairs.\n\nListen at the same comfortable volume. Each clip includes up to four seconds before and after the overlap. Compare continuity, phrase completion, competing sounds and whether musical material feels missing. Rate 1 (poor) to 5 (good); for clashes 5 means no distracting clash. "None" and "No preference" are valid answers.\n\nDo not open answer-key-and-diagnostics.json until after rating. These are offline approximations rendered through the same signal path for both planners: equal-power curves, RMS trim, midpoint bass swap, neutral EQ. ffmpeg atempo preserves pitch when a candidate changes tempo; this is not a recording of the Electron app. No gain normalization per clip is applied.\n\nThe heuristic score is not a probability or a claim of listening improvement. No model for vocals, chorus, drops or instruments is included. Default app playback remains the current planner pending listening results.\n`);
 console.log('Listening pack: '+dest);
}
const dispose=()=>fs.rmSync(compiled,{recursive:true,force:true});
module.exports={loadTrack,rankSectionTransitions,scoreSectionCandidate,sectionGains,levelTrim,command,render,dispose,
 currentBaseline:(a,b)=>offlineBaseline(PlaybackController,a,b)};
if(require.main===module)main().catch(error=>{console.error(error);process.exitCode=1}).finally(dispose);
