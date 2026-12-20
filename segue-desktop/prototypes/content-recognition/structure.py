"""Local whole-song chorus/drop evidence. Scores rank evidence, not accuracy.

No lyric templates, song identities, mandatory vocal presence or tempo limits.
No output from this module changes the live playback/transition engine.
"""
import numpy as np
from scipy import ndimage, signal

VERSION = 'structure-recognition-v1'
HOP = .25


def normalize(rows):
    return rows / np.maximum(np.linalg.norm(rows, axis=-1, keepdims=True), 1e-10)


def extract(pcm, content):
    """Stereo-power features: phase-opposed channels cannot erase the music."""
    if pcm.ndim != 2 or pcm.shape[1] not in (1, 2) or not len(pcm) or not np.isfinite(pcm).all():
        raise ValueError('Expected finite mono/stereo 16 kHz PCM')
    duration = len(pcm) / 16000
    if duration > 1200:
        raise ValueError('Structure prototype supports at most 20 minutes')
    times = np.arange(0, duration, HOP) + HOP / 2
    times = times[times < duration]
    if not len(times):
        times = np.array([duration / 2])
    padded = np.pad(pcm, ((0, max(0, 4096-len(pcm))), (0, 0)))
    power = None
    for channel in padded.T:
        freq, st, spectrum = signal.stft(channel, 16000, nperseg=4096,
                                         noverlap=2496, boundary='zeros')
        current = abs(spectrum) ** 2 / pcm.shape[1]
        power = current if power is None else power + current
    # Smooth before sampling; tonal patterns and timbre both contribute to recurrence.
    def sample(values):
        return np.interp(times, st, ndimage.uniform_filter1d(values, 3, mode='nearest'))

    edges = np.geomspace(35, 7800, 19)
    bands = np.array([sample(power[(freq >= lo) & (freq < hi)].sum(axis=0))
                      for lo, hi in zip(edges[:-1], edges[1:])]).T
    tonal = (freq >= 65) & (freq <= 4000)
    pitch = np.round(69 + 12*np.log2(freq[tonal]/440)).astype(int) % 12
    chroma = normalize(np.array([sample(power[tonal][pitch == p].sum(axis=0))
                                 for p in range(12)]).T)
    log_bands = np.log10(bands + 1e-10)
    # Removing frame level makes recurrence insensitive to a simple gain change.
    texture = log_bands - log_bands.mean(axis=1, keepdims=True)
    texture = normalize(texture - np.median(texture, axis=0))
    changing_chroma = normalize(chroma - np.median(chroma, axis=0))
    descriptor = np.column_stack([changing_chroma*np.sqrt(.6), texture*np.sqrt(.4)])
    rms = np.array([np.sqrt(np.mean(pcm[max(0, int((t-HOP/2)*16000)):
                                          min(len(pcm), int((t+HOP/2)*16000))]**2))
                    for t in times])
    bass_power = sample(power[(freq >= 35) & (freq < 180)].sum(axis=0))
    total_power = sample(power[(freq >= 35) & (freq < 7800)].sum(axis=0))
    bass_fraction = bass_power / np.maximum(total_power, 1e-10)
    # Bass onsets track rhythmic arrivals independently of overall loudness.
    low = power[(freq >= 35) & (freq < 250)]
    onset = np.r_[0., np.maximum(0, np.diff(np.sqrt(low+1e-12), axis=1)).sum(axis=0)]
    threshold = max(1e-6, float(np.quantile(onset, .7))*.65)
    peaks, _ = signal.find_peaks(onset, prominence=threshold, distance=2)
    pulses = np.zeros(len(st)); pulses[peaks] = 1
    pulse = np.interp(times, st, ndimage.uniform_filter1d(pulses, 20, mode='nearest')*5)
    vocal = np.full(len(times), np.nan)
    if content and 'vocal' in content.get('columns', []):
        values = np.asarray(content['features'], dtype=float)[:, content['columns'].index('vocal')]
        vocal = np.interp(times, content['times'], values, left=np.nan, right=np.nan)
    return {'duration': duration, 'times': times, 'rms': rms, 'bass': np.sqrt(bass_power),
            'bassFraction': bass_fraction, 'pulse': pulse, 'descriptor': descriptor,
            'chroma': chroma, 'vocal': vocal}


