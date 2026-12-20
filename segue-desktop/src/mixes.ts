import { DEFAULT_TRANSITION_OVERRIDES, type TransitionOverrides } from './transition-overrides';
import { DEFAULT_SHAPE, validShape, type TransitionShape } from './transition-shape';
export interface SavedMix { id: string; name: string; paths: string[]; overrides: TransitionOverrides; shape: TransitionShape; updatedAt: string; }
export function validOverrides(value: unknown): value is TransitionOverrides {
  const o = value as TransitionOverrides;
  return !!o && ['auto','crossfade','hard-cut'].includes(o.mode) && typeof o.tempoMatching === 'boolean' &&
    (o.overlapBars === null || [2,4,8,16].includes(o.overlapBars)) &&
    (o.overlapSeconds === null || (Number.isFinite(o.overlapSeconds) && o.overlapSeconds >= 1 && o.overlapSeconds <= 32)) &&
    !(o.overlapBars !== null && o.overlapSeconds !== null);
}
export function readMixes(storage: Pick<Storage, 'getItem'>): SavedMix[] {
  const value: unknown = JSON.parse(storage.getItem('segue.mixes.v1') || '[]');
  if (!Array.isArray(value)) throw new Error('Invalid mix library');
  return value.filter((m): m is SavedMix => !!m && typeof m.id === 'string' && typeof m.name === 'string' && m.name.length <= 100 &&
    Array.isArray(m.paths) && m.paths.every((p: unknown) => typeof p === 'string') && validOverrides(m.overrides) && validShape(m.shape) && typeof m.updatedAt === 'string');
}
export function newMixSettings() { return { overrides: { ...DEFAULT_TRANSITION_OVERRIDES }, shape: { ...DEFAULT_SHAPE } }; }
export function trackIdentity(filename: string) {
  const clean = filename.replace(/\.(mp3|flac|wav|ogg|m4a|aac|aiff|aif)$/i, '').replace(/^\d+\s*[-.]\s*/, '').replace(/_/g, ' ');
  const split = clean.indexOf(' - ');
  return split > 0 ? { artist: clean.slice(0, split).trim(), title: clean.slice(split + 3).trim() } : { title: clean, artist: 'Local audio' };
}
