/** Adapt the unmodified playback planner to offline buffers. No audio quality is mocked here: this gets timing only. */
exports.offlineBaseline=async function(PlaybackController,a,b){
 class Param{constructor(){this.value=0}setValueAtTime(v){this.value=v}setTargetAtTime(v){this.value=v}setValueCurveAtTime(){}cancelScheduledValues(){}}
 class Node{constructor(){for(const name of ['gain','frequency','Q','playbackRate','threshold','knee','ratio','attack','release'])this[name]=new Param();this.reduction=0}connect(){}disconnect(){}start(){}stop(){}getFloatTimeDomainData(x){x.fill(0)}}
 const context={currentTime:0,sampleRate:44100,destination:{},createGain:()=>new Node(),createBiquadFilter:()=>new Node(),createDynamicsCompressor:()=>new Node(),createChannelSplitter:()=>new Node(),createAnalyser:()=>new Node(),createBufferSource:()=>new Node(),resume:async()=>{},suspend:async()=>{},close:async()=>{},decodeAudioData:async bytes=>new Uint8Array(bytes)[0]===1?a.buffer:b.buffer};
 let state;const player=new PlaybackController({createContext:()=>context,setTimer:()=>0,clearTimer(){},createStretch:async()=>new Node(),load:async id=>({bytes:new Uint8Array([id]).buffer,beatTicks:id===1?a.beats:b.beats}),onState:s=>state=s});
 const track=(t,id)=>({id,filename:t.name,missing:0,analysis_status:'analyzed',bpm:t.metadata.bpm,musical_key:t.metadata.key,energy:t.metadata.energy,confidence:t.metadata.analysisConfidence});
 try{
  player.setQueue([track(a,1),track(b,2)]);await player.preparePreview(1);
  if(!state.transition)throw Error('Current planner did not prepare a baseline');
  const t=state.transition,incoming=state.decks.find(d=>d.trackId===2);
  return {kind:t.kind,outgoing:t.outgoingPosition,incoming:incoming.transitionWindow.start,overlapSeconds:t.overlapSeconds,overlapBars:t.overlapBars,outgoingRate:1,incomingRate:incoming.rate,beatMatched:t.phraseAligned,curve:'smooth',reasons:t.reasons};
 }finally{await player.dispose()}
};

/** Common offline renderer for both planners. Processing is deliberately held fixed. */
exports.render=function(command,a,b,c,file,gains,trim,contextSeconds=4){
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 if(!Number.isFinite(contextSeconds)||contextSeconds<0||contextSeconds>30)throw Error('Invalid listening context duration');
 const sr=44100,lead=Math.min(contextSeconds,c.outgoing/c.outgoingRate),tail=Math.min(contextSeconds,(b.buffer.duration-c.incoming)/c.incomingRate-c.overlapSeconds);
 const duration=lead+c.overlapSeconds+Math.max(0,tail),length=Math.ceil(duration*sr);
 function pcm(track,start,seconds,rate){
  const filter=`atrim=start=${Math.max(0,start)}:duration=${Math.max(.001,seconds*rate)},asetpts=PTS-STARTPTS,atempo=${rate}`;
  const bytes=command('ffmpeg',['-v','error','-i',track.file,'-af',filter,'-f','f32le','-ac','2','-ar',String(sr),'pipe:1']);
  return new Float32Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/4);
 }
 const out=pcm(a,c.outgoing-lead*c.outgoingRate,lead+c.overlapSeconds,c.outgoingRate),inc=pcm(b,c.incoming,c.overlapSeconds+tail,c.incomingRate);
 const output=new Float32Array(length*2),aTrim=trim(a.cues),bTrim=trim(b.cues),states=Array.from({length:4},()=>[0,0,0,0]);
 function coefficients(db){const A=10**(db/40),w=2*Math.PI*180/sr,cos=Math.cos(w),alpha=Math.sin(w)/2*Math.sqrt(2),r=2*Math.sqrt(A)*alpha;
  const a0=(A+1)+(A-1)*cos+r;
  return [A*((A+1)-(A-1)*cos+r)/a0,2*A*((A-1)-(A+1)*cos)/a0,A*((A+1)-(A-1)*cos-r)/a0,-2*((A-1)+(A+1)*cos)/a0,((A+1)+(A-1)*cos-r)/a0];}
 function filter(x,k,s){const y=k[0]*x+k[1]*s[0]+k[2]*s[1]-k[3]*s[2]-k[4]*s[3];s[1]=s[0];s[0]=x;s[3]=s[2];s[2]=y;return y;}
 let peak=0,minOverlapRms=Infinity,blockEnergy=0,blockCount=0,ak=coefficients(0),bk=coefficients(-9);
 for(let i=0;i<length;i++){
  const t=i/sr,phase=c.overlapSeconds?(t-lead)/c.overlapSeconds:(t>=lead?1:0),p=Math.max(0,Math.min(1,phase));
  const [ag,bg]=gains(c.curve,p);const bi=i-Math.round(lead*sr);
  if(i%64===0){const bass=c.kind==='hard-cut'?0:Math.max(0,Math.min(1,(p-.35)/.3));ak=coefficients(c.kind==='hard-cut'?0:-9*bass);bk=coefficients(c.kind==='hard-cut'?0:-9*(1-bass));}
  for(let ch=0;ch<2;ch++){
   const av=i*2+ch<out.length?out[i*2+ch]*ag:0,bv=bi>=0&&bi*2+ch<inc.length?inc[bi*2+ch]*bg:0;
   const value=filter(av,ak,states[ch])*aTrim+filter(bv,bk,states[ch+2])*bTrim;
   if(!Number.isFinite(value))throw Error('Non-finite rendered audio');
   peak=Math.max(peak,Math.abs(value));output[i*2+ch]=Math.max(-1,Math.min(1,value));
   if(t>=lead&&t<lead+c.overlapSeconds){blockEnergy+=value*value;blockCount++;}
  }
  if(blockCount>=sr*.1*2){minOverlapRms=Math.min(minOverlapRms,Math.sqrt(blockEnergy/blockCount));blockEnergy=blockCount=0;}
 }
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'segue-listening-')),raw=path.join(dir,'audio.f32');
 try{fs.writeFileSync(raw,Buffer.from(output.buffer));command('ffmpeg',['-y','-v','error','-f','f32le','-ar',String(sr),'-ac','2','-i',raw,'-codec:a','libmp3lame','-b:a','192k',file]);}finally{fs.rmSync(dir,{recursive:true,force:true})}
 return {duration,peak,minOverlapRms:Number.isFinite(minOverlapRms)?minOverlapRms:null,clipped:peak>1};
};
