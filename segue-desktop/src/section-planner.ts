import { decideTransition } from '../../decision-engine/src/decision-engine';
import { harmonicCompatibility } from '../../decision-engine/src/camelot';
import type { TrackMetadata, TransitionBars } from '../../decision-engine/src/types';
import { barBeats, reliableGrid, levelTrim } from './mix-planner';
import type { AudioCues } from './audio-cues';
import { sectionAt, type SectionAnalysis, type SectionEvent } from './section-analysis';

export type SectionCurve = 'smooth' | 'late-entry' | 'early-entry';
/** Experimental search range, not permission to always discard the introduction. */
export const DEFAULT_INTRO_SEARCH_SECONDS = 24;
export interface SectionTrack {
  cues: AudioCues; sections: SectionAnalysis; beats: readonly number[]; metadata: TrackMetadata | null;
}
export interface SectionPlannerInput {
  outgoing: SectionTrack; incoming: SectionTrack;
  /** All positions are source seconds; overlaps and skip limits are playback seconds. */
  outgoingRate?: number; minimumOutgoing?: number; tempoMatching?: boolean;
  overlapSeconds?: number; overlapBars?: TransitionBars;
  maxOutroSkip?: number; maxIntroSkip?: number;
  gains?: (phase: number) => [number, number];
}
export interface SectionMetrics {
  gapFraction: number; longestGap: number; levelDip: number; levelJump: number;
  rhythmConflict: number; bassConflict: number; tonalConflict: number;
  textureChange: number; foregroundConflict: number; sustainCutoff: number; endpointRisk: number; boundarySupport: number; skipped: number;
}
export interface SectionCandidate {
  outgoing: number; incoming: number; overlapSeconds: number; overlapBars: TransitionBars | null;
  outgoingRate: number; incomingRate: number; beatMatched: boolean; curve: SectionCurve;
  /** Heuristic ranking only, not a probability or a listening-quality guarantee. */
  score: number; caution: boolean; metrics: SectionMetrics; reasons: string[];
}
export interface SectionRanking {
  candidates: SectionCandidate[]; evaluated: number; rejected: number; reasons: string[];
  /** Best supported choice in later 8-second entry regions, for listening exploration.
   * These do not displace the score-ranked candidates or imply better quality. */
  entryAlternatives: SectionCandidate[];
}
const clamp = (v: number) => Math.max(0, Math.min(1, v));
export function sectionGains(curve: SectionCurve, phase: number): [number, number] {
  const t = clamp(phase);
  const progress = curve === 'late-entry' ? t * t : curve === 'early-entry' ? 1 - (1 - t) ** 2 : t;
  return [Math.cos(progress * Math.PI / 2), Math.sin(progress * Math.PI / 2)];
}
function eventSupport(events: SectionEvent[], time: number, ending: boolean) {
  let score = 0;
  for (const e of events) {
    const distance = Math.abs(e.time - time);
    if (distance > 1) continue;
    const appropriate = ending ? ['pause-start','energy-release','sustained-release','texture-change'].includes(e.kind) : ['pause-end','energy-rise','texture-change'].includes(e.kind);
    score = Math.max(score, e.strength * (1 - distance) * (appropriate ? 1 : .25));
  }
  return score;
}
function nearestBeat(beats: readonly number[], time: number) {
  // Grids have already passed reliableGrid at the caller.
  let lo=0,hi=beats.length;
  while(lo<hi){const m=(lo+hi)>>>1;if(beats[m]<time)lo=m+1;else hi=m;}
  return Math.min(Math.abs((beats[lo] ?? Infinity)-time),Math.abs((beats[lo-1] ?? -Infinity)-time));
}

