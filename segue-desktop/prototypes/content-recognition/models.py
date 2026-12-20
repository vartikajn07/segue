"""Optional learned evidence. Scores are uncalibrated presence tags, not phrase labels."""
import csv
import hashlib
from pathlib import Path

import numpy as np

MODEL_SHA256 = '04e27fca08e7a3aea2630d1a63a51e6b437c803e0ff6e26399f80870ac251dda'
LABEL_SHA256 = 'b03d48f9ebe23f69ea825193de7e736934086a12410f0af47babe897b78bc0d3'
MODEL_SOURCE = 'https://github.com/stasberkov/YamnetRealtime/tree/3d4189e409d6736b511693459ad88877727d516c'


class YamnetActivityModel:
    def __init__(self, directory):
        import onnxruntime as ort
        directory = Path(directory)
        for name, expected in [('yamnet.onnx', MODEL_SHA256), ('yamnet_class_map.csv', LABEL_SHA256)]:
            if hashlib.sha256((directory/name).read_bytes()).hexdigest() != expected:
                raise ValueError(f'Unexpected model asset: {name}')
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        options.inter_op_num_threads = 1
        self.session = ort.InferenceSession(str(directory/'yamnet.onnx'), sess_options=options, providers=['CPUExecutionProvider'])
        with (directory/'yamnet_class_map.csv').open() as f:
            self.labels = [r['display_name'] for r in csv.DictReader(f)]
        self.groups = {
            'vocal': ['Singing', 'Choir', 'Rapping', 'Humming', 'Vocal music'],
            'speech': ['Speech'],
            'percussion': ['Drum kit', 'Drum machine', 'Drum', 'Percussion', 'Cymbal', 'Hi-hat', 'Snare drum'],
            'melodic': ['Guitar', 'Piano', 'Keyboard (musical)', 'Synthesizer', 'String section', 'Violin, fiddle', 'Wind instrument, woodwind instrument', 'Brass instrument'],
            'music': ['Music'],
        }
        self.indices = {key: [self.labels.index(label) for label in labels if label in self.labels] for key, labels in self.groups.items()}
        if any(not indices for indices in self.indices.values()):
            raise ValueError('Required model classes missing')

    def infer(self, mono):
        """16 kHz PCM. Keep the model's 0.975 s support and 0.48 s hop explicit."""
        mono = np.asarray(mono, dtype=np.float32)
        if mono.ndim != 1 or not len(mono) or not np.isfinite(mono).all():
            raise ValueError('Invalid model waveform')
        times, scores, coverage = [], [], []
        step = 7680
        stride = 64*step
        support = 15600
        for start in range(0, len(mono), stride):
            chunk = mono[start:start+63*step+support]
            output = self.session.run(['output_0'], {'waveform': chunk})[0]
            if output.ndim != 2 or output.shape[1] != len(self.labels) or not np.isfinite(output).all():
                raise ValueError('Invalid activity model output')
            for index, row in enumerate(output[:64]):
                offset = start+index*step
                if offset >= len(mono):
                    break
                times.append((offset+support/2)/16000)
                coverage.append(min(1, (len(mono)-offset)/support))
                scores.append([float(np.max(row[indices])) for indices in self.indices.values()])
        return {'times': np.asarray(times), 'scores': np.asarray(scores), 'coverage': np.asarray(coverage), 'names': list(self.indices),'windowSeconds':.975,'hopSeconds':.48}


MUSICNN_HASHES = {
    '.data-00000-of-00001': '041f3935e981a65cea739842d30c188d3a7d2adf4410955c8668eb3de4a5acab',
    '.index': 'da2d7bb670b2b31e9bc441bb1bd75eca31b5b061f963cc1f9630c1aff3238f57',
    '.meta': '48f2b91a234a1feaaae6b084bd49668428cdfc54912805617582aa585daabb25',
    'configuration.py': '00fd595eb16bad3a605e10bb6eaf0152cb8125bed6e2c884a636f679ae100419',
    'LICENSE.md': '60c4194f702ddd969f969577743546327b4e9db560c07ec286be5cec27f55fcd',
}
from svad import SingingDetector, SVAD_HASHES
ACTIVITY_MODEL_ID = hashlib.sha256((''.join(MUSICNN_HASHES.values())+''.join(SVAD_HASHES.values())).encode()).hexdigest()


