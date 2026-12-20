#!/usr/bin/env python3
"""Cached whole-track recognition and placement evidence; no player/UI mutations."""
import argparse
import csv
import gzip
import hashlib
import json
from pathlib import Path
import subprocess
import time

import numpy as np

from content import analyze, VERSION
from models import ActivityModel, ACTIVITY_MODEL_ID, validate_structure
from placement import propose


def clean(value):
    if isinstance(value,np.ndarray):return clean(value.tolist())
    if isinstance(value,(float,np.floating)):return round(float(value),6) if np.isfinite(value) else None
    if isinstance(value,dict):return {k:clean(v) for k,v in value.items()}
    if isinstance(value,(list,tuple)):return [clean(v) for v in value]
    if isinstance(value,np.integer):return int(value)
    return value


def decode(file):
    p=subprocess.run(['ffmpeg','-v','error','-i',str(file),'-f','f32le','-ar','16000','-ac','2','pipe:1'],check=True,capture_output=True)
    pcm=np.frombuffer(p.stdout,dtype='<f4').reshape(-1,2)
    if not 0<len(pcm)<=16000*1200:raise ValueError('Prototype supports tracks up to 20 minutes')
    return pcm


def main():
    parser=argparse.ArgumentParser()
    root=Path(__file__).resolve().parents[3]
    parser.add_argument('--inputs',type=Path,default=root/'test-results/content-recognition/inputs.json')
    parser.add_argument('--out',type=Path,default=root/'test-results/content-recognition')
    parser.add_argument('--models',type=Path,default=root/'.recognition-models')
    parser.add_argument('--cache',type=Path,default=root/'.content-cache')
    parser.add_argument('--songs',type=Path,default=root/'songs')
    parser.add_argument('--structures',type=Path,help='Optional directory of file-hash-named structure JSON exports')
    args=parser.parse_args();args.out.mkdir(parents=True,exist_ok=True);args.cache.mkdir(parents=True,exist_ok=True)
    if (args.out/'recognition-summary.json').exists():raise RuntimeError('Use a fresh --out folder to preserve prior results and annotations')
    inputs=args.inputs if args.inputs.exists() else Path(__file__).parent/'inputs-reference.json'
    manifest=json.loads(inputs.read_text()); maps={};stats=[]
    snapshot=manifest['engineSnapshot']
    def check_engine():
        for file,expected in snapshot.items():
            if hashlib.sha256((root/file).read_bytes()).hexdigest()!=expected:raise ValueError('Existing engine changed: '+file)
    check_engine()
    model=None  # Cache-only runs do not load the research ML runtime.
    algorithm=hashlib.sha256(b''.join((Path(__file__).parent/f).read_bytes() for f in ['models.py','svad.py','content.py'])+ACTIVITY_MODEL_ID.encode()+b'decode-16k-stereo-f32-mono-safe-v1').hexdigest()
    for index,track in enumerate(manifest['tracks']):
        start=time.perf_counter(); file=args.songs/track['name']
        audio_hash=hashlib.sha256(file.read_bytes()).hexdigest()
        if audio_hash!=track['audioSha256']:raise ValueError('Track changed: '+str(file))
        key=hashlib.sha256((audio_hash+algorithm).encode()).hexdigest();cached=args.cache/(key+'.json.gz')
        hit=cached.exists(); inference_seconds=0
        if hit:
            data=json.loads(gzip.decompress(cached.read_bytes()))
        else:
            if model is None:model=ActivityModel(args.models)
            pcm=decode(file); mono=pcm.mean(axis=1)
            # Avoid opposite-phase cancellation in the model's mono input.
            if np.mean(mono**2)<.25*np.max(np.mean(pcm**2,axis=0)):mono=pcm[:,np.argmax(np.mean(pcm**2,axis=0))]
            t=time.perf_counter();activity=model.infer(mono);inference_seconds=time.perf_counter()-t
            data=clean(analyze(pcm,activity=activity));data['audioSha256']=audio_hash
            data['model']={'name':'SVAD_CNN_ML + MTT_musicnn tags','sha256':ACTIVITY_MODEL_ID,'status':'uncalibrated-model-output',
                           'windowSeconds':activity['windowSeconds'],'hopSeconds':activity['hopSeconds'],'tagWindowSeconds':activity['tagWindowSeconds']}
            temporary=cached.with_suffix('.tmp');temporary.write_bytes(gzip.compress(json.dumps(data,allow_nan=False).encode()));temporary.replace(cached)
        # Semantic imports are separately validated and do not silently become trusted labels.
        data['importedStructure']=[]
        if args.structures:
            external=args.structures/(audio_hash+'.json')
            if external.exists():data['importedStructure']=validate_structure(json.loads(external.read_text()),audio_hash,data['duration'])
        maps[track['name']]=data
        (args.out/f'track-{index+1:02}.json').write_text(json.dumps(data,allow_nan=False))
        stat={'track':track['name'],'audioSha256':audio_hash,'cacheHit':hit,'seconds':time.perf_counter()-start,'inferenceSeconds':inference_seconds,'cacheBytes':cached.stat().st_size,
              'vocalIntervals':len(data['vocalIntervals']),'sections':len(data['sections']),'chorusCandidates':sum(s['label']=='chorus-candidate' for s in data['sections']),'dropCandidates':len(data['dropCandidates'])}
        stats.append(stat);print(json.dumps(clean(stat)),flush=True)
    tracks={t['name']:t for t in manifest['tracks']};placements=[]
    for pair in manifest['pairs']:
        a,b=pair['outgoing'],pair['incoming']
        result=propose(maps[a],maps[b],pair['plan'],tracks[a],tracks[b])
        placements.append({**pair,**result})
    check_engine()
    (args.out/'placements.json').write_text(json.dumps(placements,indent=2,allow_nan=False))
    (args.out/'recognition-summary.json').write_text(json.dumps(clean({'version':VERSION,'engineSnapshot':snapshot,'tracks':stats,'reliability':'Not measured against human ground truth. Semantic candidates remain unverified.'}),indent=2))
    with (args.out/'annotation-template.csv').open('w',newline='') as f:
        w=csv.writer(f);w.writerow(['audio_sha256','track','event_or_interval','start_seconds','end_seconds','correct_yes_no_unsure','corrected_start','corrected_end','notes'])
        for name,data in maps.items():
            for event in data['events']:
                if event['kind'] in ['vocal-activity-start','vocal-activity-end','sustained-release','rhythm-change']:
                    w.writerow([data['audioSha256'],name,event['kind'],event['time'],'','','','',''])
            for section in data['sections']:
                if section['label']=='chorus-candidate':w.writerow([data['audioSha256'],name,section['label'],section['start'],section['end'],'','','',''])
            for drop in data['dropCandidates']:w.writerow([data['audioSha256'],name,drop['kind'],drop['time'],'','','','',''])
    print('Recognition maps and placement evidence: '+str(args.out))


if __name__=='__main__':main()
