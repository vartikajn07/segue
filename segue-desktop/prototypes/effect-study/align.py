"""Exploratory spectral alignment; mixed audio is not an isolated effect measurement."""
import json
from pathlib import Path
import numpy as np
from scipy import signal, ndimage
from scipy.io import wavfile

ROOT = Path(__file__).resolve().parents[3] / 'test-results/effect-study'
HOP = 512

def features(file):
    sr, x = wavfile.read(file)
    x = x.astype(np.float32) / 32768
    if x.ndim == 1:
        x = x[:, None]
    powers = []
    for ch in x.T:
        f, t, z = signal.stft(ch, sr, nperseg=2048, noverlap=2048-HOP, boundary=None)
        powers.append(np.abs(z)**2)
    power = np.mean(powers, axis=0)
    edges = np.geomspace(100, 10000, 33)
    bands = np.array([power[(f >= lo) & (f < hi)].sum(axis=0) for lo, hi in zip(edges[:-1], edges[1:])])
    log = np.log(bands + 1e-10)
    # Temporal high-pass reduces the effect of slowly varying EQ and recording gain.
    detail = log - ndimage.uniform_filter1d(log, size=43, axis=1, mode='nearest')
    detail /= np.maximum(detail.std(axis=1, keepdims=True), .2)
    return t, detail, bands, f, power

def scan(rt, rf, qt, qf, start, end, rates):
    query = qf[:, (qt >= start) & (qt < end)]
    qstart = float(qt[qt >= start][0])
    results = []
    dt = float(rt[1] - rt[0])
    for rate in rates:
        times = np.arange(rt[0], rt[-1], dt*rate)
        ref = np.array([np.interp(times, rt, row) for row in rf])
        dots = sum(signal.correlate(row, q, mode='valid', method='fft') for row, q in zip(ref, query))
        energies = signal.convolve((ref*ref).sum(axis=0), np.ones(query.shape[1]), mode='valid', method='fft')
        corr = dots / np.sqrt(np.maximum(energies * np.sum(query*query), 1e-12))
        # Keep separated matches: repetitive music can have many plausible offsets.
        for index in np.argsort(corr)[::-1][:20]:
            offset = float(times[index] - qstart*rate)
            if all(abs(offset-v['offset']) > 2 for v in results if abs(v['rate']-rate)<1e-6):
                results.append({'score':float(corr[index]), 'rate':float(rate), 'offset':offset})
            if sum(abs(v['rate']-rate)<1e-6 for v in results)>=3:
                break
    return sorted(results, key=lambda x:-x['score'])[:15]

def main():
    rt, rf, rb, f, rp = features(ROOT/'reference.wav')
    qt, qf, qb, _, qp = features(ROOT/'recording.wav')
    result = {}
    for start,end in [(20,26),(27,32),(32,35.5)]:
        matches = scan(rt,rf,qt,qf,start,end,np.arange(.94,1.081,.002))
        result[f'{start}-{end}'] = matches
        print(start,end,json.dumps(matches[:4]),flush=True)
    np.savez_compressed(ROOT/'spectra.npz',rt=rt,rf=rf,rb=rb,f=f,rp=rp,qt=qt,qf=qf,qb=qb,qp=qp)
    (ROOT/'alignment-search.json').write_text(json.dumps(result,indent=2))

if __name__=='__main__':
    main()