class MusicTagModel:
    """Music-trained tagger. Its three-second context cannot locate exact phonemes."""
    def __init__(self, directory):
        import ast
        import tensorflow as tf
        directory = Path(directory)/'musicnn'
        for name, expected in MUSICNN_HASHES.items():
            if hashlib.sha256((directory/name).read_bytes()).hexdigest() != expected:
                raise ValueError('Unexpected musicnn asset: '+name)
        definitions = ast.parse((directory/'configuration.py').read_text())
        self.labels = next(ast.literal_eval(n.value) for n in definitions.body if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='MTT_LABELS' for t in n.targets))
        meta = tf.compat.v1.MetaGraphDef()
        meta.ParseFromString((directory/'.meta').read_bytes())
        # Remove stale TF1 shape annotations, not operations/weights. Modern TF
        # otherwise rejects unused training BatchNorm-gradient annotations.
        for node in meta.graph_def.node:
            if '_output_shapes' in node.attr:del node.attr['_output_shapes']
        graph = tf.Graph()
        with graph.as_default():
            saver = tf.compat.v1.train.import_meta_graph(meta,clear_devices=True)
        config=tf.compat.v1.ConfigProto(intra_op_parallelism_threads=2,inter_op_parallelism_threads=1)
        self.session=tf.compat.v1.Session(graph=graph,config=config)
        with graph.as_default():
            saver.restore(self.session,str(directory)+'/')
        self.input=graph.get_tensor_by_name('model/Placeholder:0')
        self.training=graph.get_tensor_by_name('model/Placeholder_2:0')
        self.output=graph.get_tensor_by_name('model/Sigmoid:0')
        groups={'vocal':['vocal','vocals','singing','voice','male vocal','female vocal','choir','choral'],
                'percussion':['drums','beat','beats'],
                'melodic':['guitar','strings','piano','violin','synth','flute','harpsichord','cello']}
        self.indices={k:[self.labels.index(v) for v in values] for k,values in groups.items()}

    def infer(self, mono):
        import librosa
        mono=np.asarray(mono,dtype=np.float32)
        if mono.ndim!=1 or not len(mono) or not np.isfinite(mono).all():raise ValueError('Invalid model waveform')
        mel=librosa.feature.melspectrogram(y=mono,sr=16000,n_fft=512,hop_length=256,n_mels=96,pad_mode='reflect').T
        # Reproduce the published float16 feature quantization, then explicitly
        # promote before log scaling (NumPy 2 weak scalar promotion can overflow).
        mel=np.log10(10000*mel.astype(np.float16).astype(np.float32)+1)
        starts=list(range(0,len(mel),31)); rows=[];times=[];coverage=[]
        for k in range(0,len(starts),16):
            batch_starts=starts[k:k+16]
            batch=np.array([np.pad(mel[s:s+187],((0,max(0,s+187-len(mel))),(0,0))) for s in batch_starts],dtype=np.float32)
            outputs=self.session.run(self.output,{self.input:batch,self.training:False})
            if not np.isfinite(outputs).all():raise ValueError('Non-finite musicnn output')
            for s,output in zip(batch_starts,outputs):
                times.append((s+93.5)*.016)
                coverage.append(min(1,max(0,(len(mono)/16000-s*.016)/(187*.016))))
                rows.append([float(np.max(output[indices])) for indices in self.indices.values()])
        return {'times':np.array(times),'scores':np.array(rows),'coverage':np.array(coverage),'names':list(self.indices),'windowSeconds':2.992,'hopSeconds':.496}


class ActivityModel:
    """Use task-specific singing scores, plus separate music-trained instrument tags."""
    def __init__(self,directory):
        import tensorflow as tf
        tf.config.threading.set_intra_op_parallelism_threads(2)
        tf.config.threading.set_inter_op_parallelism_threads(1)
        self.tags=MusicTagModel(directory)
        self.voice=SingingDetector(directory)

    def infer(self,mono):
        tags=self.tags.infer(mono);voice=self.voice.infer(mono)
        rows=np.empty((len(voice['times']),3))
        rows[:,0]=voice['scores']
        for col,name in enumerate(['percussion','melodic'],1):
            valid=tags['coverage']>=.8
            rows[:,col]=np.interp(voice['times'],tags['times'][valid],tags['scores'][valid,tags['names'].index(name)]) if valid.any() else np.nan
        return {'times':voice['times'],'scores':rows,'coverage':np.ones(len(rows)),
                'names':['vocal','percussion','melodic'],'windowSeconds':voice['windowSeconds'],
                'hopSeconds':voice['hopSeconds'],'vocalThreshold':.5,
                'tagWindowSeconds':tags['windowSeconds']}


def validate_structure(data, audio_sha256, duration):
    """Accept model/reviewer structure evidence only when tied to this exact recording.

    A label's provenance and review status travel with it. No importer makes a
    model prediction reliable simply by loading it. Unreviewed labels stay out of
    decisive placement scoring.
    """
    if data.get('audioSha256') != audio_sha256:
        raise ValueError('Structure evidence is for a different audio file')
    if not isinstance(data.get('provider'), str) or not data['provider'].strip():
        raise ValueError('Structure evidence needs a provider')
    allowed = {'intro', 'verse', 'chorus', 'bridge', 'outro', 'break', 'inst', 'solo', 'drop', 'start', 'end'}
    result = []
    previous = 0.
    for item in data.get('segments', []):
        start, end = item.get('start'), item.get('end')
        if not all(isinstance(t, (float, int)) and np.isfinite(t) for t in [start, end]):
            raise ValueError('Invalid structural timestamp')
        if start < previous or end <= start or end > duration+.05 or item.get('label') not in allowed:
            raise ValueError('Invalid structural segment')
        confidence = item.get('score')
        if confidence is not None and (not isinstance(confidence, (int, float)) or not np.isfinite(confidence) or not 0 <= confidence <= 1):
            raise ValueError('Invalid structural score')
        result.append({**item, 'provider': data['provider'], 'status': 'reviewed' if item.get('reviewed') is True else 'model-unvalidated'})
        previous = end
    return result
