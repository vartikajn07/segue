/** Timing helpers for controlled experiments; supplied landmarks are not detected labels. */
function crossoverPhase(curve) {
  if (curve === 'smooth') return .5;
  if (curve === 'late-entry') return Math.sqrt(.5);
  if (curve === 'early-entry') return 1 - Math.sqrt(.5);
  throw Error('Unknown gain curve');
}

function atLandmark(base, incomingLandmark, seconds = base.overlapSeconds) {
  if (![incomingLandmark, seconds, base.outgoing, base.overlapSeconds, base.outgoingRate, base.incomingRate].every(Number.isFinite) ||
      incomingLandmark < 0 || seconds <= 0 || seconds > 64 || base.outgoingRate <= 0 || base.incomingRate <= 0) {
    throw Error('Invalid landmark experiment');
  }
  const end = base.outgoing + base.overlapSeconds * base.outgoingRate;
  const outgoing = end - seconds * base.outgoingRate;
  const incoming = incomingLandmark - crossoverPhase(base.curve) * seconds * base.incomingRate;
  if (outgoing < 0 || incoming < 0) throw Error('Insufficient audio before landmark');
  // A manually anchored cue is not a verified bar/downbeat alignment.
  return { ...base, outgoing, incoming, overlapSeconds: seconds, overlapBars: null, beatMatched: false };
}

module.exports = { crossoverPhase, atLandmark };
