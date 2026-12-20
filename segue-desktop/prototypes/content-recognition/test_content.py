import copy
import unittest
import numpy as np

from content import analyze, runs
from models import validate_structure
from placement import evaluate, propose


def tone(seconds=12):
    t=np.arange(int(seconds*16000))/16000
    x=.2*np.sin(2*np.pi*440*t)
    return np.column_stack([x,x])


def known_map(seconds=40,voice=.1):
    times=np.arange(0,seconds,.1)
    columns=['energy','vocal','rhythm','sustain','foreground']
    values=np.tile([.6,voice,.2,.3,.4],(len(times),1))
    return {'duration':seconds,'times':times,'columns':columns,'features':values,'events':[]}


def source():
    return {'cues':{'entry':0.,'exit':40.,'duration':40},'bars':list(np.arange(0,40,2.))}


def plan():
    return {'kind':'crossfade','outgoing':36.,'incoming':0.,'overlapSeconds':4.,'overlapBars':2,
            'outgoingRate':1.,'incomingRate':1.,'beatMatched':False,'curve':'smooth'}


class ContentTests(unittest.TestCase):
    def test_missing_model_is_unknown_not_instrumental(self):
        r=analyze(tone())
        self.assertTrue(np.isnan(r['features'][:,r['columns'].index('vocal')]).all())
        self.assertEqual(r['semanticStatus']['vocal'],'unavailable')
        self.assertFalse(r['vocalIntervals'])

    def test_stereo_phase_does_not_erase_acoustic_evidence(self):
        x=tone();a=analyze(x);x[:,1]*=-1;b=analyze(x)
        np.testing.assert_allclose(a['features'][:,:7],b['features'][:,:7])

    def test_a_real_pause_is_not_a_sustained_tone_ending(self):
        x=tone();x[5*16000:7*16000]=0;r=analyze(x)
        events=[e for e in r['events'] if e['kind']=='pause-start']
        self.assertTrue(any(abs(e['time']-5)<.2 for e in events))
        self.assertTrue(any(e['kind']=='sustained-release' for e in r['events']))

    def test_single_spike_is_not_a_drop(self):
        x=np.zeros((16000*12,2));x[16000*6:16000*6+200]=.8
        self.assertEqual(analyze(x)['dropCandidates'],[])

    def test_repetition_is_not_automatically_a_chorus(self):
        r=analyze(tone(48))
        self.assertTrue(r['repetitions'])
        self.assertTrue(all(s['label']=='unlabelled-section' for s in r['sections']))

    def test_short_track_with_padded_model_output_stays_unknown(self):
        activity={'times':np.array([1.5]),'scores':np.array([[.9]]),'coverage':np.array([.1]),'names':['vocal'],'windowSeconds':3}
        r=analyze(tone(.3),activity=activity)
        self.assertTrue(np.isnan(r['features'][:,r['columns'].index('vocal')]).all())

    def test_model_context_and_output_are_not_called_verified_words(self):
        activity={'times':np.arange(1.5,11,.5),'scores':np.ones((19,1))*.8,'coverage':np.ones(19),'names':['vocal'],'windowSeconds':3}
        r=analyze(tone(),activity=activity)
        self.assertTrue(r['vocalIntervals'])
        self.assertTrue(all(e['status']=='model-unvalidated' for e in r['events'] if e['kind'].startswith('vocal-')))

    def test_structure_import_requires_identity_and_retains_uncertainty(self):
        data={'audioSha256':'a','provider':'example-model','segments':[{'start':0,'end':5,'label':'chorus','score':.9}]}
        self.assertEqual(validate_structure(data,'a',10)[0]['status'],'model-unvalidated')
        with self.assertRaises(ValueError):validate_structure(data,'different',10)
        data['segments'][0]['score']=float('nan')
        with self.assertRaises(ValueError):validate_structure(data,'a',10)

    def test_structure_import_rejects_overlaps_and_bad_time_ranges(self):
        data={'audioSha256':'a','provider':'model','segments':[{'start':0,'end':5,'label':'verse'},{'start':4,'end':9,'label':'chorus'}]}
        with self.assertRaises(ValueError):validate_structure(data,'a',10)
        data['segments']=[{'start':0,'end':11,'label':'chorus'}]
        with self.assertRaises(ValueError):validate_structure(data,'a',10)

    def test_placement_keeps_duration_rates_curve_and_mode(self):
        a,b=known_map(),known_map();a['events']=[{'time':38.,'kind':'sustained-release','strength':.8}]
        b['events']=[{'time':17.,'kind':'vocal-activity-start','strength':.5}]
        p=plan();p['outgoingRate']=1.1;p['outgoing']=35.6;p['incomingRate']=.97
        result=propose(a,b,p,source(),source());self.assertTrue(result['proposals'])
        for c in result['proposals']:
            for key in ['kind','overlapSeconds','overlapBars','outgoingRate','incomingRate','beatMatched','curve']:self.assertEqual(c['plan'][key],p[key])
            self.assertLessEqual(c['plan']['outgoing']+4*1.1,40.00001)
            self.assertLessEqual(c['plan']['incoming'],24*.97+.00001)

    def test_matched_cues_keep_existing_bar_grid(self):
        p=plan();p['beatMatched']=True
        for c in propose(known_map(),known_map(),p,source(),source())['proposals']:
            self.assertIn(c['plan']['outgoing'],source()['bars']);self.assertIn(c['plan']['incoming'],source()['bars'])

    def test_unknown_voice_causes_placement_abstention(self):
        a=known_map();a['features'][:,1]=np.nan
        self.assertEqual(propose(a,known_map(),plan(),source(),source())['proposals'],[])

    def test_cut_and_semantic_hypotheses_cannot_change_engine_mode(self):
        p=plan();p['kind']='hard-cut';p['overlapSeconds']=0
        self.assertEqual(propose(known_map(),known_map(),p,source(),source())['proposals'],[])
        a=known_map();b=known_map();first=propose(a,b,plan(),source(),source())
        a['sections']=[{'label':'chorus-candidate','start':0,'end':40}];b['dropCandidates']=[{'time':17}]
        self.assertEqual(first,propose(a,b,plan(),source(),source()))

    def test_continuing_voice_and_sustain_raise_cut_cost(self):
        a=known_map(voice=.1);b=known_map();p=plan();p['outgoing']=32
        first=evaluate(a,b,p,source(),source())
        a['features'][:,1]=.9;a['features'][:,3]=.9
        second=evaluate(a,b,p,source(),source())
        self.assertGreater(second['cost'],first['cost'])


if __name__=='__main__':unittest.main()
