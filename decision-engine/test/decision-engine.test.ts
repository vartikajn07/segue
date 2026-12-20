import assert from "node:assert/strict";
import test from "node:test";
import {
  decideTransition,
  harmonicCompatibility,
  toCamelot,
} from "../src/index.js";

const outgoing = {
  id: "outgoing",
  bpm: 124,
  key: "A minor",
  energy: 0.7,
  analysisConfidence: 0.9,
};

test("maps musical keys to Camelot codes", () => {
  assert.equal(toCamelot("C major"), "8B");
  assert.equal(toCamelot("A minor"), "8A");
  assert.equal(toCamelot("not a key"), null);
});

test("treats relative major/minor as compatible", () => {
  assert.equal(harmonicCompatibility("A minor", "C major"), 0.9);
  assert.equal(harmonicCompatibility("A minor", "E minor"), 0.82);
});

test("creates a phrase-aligned crossfade for compatible tracks", () => {
  const plan = decideTransition(outgoing, {
    id: "incoming",
    bpm: 126,
    key: "C major",
    energy: 0.68,
    analysisConfidence: 0.9,
  });
  assert.equal(plan.kind, "crossfade");
  assert.equal(plan.incomingPlaybackRate, 0.984);
  assert.equal(plan.overlapBars, 8);
  assert.equal(plan.overlapSeconds, 8 * 240 / 124);
  assert.deepEqual(plan.phraseAlignment, { beatsPerPhrase: 32, enabled: true });
});

test("uses a short native-tempo blend when beatmatching would exceed the stretch limit", () => {
  const plan = decideTransition(outgoing, {
    id: "incoming",
    bpm: 105,
    key: "C major",
    energy: 0.7,
  });
  assert.equal(plan.kind, "crossfade");
  assert.equal(plan.incomingPlaybackRate, 1);
  assert.equal(plan.overlapSeconds, 4);
  assert.equal(plan.phraseAlignment.enabled, false);
  assert.match(plan.reasons.join(" "), /exceeds/);
});

test("shortens a safe blend when energy changes sharply", () => {
  const plan = decideTransition(outgoing, {
    id: "incoming",
    bpm: 124,
    key: "A minor",
    energy: 0.1,
    analysisConfidence: 0.9,
  });
  assert.equal(plan.kind, "crossfade");
  assert.equal(plan.overlapBars, 2);
  assert.equal(plan.overlapSeconds, 2 * 240 / 124);
});

test("uses a gentle native-tempo blend when analysis confidence is too low to trust the beat grid", () => {
  const plan = decideTransition(outgoing, {
    id: "incoming",
    bpm: 124,
    key: "A minor",
    energy: 0.7,
    analysisConfidence: 0.2,
  });
  assert.equal(plan.kind, "crossfade");
  assert.equal(plan.overlapSeconds, 6);
  assert.equal(plan.incomingPlaybackRate, 1);
  assert.equal(plan.phraseAlignment.enabled, false);
  assert.match(plan.reasons.join(" "), /beat-matching threshold/);
});

test("unknown confidence cannot authorize tempo matching", () => {
  const plan = decideTransition(outgoing, { id: "incoming", bpm: 126, key: "A minor", energy: 0.7 });
  assert.equal(plan.kind, "crossfade");
  assert.equal(plan.incomingPlaybackRate, 1);
  assert.equal(plan.phraseAlignment.enabled, false);
});

test("large energy jump combined with weak harmonic fit retains a cut", () => {
  const plan = decideTransition({ ...outgoing, energy: 0.1 }, {
    id: "incoming", bpm: 124, key: "F# minor", energy: 0.9, analysisConfidence: 0.9,
  });
  assert.equal(plan.kind, "hard-cut");
  assert.equal(plan.overlapSeconds, 0);
  assert.equal(plan.incomingPlaybackRate, 1);
  assert.equal(plan.phraseAlignment.enabled, false);
});

test("weak overall fit uses a short gentle blend even with confident timing", () => {
  const plan = decideTransition(outgoing, {
    id: "incoming", bpm: 132, key: "F# minor", energy: 0.4, analysisConfidence: 0.9,
  }, { minimumCrossfadeScore: 0.9 });
  assert.equal(plan.kind, "crossfade");
  assert.equal(plan.overlapSeconds, 4);
  assert.equal(plan.incomingPlaybackRate, 1);
  assert.equal(plan.phraseAlignment.enabled, false);
});

test('Auto selects 2, 4, 8 or 16 bars and derives seconds from outgoing BPM', () => {
  for (const bpm of [90,120,150]) {
    const base={...outgoing,bpm,energy:.7};
    for (const [energy, confidence, bars] of [[.1,.9,2],[.3,.9,4],[.7,.9,8],[.7,.98,16]]) {
      const plan=decideTransition({...base,analysisConfidence:confidence},{...base,id:'incoming',energy,analysisConfidence:confidence});
      assert.equal(plan.overlapBars,bars);assert.equal(plan.overlapSeconds,bars*240/bpm);
    }
  }
});
