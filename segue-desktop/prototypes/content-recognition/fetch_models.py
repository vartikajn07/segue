"""Explicit, pinned public model download. Does not run during analysis or playback."""
import argparse
import hashlib
from pathlib import Path
import urllib.request

from models import MUSICNN_HASHES
from svad import SVAD_HASHES

parser=argparse.ArgumentParser()
parser.add_argument('--out',type=Path,default=Path(__file__).resolve().parents[3]/'.recognition-models')
args=parser.parse_args()
destination=args.out/'musicnn';destination.mkdir(parents=True,exist_ok=True)
commit='516acb2a0ff5ef73f64547898e018e793152c506'
base=f'https://raw.githubusercontent.com/jordipons/musicnn/{commit}/'
for name,expected in MUSICNN_HASHES.items():
    path=destination/name
    if path.exists() and hashlib.sha256(path.read_bytes()).hexdigest()==expected:
        print('Verified cached',name);continue
    remote='LICENSE.md' if name=='LICENSE.md' else 'musicnn/configuration.py' if name=='configuration.py' else 'musicnn/MTT_musicnn/'+name
    with urllib.request.urlopen(base+remote,timeout=60) as response:
        data=response.read(20_000_001)
    if len(data)>20_000_000 or hashlib.sha256(data).hexdigest()!=expected:raise RuntimeError('Model checksum mismatch: '+name)
    temporary=path.with_name(path.name+'.tmp');temporary.write_bytes(data);temporary.replace(path)
    print('Downloaded and verified',name,len(data))

destination=args.out/'svad';destination.mkdir(parents=True,exist_ok=True)
base='https://raw.githubusercontent.com/keums/SingingVoiceDetection/abcd8062d24e97ebac81d6efc1653b9dd55b9409/'
for name,expected in SVAD_HASHES.items():
    path=destination/name
    if path.exists() and hashlib.sha256(path.read_bytes()).hexdigest()==expected:
        print('Verified cached',name);continue
    remote='weights/'+name if name.endswith('.hdf5') else name
    with urllib.request.urlopen(base+remote,timeout=60) as response:data=response.read(20_000_001)
    if len(data)>20_000_000 or hashlib.sha256(data).hexdigest()!=expected:raise RuntimeError('Model checksum mismatch: '+name)
    temporary=path.with_name(path.name+'.tmp');temporary.write_bytes(data);temporary.replace(path)
    print('Downloaded and verified',name,len(data))
