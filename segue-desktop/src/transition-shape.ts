export interface TransitionShape {
  style: 'auto' | 'fade' | 'rise' | 'blend';
  volume: 'smooth' | 'linear';
  bass: 'midpoint' | 'gradual' | 'off';
}
export const DEFAULT_SHAPE: TransitionShape = { style: 'auto', volume: 'smooth', bass: 'midpoint' };
export function validShape(value: unknown): value is TransitionShape {
  const s = value as TransitionShape;
  return !!s && ['auto', 'fade', 'rise', 'blend'].includes(s.style) &&
    ['smooth', 'linear'].includes(s.volume) && ['midpoint', 'gradual', 'off'].includes(s.bass);
}
/** All curves are attenuation-only. Rise delays the incoming energy; Blend eases both ends. */
export function transitionCurves(shape: TransitionShape) {
  const outgoing = new Float32Array(64), incoming = new Float32Array(64);
  const outgoingBass = new Float32Array(64), incomingBass = new Float32Array(64);
  for (let i = 0; i < 64; i++) {
    const t = i / 63;
    const progress = shape.style === 'rise' ? t * t : shape.style === 'blend' ? t * t * (3 - 2 * t) : t;
    outgoing[i] = shape.volume === 'linear' ? 1 - progress : Math.cos(progress * Math.PI / 2);
    incoming[i] = shape.volume === 'linear' ? progress : Math.sin(progress * Math.PI / 2);
    const bass = shape.bass === 'midpoint' ? Math.max(0, Math.min(1, (t - .35) / .3)) : t;
    outgoingBass[i] = shape.bass === 'off' ? 0 : -9 * bass;
    incomingBass[i] = shape.bass === 'off' ? 0 : -9 * (1 - bass);
  }
  return { outgoing, incoming, outgoingBass, incomingBass };
}
