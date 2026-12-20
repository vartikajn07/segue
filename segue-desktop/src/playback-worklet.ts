import { SoundTouchNode } from "@soundtouchjs/audio-worklet";

const registrations = new WeakMap<AudioContext, Promise<void>>();
export async function createPitchCorrector(context: AudioContext, rate: number): Promise<AudioNode> {
  let registration = registrations.get(context);
  if (!registration) {
    registration = SoundTouchNode.register(context, new URL("assets/soundtouch/soundtouch-processor.js", document.baseURI));
    registrations.set(context, registration);
    registration.catch(() => registrations.delete(context));
  }
  await registration;
  const node = new SoundTouchNode({ context, sampleBufferType: "fifo" });
  node.playbackRate.value = rate; node.pitch.value = 1;
  return node;
}