/** Evaluate time-varying evidence across the COMBINED overlap, not individual average loudness. */
export function scoreSectionCandidate(input: SectionPlannerInput, candidate: Omit<SectionCandidate,'score'|'caution'|'metrics'|'reasons'>): SectionCandidate | null {
  const a=input.outgoing,b=input.incoming,c=candidate;
  const ar=c.outgoingRate,br=c.incomingRate,end=c.outgoing+c.overlapSeconds*ar;
  if (![c.outgoing,c.incoming,c.overlapSeconds,ar,br].every(Number.isFinite) || ar<=0 || br<=0 || c.overlapSeconds<=0 || c.overlapSeconds>64 ||
      c.outgoing < Math.max(0,input.minimumOutgoing??0) || c.incoming<Math.max(0,b.cues.entry)-1e-6 || end>a.cues.exit+1e-6 ||
      c.incoming+c.overlapSeconds*br>b.cues.exit+1e-6 || (a.cues.exit-end)/ar>(input.maxOutroSkip??12)+1e-6 ||
      (c.incoming-b.cues.entry)/br>(input.maxIntroSkip??DEFAULT_INTRO_SEARCH_SECONDS)+1e-6 || a.cues.silent || b.cues.silent) return null;
  const trimA=levelTrim(a.cues),trimB=levelTrim(b.cues);
  const reference=Math.max(.002,Math.min(a.cues.reference*trimA,b.cues.reference*trimB));
  const harmonic=a.metadata&&b.metadata?harmonicCompatibility(a.metadata.key,b.metadata.key):.5;
  const bpmA=(a.metadata?.bpm??0)*ar,bpmB=(b.metadata?.bpm??0)*br;
  const tempoDistance=bpmA&&bpmB?clamp(Math.abs(bpmA-bpmB)/Math.min(bpmA,bpmB)/.2):.75;
  const count=Math.max(24,Math.ceil(c.overlapSeconds/.1)), dt=c.overlapSeconds/count;
  let gap=0,run=0,longestGap=0,dip=0,jump=0,rhythm=0,bass=0,tonal=0,texture=0,foreground=0,previousLevel=0;
  for(let i=0;i<count;i++){
    const phase=(i+.5)/count,at=c.outgoing+phase*c.overlapSeconds*ar,bt=c.incoming+phase*c.overlapSeconds*br;
    const af=sectionAt(a.sections,at),bf=sectionAt(b.sections,bt);
    if(!af||!bf)return null;
    const [ag,bg]=(input.gains ?? ((t: number) => sectionGains(c.curve,t)))(phase),al=af.rms*trimA,bl=bf.rms*trimB;
    const level=Math.hypot(al*ag,bl*bg);
    if(level<reference*.15){gap++;run+=dt;longestGap=Math.max(longestGap,run);}else run=0;
    dip+=clamp((reference*.65-level)/reference);
    if(i)jump+=Math.min(2,Math.abs(level-previousLevel)/reference);previousLevel=level;
    const competition=2*ag*bg*Math.min(1,al/reference)*Math.min(1,bl/reference);
    let timing=tempoDistance;
    if(c.beatMatched){
      const aBeat=nearestBeat(a.beats,at)/ar,bBeat=nearestBeat(b.beats,bt)/br;
      timing=clamp(Math.abs(aBeat-bBeat)*4);
    }
    rhythm+=competition*Math.sqrt(af.density*bf.density)*timing;
    bass+=competition*Math.sqrt((af.bands[0]+af.bands[1])*(bf.bands[0]+bf.bands[1]));
    // Sustained tonal conflict is only a proxy; no claim of vocals or instrument identity.
    tonal+=competition*af.tone*bf.tone*(1-af.density*.5)*(1-bf.density*.5)*(1-harmonic);
    foreground+=competition*(af.foreground ?? 0)*(bf.foreground ?? 0);
    texture+=competition*af.bands.reduce((s,v,j)=>s+Math.abs(v-bf.bands[j]),0)/2;
  }
  const before=sectionAt(a.sections,Math.max(0,end-.2)),after=sectionAt(a.sections,Math.min(a.cues.duration-.001,end+.2));
  const support=eventSupport(a.sections.events,end,true), entrySupport=eventSupport(b.sections.events,c.incoming,false);
  // Penalize deleting active remaining music. Do not treat a sustained tail's abrupt removal as a phrase ending.
  const remaining=Math.max(0,(a.cues.exit-end)/ar);
  const endpointRisk=remaining>.3&&before&&after?clamp(Math.min(before.rms,after.rms)/Math.max(.002,a.cues.reference))*(1-support):0;
  const sustainCutoff=remaining>.3&&before&&after?Math.min(before.sustain ?? 0,after.sustain ?? 0)*(1-support):0;
  const skipped=remaining+Math.max(0,(c.incoming-b.cues.entry)/br);
  const metrics:SectionMetrics={gapFraction:gap/count,longestGap,levelDip:dip/count,levelJump:jump/count,rhythmConflict:rhythm/count,
    bassConflict:bass/count,tonalConflict:tonal/count,textureChange:texture/count,foregroundConflict:foreground/count,sustainCutoff,endpointRisk,boundarySupport:(support+entrySupport)/2,skipped};
  if(metrics.gapFraction>.1||longestGap>.35)return null;
  const risk=metrics.levelDip*.24+metrics.levelJump*.12+metrics.rhythmConflict*.22+metrics.bassConflict*.10+metrics.tonalConflict*.13+
    metrics.textureChange*.05+endpointRisk*.12+metrics.foregroundConflict*.16+sustainCutoff*.12;
  const score=100*(1-risk)+metrics.boundarySupport*6-skipped*.9-c.overlapSeconds*.06;
  const reasons=[`${c.beatMatched?'Tempo-matched':'Original-tempo'} ${c.overlapSeconds.toFixed(2)}s overlap; ${c.curve} gain curve.`];
  if(support>.3)reasons.push('Outgoing end is close to an acoustic release, pause or texture boundary.');
  if(entrySupport>.3)reasons.push('Incoming cue is close to an acoustic entrance or texture boundary.');
  if(metrics.rhythmConflict>.2)reasons.push('Competing rhythmic activity remains in the overlap.');
  if(endpointRisk>.5)reasons.push('The outgoing track still has active material at the proposed ending.');
  if(metrics.tonalConflict>.2)reasons.push('Sustained tonal content may compete.');
  if(skipped>.5)reasons.push(`Skips ${skipped.toFixed(1)}s beyond detected edge silence; listen for missing musical context.`);
  if(sustainCutoff>.3)reasons.push('Sustained foreground continues beyond the proposed ending.');
  reasons.push('Acoustic foreground and sustain evidence used; no vocal, chorus, drop or instrument recognition was used.');
  return {...c,score:Number(score.toFixed(4)),caution:score<75||endpointRisk>.5||metrics.rhythmConflict>.35,metrics,reasons};
}

