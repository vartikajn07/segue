#!/usr/bin/env python3
"""Produce an explicit, local listening worksheet with marked source excerpts."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess


def main():
    root = Path(__file__).resolve().parents[3]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--results', type=Path, default=root/'test-results/chorus-drop-final')
    parser.add_argument('--songs', type=Path, default=root/'songs')
    parser.add_argument('--out', type=Path, default=root/'test-results/chorus-drop-review')
    args = parser.parse_args()
    if args.out.exists() and any(args.out.iterdir()):
        raise ValueError('Choose a fresh review output directory')
    summary = json.loads((args.results/'summary.json').read_text())
    args.out.mkdir(parents=True, exist_ok=True)
    checks, provenance, skipped = [], [], []
    for number, track in enumerate(summary['tracks'], 1):
        result = json.loads((args.results/track['file']).read_text())
        audio = args.songs/track['track']
        if hashlib.sha256(audio.read_bytes()).hexdigest() != track['audioSha256']:
            raise ValueError('Review audio differs from analysed recording')

        def clip(name, start, end, target_start, target_end):
            start = max(0., start); end = min(result['duration'], end)
            filename = name+'.mp3'
            subprocess.run(['ffmpeg', '-v', 'error', '-ss', str(start), '-i', str(audio),
                            '-t', str(end-start), '-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame',
                            '-b:a', '192k', str(args.out/filename)], check=True)
            item = {'file': filename, 'sourceStart': start, 'sourceEnd': end,
                    'targetStart': target_start-start, 'targetEnd': target_end-start,
                    'sourceTargetStart': target_start, 'sourceTargetEnd': target_end}
            provenance.append({**item, 'audioSha256': track['audioSha256'], 'track': track['track']})
            return item

        choruses = result['chorusCandidates']
        if choruses:
            candidate = max(choruses, key=lambda c: c['evidenceScore'])
            clips = []
            for index, occurrence in enumerate(candidate['occurrences'][:2], 1):
                a,b = occurrence['start'], occurrence['end']
                clips.append(clip(f'T{number:02}-chorus-{index}', a-4, b+4, a,b))
            checks.append({'id': f'C{number:02}', 'kind': 'chorus', 'track': track['track'],
                           'question': 'Do the highlighted passages sound like the same main recurring section (chorus), rather than just the same backing beat or a repeated verse?',
                           'clips': clips})
        else:
            skipped.append(track['track']+': no chorus candidate met the rules. This does not mean the song has no chorus.')
        drops = result['dropCandidates']
        if drops:
            candidate = max(drops, key=lambda c: c['evidenceScore']); t=candidate['time']
            checks.append({'id': f'D{number:02}', 'kind': 'drop', 'track': track['track'],
                           'question': 'At the pink marker, does the main beat/bass kick in after a buildup or quieter passage, or is it an ordinary musical change?',
                           'clips': [clip(f'T{number:02}-drop', t-8, t+10, t,t)]})
        else:
            skipped.append(track['track']+': no drop candidate met the rules. This does not prove the absence of drops.')
    payload = {'version': summary['version'], 'analysisSha256': summary['analysisSha256'],
               'checks': checks, 'notProposed': skipped}
    raw = json.dumps(payload, ensure_ascii=True).replace('<', '\\u003c')
    template = (Path(__file__).parent/'structure-review.html').read_text()
    (args.out/'index.html').write_text(template.replace('/* REVIEW_DATA */', raw))
    (args.out/'review-manifest.json').write_text(json.dumps(payload, indent=2))
    (args.out/'clip-provenance.json').write_text(json.dumps(provenance, indent=2))
    (args.out/'READ-FIRST.txt').write_text('''Extract this whole folder, then double-click index.html. No server or internet is needed.

These are original song excerpts, not transition mixes. No fades, filters or markers have been added to the audio. Pink markers are only visual guides on this review page.

CHORUS: Listen to both excerpts. Is the highlighted section the same main recurring section, rather than merely the same beat/backing or a repeated verse? Choose Unsure if you cannot tell.
DROP: Listen before and after the marked instant (eight seconds into the clip). Is that where the main beat/bass arrives after a buildup/quieter passage, or an ordinary change? Also say if the marker is early or late.

Answer on each card, then select Download answers. Send that JSON file or give concise answers such as C01: same chorus; D01: ordinary change. Answers are kept on the open page only until downloaded.

Only the strongest chorus group (two occurrences) and strongest drop per track are shown. All predictions are in the engineering results. This targeted review cannot establish missed-event rates, general accuracy or better transitions. "No candidate" does not mean a song has no chorus/drop.
''')
    print(f'Created {len(checks)} explicit questions and {len(provenance)} excerpts in {args.out}')


if __name__ == '__main__':
    main()