def chorus_sections(features):
    """Match sustained passages, then require contrast and section-level salience.

    Uniform loops are intentionally insufficient. A repeated verse can still be
    confused with a chorus; every proposed semantic label remains unvalidated.
    """
    duration = features['duration']; times = features['times']
    if duration < 40:
        return [], [], ['Too little whole-song context for repeated-section recognition.']
    seconds = np.arange(int(duration))
    descriptors = normalize(np.array([features['descriptor'][(times >= t) & (times < t+1)].mean(axis=0)
                                      for t in seconds]))
    rms = np.array([np.mean(features['rms'][(times >= t) & (times < t+1)]) for t in seconds])
    similarity = descriptors @ descriptors.T
    distant = np.abs(seconds[:, None] - seconds[None, :]) >= 16
    background = float(np.median(similarity[distant]))
    reference = max(.002, float(np.quantile(rms, .7)))
    # Highly stationary tracks should not acquire arbitrary chorus labels.
    threshold = max(.82, background + .08)
    if threshold >= .995 or np.quantile(rms, .9) < .002:
        return [], [], ['Stationary repetition or silence does not identify a distinct chorus.']

    interval_cache = {}
    def interval(start, length):
        key = (start, length)
        if key in interval_cache:
            return interval_cache[key]
        end = start+length
        center = normalize(descriptors[start:end].mean(axis=0))
        contrasts = []
        for a, b in [(max(0, start-4), start), (end, min(len(seconds), end+4))]:
            if b-a >= 2:
                contrasts.append(1-float(center @ normalize(descriptors[a:b].mean(axis=0))))
        context = max(contrasts, default=0.)
        loudness_rank = float(np.mean(rms <= np.median(rms[start:end])))
        mask = (times >= start) & (times < end)
        voice = features['vocal'][mask]
        voice = float(np.nanmean(voice)) if np.isfinite(voice).any() else None
        # Singing supports a hypothesis but instrumental choruses are allowed.
        salience = .85*loudness_rank + .15*(voice if voice is not None else .5)
        result = {'start': float(start), 'end': float(end), 'contextContrast': context,
                  'salience': salience, 'vocalActivity': voice}
        interval_cache[key] = result
        return result

    matches = []
    for length in [12, 16, 24, 32, 40]:
        for lag in range(length+8, len(seconds)-length+1):
            diagonal = np.diag(similarity, k=lag)
            cumulative = np.r_[0., np.cumsum(diagonal)]
            scores = (cumulative[length:] - cumulative[:-length]) / length
            # Keep local maxima, not thousands of overlapping near-duplicates.
            indices, _ = signal.find_peaks(np.r_[-1., scores, -1.], height=threshold,
                                           distance=max(4, length//2))
            for i in indices-1:
                a, b = interval(int(i), length), interval(int(i+lag), length)
                context = min(a['contextContrast'], b['contextContrast'])
                salience = (a['salience']+b['salience'])/2
                active = min(np.mean(rms[i:i+length]), np.mean(rms[i+lag:i+lag+length])) > reference*.2
                if active and context >= .025:
                    score = .6*float(scores[i]) + .2*min(1., context/.15) + .2*salience
                    matches.append({'occurrences': [a, b], 'repeatSimilarity': float(scores[i]),
                                    'evidenceScore': score, 'salience': salience,
                                    'contextContrast': context})

    def overlap(a, b):
        return max(0., min(a['end'], b['end'])-max(a['start'], b['start'])) / min(a['end']-a['start'], b['end']-b['start'])

    groups = []
    for match in sorted(matches, key=lambda x: (-x['evidenceScore'], -sum(o['end']-o['start'] for o in x['occurrences']))):
        related = next((g for g in groups if any(overlap(a,b) >= .65 for a in g['occurrences'] for b in match['occurrences'])), None)
        if related:
            # Do not merge transitively: A resembles B and B resembles C does
            # not establish that C is another occurrence of the original A.
            anchor = related['occurrences'][0]
            length = int(anchor['end']-anchor['start'])
            anchor_start = int(anchor['start'])
            for occurrence in match['occurrences']:
                start = int(occurrence['start'])
                if start+length > len(seconds):
                    continue
                proposed = interval(start, length)
                direct = float(np.mean(np.sum(descriptors[anchor_start:anchor_start+length]*descriptors[start:start+length], axis=1)))
                if direct >= threshold and proposed['contextContrast'] >= .025 and all(
                        overlap(proposed, old) == 0 and abs(start-old['start']) >= length+8
                        for old in related['occurrences']):
                    related['occurrences'].append(proposed)
            continue
        if len(groups) < 6:
            groups.append({**match, 'templateStart': match['occurrences'][0]['start'],
                           'status': 'hypothesis', 'label': 'repeated-section',
                           'scoreMeaning': 'uncalibrated evidence ranking, not probability',
                           'timeResolutionSeconds': 1.})
    choruses = []
    for group in groups:
        group['occurrences'].sort(key=lambda o: o['start'])
        coverage = sum(o['end']-o['start'] for o in group['occurrences'])/duration
        group['trackCoverage'] = coverage
        if group['salience'] >= .6 and coverage <= .5 and len(group['occurrences']) <= 6:
            choruses.append({**group, 'label': 'chorus-candidate',
                             'uncertainties': ['Repeated verses and instrumental hooks can resemble choruses.',
                                               'Intervals identify matching passages, not verified complete chorus boundaries.',
                                               'No lyric/phrase recognition.']})
    choruses = choruses[:3]
    reasons = [] if choruses else ['No distinct, recurring and salient section met all chorus evidence gates.']
    return choruses, groups, reasons


def drop_events(features):
    """Require setup, sharp arrival, bass/rhythm change and sustained follow-through."""
    times = features['times']; duration = features['duration']
    rms, bass, pulse = (features[k] for k in ['rms', 'bassFraction', 'pulse'])
    reference = max(.002, float(np.quantile(rms, .7)))
    candidates = []
    def mean(values, a, b):
        return float(np.mean(values[(times >= a) & (times < b)]))

    for t in times[(times >= 8) & (times <= duration-8)]:
        early = mean(rms,max(0,t-12),t-4); before = mean(rms,t-2,t)
        after = mean(rms,t+.25,t+4); late = mean(rms,t+4,t+8)
        if early < reference*.15 or after < reference*.35 or late < after*.65:
            continue
        pre_bass = mean(bass,t-2,t); post_bass = mean(bass,t+.25,t+4)
        late_bass = mean(bass,t+4,t+8)
        pre_pulse = mean(pulse,t-2,t); post_pulse = mean(pulse,t+.25,t+4)
        late_pulse = mean(pulse,t+4,t+8)
        bass_rise = post_bass-pre_bass
        pulse_rise = post_pulse-pre_pulse
        energy_db = 20*np.log10((after+1e-6)/(before+1e-6))
        # A volume step with unchanged spectral balance and rhythm is not a drop.
        bass_arrival = bass_rise >= .1 and late_bass >= pre_bass+.07
        rhythm_arrival = pulse_rise >= .25-1e-8 and late_pulse >= pre_pulse+.15
        if not (bass_arrival or rhythm_arrival):
            continue
        pre_mask = (times >= t-2) & (times < t)
        early_bass = mean(bass,max(0,t-12),t-4)
        early_pulse = mean(pulse,max(0,t-12),t-4)
        energy_break = before < early*.5 and np.mean(rms[pre_mask] < early*.65) >= .75
        bass_break = pre_bass < early_bass*.45 and np.mean(bass[pre_mask] < early_bass*.65) >= .75
        rhythm_break = pre_pulse < early_pulse*.4 and np.mean(pulse[pre_mask] < early_pulse*.6) >= .75
        buildup = (mean(pulse,t-3,t-1) > early_pulse+.3 and before > early*1.4)
        if not (energy_break or bass_break or rhythm_break or buildup):
            continue
        immediate_db = 20*np.log10((mean(rms,t,t+.5)+1e-6)/(mean(rms,t-.5,t)+1e-6))
        immediate_bass = mean(bass,t,t+.5)-mean(bass,t-.5,t)
        if immediate_db < 2 and immediate_bass < .06:
            continue
        # At roughly constant loudness, require both bass and rhythm returning;
        # small spectral movements over an unchanged groove are insufficient.
        if energy_db < 3 and not (bass_arrival and rhythm_arrival and bass_break and rhythm_break):
            continue
        evidence = {'energyRiseDb': energy_db, 'bassShareRise': bass_rise,
                    'rhythmArrival': pulse_rise, 'lateEnergyRatio': late/max(after,1e-6),
                    'setup': 'buildup' if buildup else 'breakdown',
                    'bassArrivalPersists': bool(bass_arrival), 'rhythmArrivalPersists': bool(rhythm_arrival)}
        score = .35*min(1., max(0., energy_db)/9) + .35*min(1., max(0., bass_rise)/.3) + .15*min(1., max(0., pulse_rise)/.3) + .15
        candidates.append({'time': float(t), 'label': 'drop-candidate', 'status': 'hypothesis',
                           'evidenceScore': score, 'scoreMeaning': 'uncalibrated evidence ranking, not probability',
                           'timeResolutionSeconds': HOP, 'evidence': evidence,
                           'uncertainties': ['A chorus entrance or ordinary beat return can share these acoustic cues.']})
    selected = []
    for candidate in sorted(candidates, key=lambda c: -c['evidenceScore']):
        if all(abs(candidate['time']-other['time']) >= 8 for other in selected):
            selected.append(candidate)
    return sorted(selected, key=lambda c: c['time'])


def recognize(pcm, content=None):
    features = extract(pcm, content)
    choruses, repetitions, reasons = chorus_sections(features)
    drops = drop_events(features)
    if not drops:
        reasons.append('No sustained bass/rhythm arrival with a preceding setup met the drop gates.')
    return {'version': VERSION, 'duration': features['duration'],
            'provider': 'local multi-signal structure analysis', 'status': 'unvalidated',
            'chorusCandidates': choruses, 'dropCandidates': drops, 'repeatedSections': repetitions,
            'abstentions': reasons, 'usedByLiveEngine': False,
            'reliability': 'Not measured against independently annotated music.'}
