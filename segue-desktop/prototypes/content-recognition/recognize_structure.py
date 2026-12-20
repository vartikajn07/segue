#!/usr/bin/env python3
"""Run the final structure experiment independently of playback and ML runtimes."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import subprocess
import time

from run import clean, decode
from structure import recognize, VERSION


def sha(data):
    return hashlib.sha256(data).hexdigest()


def check_engine(root, snapshot):
    for name, expected in snapshot.items():
        if sha((root/name).read_bytes()) != expected:
            raise ValueError('Engine differs from reference snapshot: '+name)


def main():
    root = Path(__file__).resolve().parents[3]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, default=root/'test-results/chorus-drop-final')
    parser.add_argument('--songs', type=Path, default=root/'songs')
    parser.add_argument('--content', type=Path, default=root/'test-results/content-recognition')
    parser.add_argument('--cache', type=Path, default=root/'.content-cache')
    parser.add_argument('--audio', type=Path, nargs='+', help='Optional fresh recordings; vocals remain unknown without a matching content map')
    args = parser.parse_args()
    if args.out.exists() and any(args.out.iterdir()):
        raise ValueError('Choose a fresh --out directory to preserve earlier reviews')
    reference = json.loads((Path(__file__).parent/'inputs-reference.json').read_text())
    check_engine(root, reference['engineSnapshot'])
    content = {}
    if args.content.exists():
        for path in args.content.glob('track-*.json'):
            data = path.read_bytes()
            item = json.loads(data)
            content[item['audioSha256']] = (item, sha(data))
    files = args.audio or [args.songs/t['name'] for t in reference['tracks']]
    decoder = subprocess.check_output(['ffmpeg', '-version'], text=True).splitlines()[0]
    implementation = sha((Path(__file__).parent/'structure.py').read_bytes())
    args.out.mkdir(parents=True, exist_ok=True); args.cache.mkdir(parents=True, exist_ok=True)
    stats = []
    for number, path in enumerate(files, 1):
        start = time.perf_counter()
        identity = sha(path.read_bytes())
        previous, content_hash = content.get(identity, (None, 'no-vocal-evidence'))
        key = sha((identity+implementation+content_hash+decoder+'16k-stereo-f32').encode())
        cached = args.cache/('structure-'+key+'.json.gz')
        hit = cached.exists()
        if hit:
            result = json.loads(gzip.decompress(cached.read_bytes()))
        else:
            result = clean(recognize(decode(path), previous))
            result.update({'audioSha256': identity, 'analysisSha256': implementation,
                           'contentMapSha256': content_hash, 'decoder': decoder})
            temporary = cached.with_suffix('.tmp')
            temporary.write_bytes(gzip.compress(json.dumps(result, allow_nan=False).encode()))
            temporary.replace(cached)
        result['track'] = path.name
        output = f'track-{number:02}.json'
        (args.out/output).write_text(json.dumps(result, indent=2, allow_nan=False))
        stat = {'track': path.name, 'audioSha256': identity, 'file': output, 'cacheHit': hit,
                'seconds': round(time.perf_counter()-start,3),
                'chorusGroups': len(result['chorusCandidates']), 'drops': len(result['dropCandidates']),
                'cacheBytes': cached.stat().st_size}
        stats.append(stat); print(json.dumps(stat), flush=True)
    check_engine(root, reference['engineSnapshot'])
    summary = {'version': VERSION, 'tracks': stats, 'engineSnapshot': reference['engineSnapshot'],
               'analysisSha256': implementation, 'liveIntegration': False,
               'reliability': 'Candidate recognition only; no measured musical accuracy.',
               'modelLimitation': 'The All-In-One checkpoint host is outside the allowed network. No learned chorus model was run.'}
    (args.out/'summary.json').write_text(json.dumps(summary, indent=2))
    print('Saved chorus/drop evidence:', args.out)


if __name__ == '__main__':
    main()
