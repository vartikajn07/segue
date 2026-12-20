"""Small source-only review pack. These are recognition checks, not transition mixes."""
import argparse
import csv
import json
from pathlib import Path
import subprocess

parser=argparse.ArgumentParser()
root=Path(__file__).resolve().parents[3]
parser.add_argument('--results',type=Path,default=root/'test-results/content-recognition')
parser.add_argument('--songs',type=Path,default=root/'songs')
parser.add_argument('--out',type=Path,default=root/'test-results/content-recognition-audit')
args=parser.parse_args();args.out.mkdir(parents=True,exist_ok=True)
if (args.out/'review.csv').exists():raise RuntimeError('Use a fresh audit output directory')
summary=json.loads((args.results/'recognition-summary.json').read_text());notes=[];key=[]
for number,track in enumerate(summary['tracks'],1):
    data=json.loads((args.results/f'track-{number:02}.json').read_text())
    checks=[]
    vocal=[e for e in data['events'] if e['kind']=='vocal-activity-start' and 2<=e['time']<=60]
    if vocal:checks.append(('vocal entrance',vocal[0]['time'],'Does singing actually begin here? If not, give the true time or mark unsure.'))
    endings=[e for e in data['events'] if e['kind'] in ['vocal-activity-end','sustained-release','energy-release'] and e['time']>=data['duration']-45]
    if endings:checks.append(('ending',max(endings,key=lambda e:(e['time'],e['strength']))['time'],'Has the foreground phrase/sustained sound finished, or is it still continuing?'))
    candidates=data['dropCandidates']
    if candidates:checks.append(('possible drop',candidates[0]['time'],'Is this a musical drop, an ordinary entrance, or neither?'))
    else:
        changes=[e for e in data['events'] if e['kind']=='rhythm-change']
        if changes:checks.append(('rhythm change',max(changes,key=lambda e:e['strength'])['time'],'Is there a meaningful rhythmic change here?'))
    for kind,t,question in checks:
        id=f'R{len(key)+1:02}';start=max(0,t-5);end=min(data['duration'],t+10)
        file=args.out/(id+'.mp3')
        subprocess.run(['ffmpeg','-y','-v','error','-ss',str(start),'-i',str(args.songs/track['track']),'-t',str(end-start),'-ar','44100','-ac','2','-c:a','libmp3lame','-b:a','192k',str(file)],check=True)
        notes.append([id,track['track'],kind,round(t,2),round(t-start,2),question,'','',''])
        key.append({'id':id,'track':track['track'],'audioSha256':track['audioSha256'],'kind':kind,'sourceStart':start,'sourceEnd':end,'candidateTime':t,'status':'unvalidated'})
with (args.out/'review.csv').open('w',newline='') as f:
    w=csv.writer(f);w.writerow(['clip','track','candidate','source_time_seconds','candidate_seconds_into_clip','question','correct_yes_no_unsure','corrected_source_time','notes']);w.writerows(notes)
(args.out/'clip-provenance.json').write_text(json.dumps(key,indent=2))
(args.out/'READ-FIRST.md').write_text('''# Recognition checks — original song excerpts

These clips test whether the content analysis recognizes the right musical moments. They are not new transition mixes and contain no added filters or fades.

Use review.csv to find the proposed point within each clip. Mark yes/no/unsure, and a corrected source time where possible. We are checking singing entrances, completed endings and possible drops across all five tracks, not tuning a particular pair.

A predicted singing entrance is not an exact lyric/word boundary. A possible drop is only a multi-signal hypothesis; an ordinary increase in loudness is not necessarily a drop. Chorus candidates need whole-song context, so these short clips do not validate chorus identity.

This is a targeted precision/boundary review. It cannot measure missed events or recall; that requires complete annotations over independently selected sections and fresh tracks. No recognition accuracy percentage has been established.
''')
print('Created',len(key),'recognition clips in',args.out)
