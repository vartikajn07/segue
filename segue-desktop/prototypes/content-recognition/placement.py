"""Placement-only proposals: keep the supplied plan's duration, rates and curves."""
import math
import numpy as np


def at(data, column, times):
    array=np.asarray(data['features'],dtype=float)[:,data['columns'].index(column)]
    return np.interp(times,data['times'],array,left=np.nan,right=np.nan)


def gains(curve,phase):
    phase=np.clip(phase,0,1)
    p=phase**2 if curve=='late-entry' else 1-(1-phase)**2 if curve=='early-entry' else phase
    return np.cos(p*np.pi/2),np.sin(p*np.pi/2)


def evaluate(a,b,plan,source_a,source_b):
    seconds=plan['overlapSeconds']; ar=plan['outgoingRate'];br=plan['incomingRate']
    start=plan['outgoing'];entry=plan['incoming'];end=start+seconds*ar
    if seconds<=0 or min(start,entry)<0 or end>source_a['cues']['exit']+1e-6 or entry+seconds*br>source_b['cues']['exit']+1e-6:
        return None
    phase=(np.arange(max(20,math.ceil(seconds/.1)))+.5)/max(20,math.ceil(seconds/.1))
    ta=start+phase*seconds*ar;tb=entry+phase*seconds*br
    ga,gb=gains(plan['curve'],phase)
    ea,eb=at(a,'energy',ta),at(b,'energy',tb)
    if not np.isfinite(ea).all() or not np.isfinite(eb).all():return None
    combined=np.hypot(ea*ga,eb*gb)
    # Missing learned evidence remains unknown, and is never called a vocal-free region.
    va,vb=at(a,'vocal',ta),at(b,'vocal',tb)
    known=np.isfinite(va)&np.isfinite(vb)
    competition=float(np.mean(np.minimum(va[known]*ga[known],vb[known]*gb[known]))) if known.any() else None
    rhythm=float(np.mean(np.minimum(at(a,'rhythm',ta)*ga,at(b,'rhythm',tb)*gb)))
    foreground=float(np.mean(np.minimum(at(a,'foreground',ta)*ga,at(b,'foreground',tb)*gb)))
    dip=float(np.mean(np.maximum(0,.35-combined)))
    if np.mean(combined<.08)>.1:return None
    # Continuing content around a proposed removal is evidence against truncation.
    tail_remaining=source_a['cues']['exit']-end
    cut_times=np.linspace(max(0,end-.4),min(a['duration']-.11,end+.4),9)
    sustaining=float(np.nanmean(at(a,'sustain',cut_times))) if tail_remaining>.3 else 0.
    voice_cut=at(a,'vocal',cut_times)
    vocal_cut=float(np.nanmean(voice_cut)) if tail_remaining>.3 and np.isfinite(voice_cut).any() else None
    # Cues inside an already-active voice receive a penalty; starts just before an entrance do not.
    before=at(b,'vocal',np.linspace(max(0,entry-.6),entry,7))
    after=at(b,'vocal',np.linspace(entry,min(b['duration']-.11,entry+.6),7))
    word_cut=min(float(np.nanmean(before)),float(np.nanmean(after))) if np.isfinite(before).any() and np.isfinite(after).any() and entry>source_b['cues']['entry']+.5 else None
    skipped=max(0,tail_remaining/ar)+max(0,(entry-source_b['cues']['entry'])/br)
    boundary=max([0]+[e['strength']*max(0,1-abs(e['time']-end)) for e in a['events'] if e['kind'] in ['pause-start','energy-release','sustained-release','vocal-activity-end']])
    # Component costs are diagnostic, uncalibrated and kept outside the live engine.
    costs={'combinedDip':dip,'competingVocalActivity':competition,'competingForeground':foreground,'competingRhythm':rhythm,
           'outgoingSustainCut':sustaining,'outgoingVocalCut':vocal_cut,'incomingActiveVoiceCut':word_cut,'skipSeconds':skipped,'releaseSupport':boundary}
    cost=4*dip+.8*(competition or 0)+.6*foreground+.3*rhythm+.6*sustaining+.8*(vocal_cut or 0)+.6*(word_cut or 0)+.018*skipped-.25*boundary
    return {'plan':plan,'cost':cost,'evidence':costs,'status':'unvalidated-placement-proposal',
            'vocalEvidenceCoverage':float(np.mean(known)),'structuralLabelsUsed':False}


def propose(a,b,plan,source_a,source_b):
    if plan.get('kind')=='hard-cut' or plan['overlapSeconds']<=0:
        return {'baseline':None,'proposals':[],'reason':'Existing engine requested a cut; retain it.'}
    duration=plan['overlapSeconds'];ar=plan['outgoingRate'];br=plan['incomingRate']
    phase=math.sqrt(.5) if plan['curve']=='late-entry' else 1-math.sqrt(.5) if plan['curve']=='early-entry' else .5
    minimum_end=max(duration*ar,source_a['cues']['exit']-12*ar)
    maximum_end=source_a['cues']['exit'];minimum_entry=source_b['cues']['entry']
    maximum_entry=min(minimum_entry+24*br,source_b['cues']['exit']-duration*br)
    if plan['beatMatched']:
        ends=[t+duration*ar for t in source_a['bars'] if minimum_end<=t+duration*ar<=maximum_end]
        entries=[t for t in source_b['bars'] if minimum_entry<=t<=maximum_entry]
    else:
        ends=[maximum_end,plan['outgoing']+duration*ar]
        ends += [e['time'] for e in a['events'] if minimum_end<=e['time']<=maximum_end]
        entries=[minimum_entry,plan['incoming']]
        for e in b['events']:
            for t in [e['time'],e['time']-phase*duration*br]:
                if minimum_entry<=t<=maximum_entry:entries.append(t)
    # Bounded time coverage, not hand-picked song names or lyric timestamps.
    def bounded_positions(values,minimum,maximum):
        values=sorted(set(round(v,5) for v in values if minimum-1e-6<=v<=maximum+1e-6))
        if len(values)<=24:return values
        indices=np.linspace(0,len(values)-1,24).round().astype(int)
        return [values[i] for i in indices]
    ends=bounded_positions(ends,minimum_end,maximum_end);entries=bounded_positions(entries,minimum_entry,maximum_entry)
    baseline=evaluate(a,b,dict(plan),source_a,source_b)
    choices=[]
    for end in ends:
        for entry in entries:
            candidate={**plan,'outgoing':end-duration*ar,'incoming':entry}
            result=evaluate(a,b,candidate,source_a,source_b)
            if result and result['vocalEvidenceCoverage']>=.95:choices.append(result)
    choices.sort(key=lambda x:(x['cost'],x['evidence']['skipSeconds']))
    chosen=[]
    for result in choices:
        p=result['plan']
        if all(abs(p['outgoing']-c['plan']['outgoing'])>=1 or abs(p['incoming']-c['plan']['incoming'])>=1 for c in chosen):chosen.append(result)
        if len(chosen)==3:break
    return {'baseline':baseline,'proposals':chosen,'evaluated':len(ends)*len(entries),
            'reason':'Only cue positions vary. Duration, rates, beat-matching decision and curve are unchanged. Chorus/drop hypotheses do not drive placement.'}
