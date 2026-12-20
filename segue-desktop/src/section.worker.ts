import { analyzeSections } from './section-analysis';

addEventListener('message', ({data}) => {
  const {id, sampleRate, length, duration, numberOfChannels, regions} = data;
  try {
    const result = analyzeSections({sampleRate, length, duration, numberOfChannels,
      getChannelData: () => { throw new Error('Only edge samples are available'); },
      readChannel: (channel, start, end) => {
        const region = regions.find((r: {start: number; end: number}) => r.start===start && r.end===end);
        if (!region) throw new Error('Missing edge samples');
        return region.channels[channel];
      }});
    postMessage({id, result});
  } catch (error) { postMessage({id, error: String(error)}); }
});
