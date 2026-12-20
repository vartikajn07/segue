import unittest
import numpy as np

from structure import chorus_sections, drop_events, extract, recognize


def features(seconds=120):
    times = np.arange(.125, seconds, .25)
    n = len(times)
    rng = np.random.default_rng(42)
    # Distinct sections with varying melodic sequences, independent of song names.
    patterns = rng.normal(size=(12, 8, 24))
    patterns /= np.linalg.norm(patterns, axis=-1, keepdims=True)
    descriptor = np.array([patterns[min(int(t//10),11), int(t//1.25)%8] for t in times])
    return {'duration': seconds, 'times': times, 'rms': np.full(n,.2),
            'bassFraction': np.full(n,.3), 'pulse': np.full(n,.3),
            'descriptor': descriptor, 'vocal': np.full(n,np.nan)}


def recurring(instrumental=False, salient=True):
    f = features()
    rng = np.random.default_rng(7)
    melody = rng.normal(size=(8,24)); melody /= np.linalg.norm(melody,axis=-1,keepdims=True)
    for start in [24,72]:
        ids = np.flatnonzero((f['times'] >= start) & (f['times'] < start+16))
        for i in ids:
            f['descriptor'][i] = melody[int((f['times'][i]-start)//2)]
        f['rms'][ids] = .5 if salient else .1
        f['vocal'][ids] = 0 if instrumental else .8
    return f


class StructureTests(unittest.TestCase):
    def test_repeated_salient_section_has_two_nonoverlapping_occurrences(self):
        candidates, _, _ = chorus_sections(recurring())
        self.assertTrue(candidates)
        hits = [c for c in candidates if any(20 <= o['start'] <= 28 for o in c['occurrences'])
                and any(68 <= o['start'] <= 76 for o in c['occurrences'])]
        self.assertTrue(hits)
        self.assertTrue(all(c['status']=='hypothesis' for c in candidates))

    def test_instrumental_refrain_does_not_require_vocals(self):
        self.assertTrue(chorus_sections(recurring(instrumental=True))[0])

    def test_low_salience_repetition_is_not_forced_to_be_a_chorus(self):
        self.assertFalse(chorus_sections(recurring(salient=False))[0])

    def test_uniform_loop_does_not_create_arbitrary_choruses(self):
        f = features(); f['descriptor'][:] = f['descriptor'][0]
        self.assertFalse(chorus_sections(f)[0])

    def test_short_recording_abstains(self):
        f = features(20)
        self.assertFalse(chorus_sections(f)[0])
        self.assertTrue(chorus_sections(f)[2])

    def test_silence_and_isolated_hit_are_not_drops(self):
        f = features(48);f['rms'][:]=0;f['bassFraction'][:]=0;f['pulse'][:]=0
        self.assertFalse(drop_events(f))
        i = np.argmin(abs(f['times']-24));f['rms'][i]=1;f['bassFraction'][i]=.9
        self.assertFalse(drop_events(f))

    def test_gain_jump_without_arrangement_change_is_not_a_drop(self):
        f = features(48);f['rms'][f['times']>=24]=.8
        self.assertFalse(drop_events(f))

    def test_sustained_arrival_after_breakdown_is_a_drop_candidate(self):
        f = features(48);quiet=(f['times']>=20)&(f['times']<24)
        f['rms'][quiet]=.06;f['bassFraction'][quiet]=.02;f['pulse'][quiet]=.05
        candidates = drop_events(f)
        self.assertTrue(any(abs(c['time']-24)<.75 for c in candidates))
        self.assertTrue(all(c['status']=='hypothesis' for c in candidates))

    def test_bass_return_can_be_detected_without_a_loudness_jump(self):
        f = features(48);quiet=(f['times']>=20)&(f['times']<24)
        f['bassFraction'][quiet]=.02;f['pulse'][quiet]=.05
        self.assertTrue(any(abs(c['time']-24)<.75 for c in drop_events(f)))

    def test_gradual_swell_is_not_a_sharp_drop(self):
        f = features(48);ramp=np.clip((f['times']-16)/16,0,1)
        f['rms']=.08+.2*ramp;f['bassFraction']=.03+.3*ramp;f['pulse']=.05+.4*ramp
        self.assertFalse(drop_events(f))

    def test_abrupt_ending_does_not_become_a_drop(self):
        f = features(48);f['rms'][f['times']>=24]=0;f['pulse'][f['times']>=24]=0
        self.assertFalse(drop_events(f))

    def test_ordinary_bass_modulation_over_a_steady_groove_is_not_a_drop(self):
        f=features(48)
        f['bassFraction']=.3+.12*np.sin(f['times']*2*np.pi)
        f['pulse']=.3+.1*np.sin(f['times']*2*np.pi)
        self.assertFalse(drop_events(f))

    def test_group_members_match_the_template_without_overlapping(self):
        f=recurring()
        _, groups, _=chorus_sections(f)
        self.assertTrue(groups)
        for group in groups:
            occurrences=group['occurrences']
            for a,b in zip(occurrences,occurrences[1:]):
                self.assertLessEqual(a['end'],b['start'])
            template=next(o for o in occurrences if o['start']==group['templateStart'])
            length=template['end']-template['start']
            mask=(f['times']>=template['start'])&(f['times']<template['end'])
            anchor=f['descriptor'][mask]
            for occurrence in occurrences:
                self.assertEqual(occurrence['end']-occurrence['start'],length)
                mask=(f['times']>=occurrence['start'])&(f['times']<occurrence['end'])
                self.assertGreaterEqual(np.mean(np.sum(anchor*f['descriptor'][mask],axis=1)),.82-1e-8)

    def test_stereo_phase_does_not_change_recurrence_descriptors(self):
        t=np.arange(16000*4)/16000
        wave=(.15*np.sin(2*np.pi*220*t)+.05*np.sin(2*np.pi*880*t)).astype(np.float32)
        a=extract(np.column_stack([wave,wave]),None)
        b=extract(np.column_stack([wave,-wave]),None)
        np.testing.assert_allclose(a['descriptor'],b['descriptor'],atol=1e-6)
        np.testing.assert_allclose(a['rms'],b['rms'],atol=1e-6)

    def test_invalid_audio_is_rejected_and_tiny_audio_does_not_crash(self):
        with self.assertRaises(ValueError):recognize(np.array([[float('nan')]]))
        result=recognize(np.zeros((100,1),dtype=np.float32))
        self.assertEqual(result['chorusCandidates'],[])
        self.assertEqual(result['dropCandidates'],[])
        self.assertFalse(result['usedByLiveEngine'])


if __name__ == '__main__':
    unittest.main()
