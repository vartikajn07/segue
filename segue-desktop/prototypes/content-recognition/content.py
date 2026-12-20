"""Whole-track acoustic/learned content map, separate from the transition engine."""
import numpy as np
from scipy import ndimage, signal

VERSION = 'content-map-v1'
HOP = .1


def bounded(value):
    return np.clip(value, 0, 1)


def runs(mask, times, duration, minimum=.3):
    changes = np.diff(np.r_[False, mask, False].astype(int))
    result = []
    for start, end in zip(np.flatnonzero(changes == 1), np.flatnonzero(changes == -1)):
        a, b = float(times[start]), min(duration, float(times[end-1]+HOP))
        if b-a >= minimum-1e-6:
            result.append((a, b))
    return result


def analyze(pcm, sample_rate=16000, activity=None):
    if sample_rate != 16000 or pcm.ndim != 2 or not 1 <= pcm.shape[1] <= 2 or not len(pcm) or not np.isfinite(pcm).all():
        raise ValueError('Expected finite stereo/mono 16 kHz PCM')
    duration = len(pcm)/sample_rate
    times = np.arange(0, duration, HOP)
    length = len(times)
    energies = np.array([np.mean(pcm[int(t*sample_rate):min(len(pcm), int((t+HOP)*sample_rate))]**2) for t in times])
    rms = np.sqrt(energies)
    # Padding is used only to make the FFT shape well-defined on short inputs.
    padded = np.pad(pcm, ((0, max(0, 2048-len(pcm))), (0, 0)))
    power = []
    for channel in padded.T:
        frequencies, fft_times, spectrum = signal.stft(channel, sample_rate, nperseg=2048, noverlap=448, boundary='zeros', padded=True)
        power.append(abs(spectrum)**2)
    power = np.mean(power, axis=0)
    power = np.array([np.interp(times, fft_times, row) for row in power])
    band_edges = [30, 80, 200, 500, 1200, 3000, 8001]
    bands = np.array([power[(frequencies >= lo) & (frequencies < hi)].sum(axis=0) for lo, hi in zip(band_edges[:-1], band_edges[1:])]).T
    bands /= np.maximum(bands.sum(axis=1, keepdims=True), 1e-12)
    selected = power[(frequencies >= 60) & (frequencies <= 6000)]
    tone = bounded(1-np.exp(np.mean(np.log(selected+1e-12), axis=0))/np.maximum(np.mean(selected, axis=0), 1e-12))
    reference = max(.002, float(np.quantile(rms, .7)))
    quiet = rms < max(.002, reference*.08)
    energy = bounded(rms/reference)
    tone[quiet] = 0
    flux = np.r_[0, np.maximum(0, np.diff(bands, axis=0)).sum(axis=1)]
    attack = bounded(np.r_[0, np.maximum(0, np.diff(rms))/np.maximum(rms[1:], .01)]+flux*.5)
    rhythm = bounded(ndimage.uniform_filter1d((attack > .18).astype(float), 20, mode='nearest')*2)
    sustain = tone*(1-rhythm)*energy
    # Pitch-class summaries describe repetition, not key or chorus identity.
    chroma = np.zeros((length, 12))
    valid = (frequencies >= 65) & (frequencies <= 4000)
    pitches = np.round(69+12*np.log2(frequencies[valid]/440)).astype(int) % 12
    for pitch in range(12):
        chroma[:, pitch] = power[valid][pitches == pitch].sum(axis=0)
    chroma /= np.maximum(np.linalg.norm(chroma, axis=1, keepdims=True), 1e-12)
    learned = {name: np.full(length, np.nan) for name in ['vocal', 'speech', 'percussion', 'melodic', 'music']}
    if activity is not None:
        supported = activity['coverage'] >= .8
        for column, name in enumerate(activity['names']):
            if np.any(supported):
                learned[name] = np.interp(times, activity['times'][supported], activity['scores'][supported, column])
                # Do not let a partially padded final patch masquerade as an observed ending.
                last_support = min(duration, activity['times'][supported][-1]+activity.get('windowSeconds',.975)/2)
                learned[name][times >= last_support] = np.nan
    vocal = learned['vocal']
    foreground = np.maximum(np.nan_to_num(vocal), np.nan_to_num(learned['melodic']))
    foreground = np.maximum(foreground, sustain*.5)
    features = np.column_stack([rms, energy, tone, flux, rhythm, sustain, foreground, *learned.values()])
    columns = ['rms', 'energy', 'tone', 'flux', 'rhythm', 'sustain', 'foreground', *learned.keys()]
    events = []
    for start, end in runs(quiet, times, duration):
        events.extend([{'time': start, 'kind': 'pause-start', 'strength': 1., 'status': 'acoustic'},
                       {'time': end, 'kind': 'pause-end', 'strength': 1., 'status': 'acoustic'}])
    # A model presence interval is not a word, lyric line or grammatical phrase.
    voice_mask = ndimage.median_filter(np.nan_to_num(vocal), size=5) >= (activity.get('vocalThreshold',.35) if activity is not None else .35)
    voice_mask &= ~quiet
    vocal_intervals = runs(voice_mask, times, duration, minimum=.5)
    for start, end in vocal_intervals:
        events.extend([{'time': start, 'kind': 'vocal-activity-start', 'strength': .5, 'status': 'model-unvalidated'},
                       {'time': end, 'kind': 'vocal-activity-end', 'strength': .5, 'status': 'model-unvalidated'}])
    for i in range(10, length-10):
        before = slice(i-10, i)
        after = slice(i, i+10)
        delta = float(np.mean(rms[after])-np.mean(rms[before]))/reference
        rhythm_delta = float(np.mean(rhythm[after])-np.mean(rhythm[before]))
        texture = float(np.abs(np.mean(bands[after], axis=0)-np.mean(bands[before], axis=0)).sum()/2)
        sustain_delta = float(np.mean(sustain[before])-np.mean(sustain[after]))
        kinds = []
        if abs(delta) > .25:
            kinds.append(('energy-rise' if delta > 0 else 'energy-release', abs(delta)))
        if abs(rhythm_delta) > .2:
            kinds.append(('rhythm-change', abs(rhythm_delta)))
        if texture > .3:
            kinds.append(('texture-change', texture))
        if sustain_delta > .3:
            kinds.append(('sustained-release', sustain_delta))
        for kind, strength in kinds:
            events.append({'time': float(times[i]), 'kind': kind, 'strength': float(min(1, strength)), 'status': 'acoustic'})
    # Keep separate signal types; do not erase vocal/release evidence with a louder event.
    kept = []
    for e in sorted(events, key=lambda x: (-x['strength'], x['time'], x['kind'])):
        if all(e['kind'] != k['kind'] or abs(e['time']-k['time']) >= 1 for k in kept):
            kept.append(e)
    kept.sort(key=lambda e: (e['time'], e['kind']))
    structure, repetitions = structures(times, chroma, bands, energy, rhythm, vocal, duration)
    drops = []
    for event in kept:
        t = event['time']
        if event['kind'] != 'energy-rise' or t < 3 or t > duration-4:
            continue
        before = (times >= t-3) & (times < t)
        after = (times >= t) & (times < t+4)
        change = float(np.mean(energy[after])-np.mean(energy[before]))
        rhythmic_arrival = float(np.mean(rhythm[after])-np.mean(rhythm[before]))
        bass_arrival = float(np.mean(bands[after, :2].sum(axis=1))-np.mean(bands[before, :2].sum(axis=1)))
        if change > .15 and (rhythmic_arrival > .12 or bass_arrival > .12):
            if all(abs(t-d['time']) >= 4 for d in drops):
                drops.append({'time': t, 'kind': 'drop-candidate', 'status': 'hypothesis',
                              'evidence': {'sustainedEnergyRise': change, 'rhythmArrival': rhythmic_arrival, 'bassArrival': bass_arrival}})
    return {'version': VERSION, 'duration': duration, 'hop': HOP, 'times': times,
            'columns': columns, 'features': features, 'bands': bands, 'events': kept,
            'vocalIntervals': vocal_intervals, 'sections': structure, 'repetitions': repetitions,
            'dropCandidates': drops, 'semanticStatus': {'vocal': 'model-unvalidated' if activity is not None else 'unavailable',
                                                       'chorus': 'hypothesis-only', 'drop': 'hypothesis-only'}}


