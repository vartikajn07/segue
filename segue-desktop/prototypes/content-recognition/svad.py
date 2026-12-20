"""Adapted inference architecture from keums/SingingVoiceDetection (MIT).

See SVAD-LICENSE.txt. Weights/statistics are pinned, separately downloaded assets.
This detects singing activity, not words, lyric lines or verified phrase endings.
"""
import hashlib
from pathlib import Path
import numpy as np

SVAD_HASHES={
 'SVAD_CNN_ML.hdf5':'fb3091c1808465d76d4963127bb98f87ee602f8a841e676dfd31c5477e204fe3',
 'x_data_mean_svad_75.npy':'7e0c2e3ba3b8afd40f9fd0668b0b348d3cc74c80438c19007f6a5de8887b7e7f',
 'x_data_std_svad_75.npy':'852b86d6a5da093004d71f7896742ac9fdd530559fafe8c6a78c8fe131a1f123',
 'LICENSE':'02d87d9aeb900f7117e1172135799f8a15bc429ca2d45fc367f8dc1dbd9b6c43'}


class SingingDetector:
    def __init__(self,directory):
        import tensorflow as tf
        import tf_keras as keras
        directory=Path(directory)/'svad'
        for file,expected in SVAD_HASHES.items():
            if hashlib.sha256((directory/file).read_bytes()).hexdigest()!=expected:raise ValueError('Unexpected singing model asset: '+file)
        layers=keras.layers
        inputs=layers.Input(shape=(75,80,1));x=inputs;blocks=[]
        for i,(filters,pool) in enumerate([(64,3),(128,2),(256,2),(256,2)],1):
            for j in [1,2]:
                x=layers.Conv2D(filters,(3,3),name=f'conv{i}_{j}',padding='same')(x)
                x=layers.BatchNormalization()(x)
                x=layers.LeakyReLU(alpha=.01)(x)
            x=layers.MaxPooling2D((pool,pool))(x)
            x=layers.Dropout(.4)(x);blocks.append(x)
        x=layers.concatenate([layers.MaxPooling2D((8,8))(blocks[0]),layers.MaxPooling2D((4,4))(blocks[1]),layers.MaxPooling2D((2,2))(blocks[2]),blocks[3]],axis=-1)
        for j,filters in enumerate([64,1],1):
            x=layers.Conv2D(filters,(1,1),name=f'conv1x1_{j}',padding='same')(x)
            x=layers.BatchNormalization()(x);x=layers.LeakyReLU(alpha=.01)(x)
        output=layers.Activation('sigmoid')(layers.GlobalAveragePooling2D()(x))
        self.model=keras.Model(inputs=inputs,outputs=output)
        self.model.load_weights(str(directory/'SVAD_CNN_ML.hdf5'))
        self.predict=tf.function(lambda batch:self.model(batch,training=False),input_signature=[tf.TensorSpec([None,75,80,1],tf.float32)])
        self.mean=np.load(directory/'x_data_mean_svad_75.npy',allow_pickle=False).astype(np.float32)
        self.std=np.load(directory/'x_data_std_svad_75.npy',allow_pickle=False).astype(np.float32)

    def infer(self,mono,stride=25):
        import librosa
        if stride<1 or not len(mono) or not np.isfinite(mono).all():raise ValueError('Invalid singing detector input')
        mel=librosa.feature.melspectrogram(y=np.asarray(mono,dtype=np.float32),sr=16000,n_fft=1024,hop_length=160,n_mels=80,pad_mode='reflect',norm='slaney')
        feature=librosa.power_to_db(mel,ref=np.max).T.astype(np.float32)
        centers=list(range(37,len(feature)-39,stride))
        scores=[]
        for i in range(0,len(centers),16):
            batch=np.array([feature[c-37:c+38,:,None] for c in centers[i:i+16]])
            batch=(batch-self.mean)/(self.std+.0001)
            scores.extend(self.predict(batch).numpy()[:,0].tolist())
        return {'times':np.asarray(centers)*.01,'scores':np.asarray(scores),'windowSeconds':.804,'hopSeconds':stride*.01}