export function sectionCuePositions(track: SectionTrack, minimum:number,maximum:number,matched:boolean,ending:boolean,duration:number,rate:number):number[]{
  if(maximum<minimum)return [];
  const positions=new Set<number>();
  if(matched){
    for(const beat of barBeats(track.cues,track.beats)){
      const time=ending?beat+duration*rate:beat;
      if(time>=minimum&&time<=maximum+1e-6)positions.add(time);
    }
  }else{
    positions.add(maximum);positions.add(minimum);
    for(const e of track.sections.events)if(e.time>=minimum&&e.time<=maximum)positions.add(e.time);
    for(let time=Math.ceil(minimum);time<=maximum;time++)positions.add(time);
  }
  // Preserve temporal coverage before filling by score. Dense early events must
  // not consume the entire budget and hide a later entrance or energy change.
  const sorted=[...positions].sort((x,y)=>{
    const score=(t:number)=>eventSupport(track.sections.events,t,ending)-(ending?maximum-t:t-minimum)*.025;
    return score(y)-score(x)|| (ending?y-x:x-y);
  });
  const chosen=new Set<number>();
  const chronological=[...positions].sort((a,b)=>a-b);
  if(chronological.length){chosen.add(chronological[0]);chosen.add(chronological[chronological.length-1]);}
  const width=(maximum-minimum)/4;
  for(let region=0;region<4&&width>0;region++){
    const start=minimum+region*width,end=start+width;
    const best=sorted.find(t=>t>=start&&(region===3?t<=maximum+1e-6:t<end));
    if(best!==undefined)chosen.add(best);
  }
  for(const time of sorted){if(chosen.size>=12)break;chosen.add(time);}
  return [...chosen].sort((a,b)=>a-b);
}
export function rankSectionTransitions(input: SectionPlannerInput, limit=3): SectionRanking {
  const a=input.outgoing,b=input.incoming,ar=input.outgoingRate??1;
  if(!Number.isFinite(ar)||ar<=0||!Number.isFinite(limit)||limit<1||limit>20||
    (input.overlapSeconds!==undefined&&input.overlapBars!==undefined)||
    (input.overlapSeconds!==undefined&&(!Number.isFinite(input.overlapSeconds)||input.overlapSeconds<.25||input.overlapSeconds>64))||
    (input.overlapBars!==undefined&&![2,4,8,16].includes(input.overlapBars))||
    [input.minimumOutgoing,input.maxIntroSkip,input.maxOutroSkip].some(v=>v!==undefined&&(!Number.isFinite(v)||v<0)))throw new Error('Invalid section planner options');
  const from=a.metadata?{...a.metadata,bpm:a.metadata.bpm*ar}:null,to=b.metadata;
  const plan=from&&to?decideTransition(from,to):null;
  const outgoingTiming=!!from&&(from.analysisConfidence??0)>=.35&&reliableGrid(a.beats);
  const canMatch=input.tempoMatching!==false&&!!plan?.phraseAlignment.enabled&&reliableGrid(a.beats)&&reliableGrid(b.beats);
  const modes=[{matched:false,rate:1},...(canMatch?[{matched:true,rate:plan!.incomingPlaybackRate}]:[])];
  const candidates:SectionCandidate[]=[];let evaluated=0,rejected=0;
  for(const mode of modes){
    let durations:{seconds:number;bars:TransitionBars|null}[];
    if(input.overlapSeconds!==undefined)durations=[{seconds:input.overlapSeconds,bars:null}];
    else if(input.overlapBars!==undefined)durations=[{seconds:outgoingTiming?input.overlapBars*240/from!.bpm:4,bars:outgoingTiming?input.overlapBars:null}];
    else durations=mode.matched?([2,4,8,16] as const).map(bars=>({seconds:bars*240/from!.bpm,bars})):[2,4,6,8].map(seconds=>({seconds,bars:null}));
    for(const d of durations){
      if(d.seconds>64)continue;
      const maxEnd=a.cues.exit, minEnd=Math.max((input.minimumOutgoing??0)+d.seconds*ar,maxEnd-(input.maxOutroSkip??12)*ar);
      const entries=sectionCuePositions(b,b.cues.entry,Math.min(b.cues.entry+(input.maxIntroSkip??DEFAULT_INTRO_SEARCH_SECONDS)*mode.rate,b.cues.exit-d.seconds*mode.rate),mode.matched,false,d.seconds,mode.rate);
      const ends=sectionCuePositions(a,minEnd,maxEnd,mode.matched,true,d.seconds,ar);
      for(const end of ends)for(const entry of entries)for(const curve of ['smooth','late-entry','early-entry'] as const){
        evaluated++;
        const c=scoreSectionCandidate(input,{outgoing:end-d.seconds*ar,incoming:entry,overlapSeconds:d.seconds,overlapBars:d.bars,
          outgoingRate:ar,incomingRate:mode.rate,beatMatched:mode.matched,curve});
        if(c)candidates.push(c);else rejected++;
      }
    }
  }
  candidates.sort((x,y)=>y.score-x.score||x.metrics.skipped-y.metrics.skipped||x.overlapSeconds-y.overlapSeconds||x.outgoing-y.outgoing||x.incoming-y.incoming||x.curve.localeCompare(y.curve));
  // Top alternatives must change an audible decision, not merely move a cue by one frame.
  const chosen:SectionCandidate[]=[];
  for(const c of candidates){
    if(chosen.every(s=>Math.abs(c.outgoing-s.outgoing)>=1||Math.abs(c.incoming-s.incoming)>=1||Math.abs(c.overlapSeconds-s.overlapSeconds)>=1||c.beatMatched!==s.beatMatched||c.curve!==s.curve))chosen.push(c);
    if(chosen.length>=limit)break;
  }
  const entryAlternatives:SectionCandidate[]=[];
  const regions=new Set<number>();
  for(const c of candidates){
    const region=Math.floor(((c.incoming-b.cues.entry)/c.incomingRate+1e-6)/8);
    if(region<1||regions.has(region)||chosen.includes(c))continue;
    regions.add(region);entryAlternatives.push(c);
    if(entryAlternatives.length===3)break;
  }
  return {candidates:chosen,entryAlternatives,evaluated,rejected,reasons:chosen.length?['Experimental acoustic ranking; listening validation required.',...(input.overlapBars&&!outgoingTiming?['Unreliable outgoing timing: requested bars evaluated as a 4s native overlap.']:[])]:['No supported overlap within the current position, analyzed regions and retention limits. Use the existing playback fallback.']};
}