def structures(times, chroma, bands, energy, rhythm, vocal, duration):
    # Whole-track one-second summaries keep the similarity matrix bounded for this prototype.
    groups = [np.flatnonzero((times >= t) & (times < t+1)) for t in range(int(np.ceil(duration)))]
    summary = np.array([np.r_[np.mean(chroma[g], axis=0), np.mean(bands[g], axis=0)] for g in groups])
    summary /= np.maximum(np.linalg.norm(summary, axis=1, keepdims=True), 1e-12)
    novelty = np.zeros(len(summary))
    for i in range(4, len(summary)-4):
        a, b = summary[i-4:i].mean(axis=0), summary[i:i+4].mean(axis=0)
        novelty[i] = 1-float(a@b)/(np.linalg.norm(a)*np.linalg.norm(b)+1e-12)
    peaks, _ = signal.find_peaks(novelty, prominence=.035, distance=8)
    boundaries = [0, *[int(p) for p in peaks if 8 <= p <= duration-8], duration]
    similarity = summary@summary.T
    repetitions = []
    # Match eight-second passages separated by at least sixteen seconds. This is
    # recurrence evidence only: repeated verses, loops and choruses can all match.
    for i in range(0, max(0, len(summary)-8), 4):
        matches = [(float(np.mean(np.diag(similarity[i:i+8, j:j+8]))), j)
                   for j in range(i+16, len(summary)-8, 4)]
        if matches:
            score, j = max(matches)
            if score >= .94 and np.mean(energy[(times >= i) & (times < i+8)]) > .25:
                repetitions.append({'start': i, 'end': i+8, 'similarStart': j, 'similarity': score, 'status': 'acoustic-recurrence'})
    sections = []
    for start, end in zip(boundaries, boundaries[1:]):
        frames = (times >= start) & (times < end)
        voice_values = vocal[frames]
        voice = float(np.nanmean(voice_values)) if np.isfinite(voice_values).any() else None
        repeated = sum(start <= r['start'] < end or start <= r['similarStart'] < end for r in repetitions)
        strong = float(np.mean(energy[frames]))
        chorus = repeated >= 2 and voice is not None and voice >= .35 and strong >= .65 and end-start >= 8
        sections.append({'start': start, 'end': end, 'label': 'chorus-candidate' if chorus else 'unlabelled-section',
                         'status': 'hypothesis', 'evidence': {'recurringPassages': repeated, 'vocalScore': voice, 'energy': strong}})
    return sections, repetitions
