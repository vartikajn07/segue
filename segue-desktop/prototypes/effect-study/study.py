"""Signal evidence and controlled filter probes. Does not identify a proprietary effect."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import random
import re
import subprocess

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import numpy as np
from scipy import signal
from scipy.io import wavfile

from align import features, scan

def command(args):
    return subprocess.run(args, check=True, capture_output=True)

def decode(source, dest, rate=22050):
    command(['ffmpeg','-y','-v','error','-i',str(source),'-vn','-ar',str(rate),'-ac','2','-c:a','pcm_s16le',str(dest)])

def measure(file):
    p=command(['ffmpeg','-hide_banner','-nostats','-i',str(file),'-af','loudnorm=I=-20:TP=-1:LRA=11:print_format=json','-f','null','-'])
    matches=re.findall(r'\{\s*"input_i".*?\}',p.stderr.decode(),re.S)
    if not matches:
        raise RuntimeError('No loudness measurement produced')
    return json.loads(matches[-1])

def coefficients(kind, phase, sr):
    if kind=='treble-opening':
        db=-9*(1-phase); A=10**(db/40); w=2*np.pi*2500/sr
        c=np.cos(w); alpha=np.sin(w)/2*np.sqrt(2); r=2*np.sqrt(A)*alpha
        b=[A*((A+1)+(A-1)*c+r),-2*A*((A-1)+(A+1)*c),A*((A+1)+(A-1)*c-r)]
        a=[(A+1)-(A-1)*c+r,2*((A-1)-(A+1)*c),(A+1)-(A-1)*c-r]
    elif kind=='lowpass-opening':
        cutoff=900*(18000/900)**phase; w=2*np.pi*cutoff/sr
        c=np.cos(w); alpha=np.sin(w)/(2*.9)
        b=[(1-c)/2,1-c,(1-c)/2]; a=[1+alpha,-2*c,1-alpha]
    else:
        raise ValueError(kind)
    return np.array(b)/a[0],np.array(a)/a[0]

def probe_audio(reference,out):
    folder=out/'filter-comparisons'; folder.mkdir(exist_ok=True)
    raw=command(['ffmpeg','-v','error','-ss','27','-i',str(reference),'-t','20','-ar','44100','-ac','2','-f','f32le','pipe:1']).stdout
    source=np.frombuffer(raw,dtype='<f4').reshape(-1,2).astype(float); sr=44100
    if len(source)<19.9*sr:
        raise ValueError('Reference is too short for this diagnostic passage')
    versions={ 'unchanged':source }
    for kind in ['treble-opening','lowpass-opening']:
        rendered=np.empty_like(source); state=np.zeros((2,2))
        for start in range(0,len(source),256):
            phase=min(1,(start+128)/sr/12)
            b,a=coefficients(kind,phase,sr)
            rendered[start:start+256],state=signal.lfilter(b,a,source[start:start+256],axis=0,zi=state)
        assert np.isfinite(rendered).all()
        versions[kind]=rendered
    meters={}; paths={}
    for name,x in versions.items():
        file=out/(name+'-measurement.wav'); wavfile.write(file,sr,x.astype(np.float32))
        paths[name]=file; meters[name]=measure(file)
    # Static gain only: no normalization compressor/limiter added to the samples.
    target=min(-20,min(float(m['input_i'])-float(m['input_tp'])-1.5 for m in meters.values()))
    names=list(versions); random.Random(25).shuffle(names); result=[]
    for i,name in enumerate(names):
        gain=target-float(meters[name]['input_i']); file=folder/(chr(65+i)+'.wav')
        command(['ffmpeg','-y','-v','error','-i',str(paths[name]),'-af',f'volume={gain:.6f}dB','-c:a','pcm_s24le',str(file)])
        final=measure(file)
        if abs(float(final['input_i'])-target)>.2 or float(final['input_tp'])>-1:
            raise RuntimeError('Probe loudness/headroom check failed')
        result.append({'clip':file.name,'processing':name,'gainDb':gain,'integratedLufs':float(final['input_i']),'truePeakDbtp':float(final['input_tp'])})
    for file in paths.values():
        file.unlink()
    return {'sourceStart':27,'duration':20,'targetLufs':target,'openingSeconds':12,
            'parameters':{'treble':'2500 Hz shelf, -9 to 0 dB','lowpass':'900 to 18000 Hz logarithmic cutoff, Q=0.9'},'clips':result}

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--recording',type=Path,required=True)
    parser.add_argument('--reference',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args(); out=args.out; out.mkdir(parents=True,exist_ok=True)
    if (out/'study.json').exists():
        raise RuntimeError('Choose a new output folder to preserve the previous study')
    decode(args.recording,out/'recording.wav'); decode(args.reference,out/'reference.wav')
    rt,rf,rb,f,rp=features(out/'reference.wav'); qt,qf,qb,_,qp=features(out/'recording.wav')
    coarse={}
    for lo,hi in [(20,26),(27,32),(32,35.5)]:
        coarse[f'{lo}-{hi}']=scan(rt,rf,qt,qf,lo,hi,np.arange(.94,1.081,.002))
    matches=scan(rt,rf,qt,qf,20,35.5,np.arange(1.032,1.0501,.0005)); best=matches[0]
    aligned=np.array([np.interp(qt*best['rate']+best['offset'],rt,row,left=np.nan,right=np.nan) for row in rp])
    bands=[(50,200),(200,500),(500,2000),(2000,5000),(5000,10000)]
    windows=[]
    for lo,hi in [(6,12),(14,18),(20,26),(28,32),(32,35.5)]:
        time=(qt>=lo)&(qt<hi); ratios=[]
        for low,high in bands:
            rows=(f>=low)&(f<high)
            ratios.append(float(10*np.log10(np.mean(qp[rows][:,time])/np.mean(aligned[rows][:,time]))))
        windows.append({'recordingSeconds':[lo,hi],'bandRatiosDb':ratios})
    sr,x=wavfile.read(out/'recording.wav'); x=x.astype(float)/32768
    metrics={'duration':len(x)/sr,'decodedSamplePeak':float(np.max(abs(x))),
             'fractionAbove0_99':float(np.mean(abs(x)>.99))}
    # The plotted ratios are mixture/reference comparisons, not a measured transfer function.
    fig,ax=plt.subplots(2,1,figsize=(10,7),constrained_layout=True)
    seconds=np.arange(0,len(x)/sr,1)
    rms=[np.sqrt(np.mean(x[int(t*sr):min(len(x),int((t+1)*sr))]**2)) for t in seconds]
    ax[0].plot(seconds,rms,color='#237b98'); ax[0].set(ylabel='Stereo RMS',title='Recorded mix: level and spectral comparison',xlabel='Seconds from decoded audio start')
    baseline=np.array(windows[-1]['bandRatiosDb'])
    for win in windows[:-1]:
        ax[1].plot(np.sqrt(np.prod(np.array(bands),axis=1)),np.array(win['bandRatiosDb'])-baseline,'o-',label=f"{win['recordingSeconds'][0]}–{win['recordingSeconds'][1]} s")
    ax[1].axhline(0,color='#666',linewidth=.8); ax[1].set_xscale('log')
    ax[1].set(xlabel='Frequency band centre (Hz)',ylabel='Relative band ratio (dB)',title='Mixture/reference ratio relative to late 32–35.5 s segment; NOT an isolated filter response')
    ax[1].legend(); fig.savefig(out/'spectral-comparison.png',dpi=160); plt.close(fig)
    probe=probe_audio(args.reference,out)
    report={'recording':args.recording.name,'reference':args.reference.name,
      'inputSha256':{'recording':hashlib.sha256(args.recording.read_bytes()).hexdigest(),'reference':hashlib.sha256(args.reference.read_bytes()).hexdigest()},
      'audioStartOffsetInVideoSeconds':.078708,'analysisSampleRate':22050,'bandsHz':bands,
      'alignment':{'formula':'reference_seconds = rate * decoded_recording_seconds + offset','best':best,'coarseWindows':coarse,'refinedCandidates':matches},
      'windows':windows,'recordingMetrics':metrics,'filterProbes':probe,
      'limitations':['Mixture contains two tracks; Animals original is unavailable.','File editions/mastering and AAC/MP3 differ.','Spectral alignment score is similarity, not confidence in effect identity.','No clean bypass recording: distortion, resonance and exact algorithm cannot be identified uniquely.','Direct listening was not performed by the assistant.']}
    (out/'study.json').write_text(json.dumps(report,indent=2))
    print(json.dumps({'alignment':best,'bands':bands,'windows':windows,'metrics':metrics,'probes':probe},indent=2),flush=True)

if __name__=='__main__':
    main()
