#!/usr/bin/env node
/** Controlled placement experiments based on round-one listening, not a production policy. */
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { atLandmark } = require('./experiments.cjs');
const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf(name); return i < 0 ? fallback : args[i + 1] ?? fallback; };
const repo = path.resolve(__dirname, '../../..');
const source = path.resolve(option('--round-one', path.join(repo, 'test-results/section-prototype/answer-key-and-diagnostics.json')));
const songs = path.resolve(option('--songs', path.join(repo, 'songs')));
const dest = path.resolve(option('--out', path.join(repo, 'test-results/section-round-2')));
if (dest === path.dirname(source)) throw Error('Use a separate output folder to preserve round-one results');
// A standalone source archive includes the cue references but does not include the music.
const reference = JSON.parse(fs.readFileSync(fs.existsSync(source) ? source : path.join(__dirname, 'round-one-reference.json'), 'utf8'));
const runtime = require('./run.cjs');
const { loadTrack, rankSectionTransitions, scoreSectionCandidate, sectionGains, levelTrim, command, render } = runtime;

function placement(c) {
  const keys = ['outgoing', 'incoming', 'overlapSeconds', 'overlapBars', 'outgoingRate', 'incomingRate', 'beatMatched', 'curve'];
  return Object.fromEntries(keys.map(k => [k, c[k]]));
}

async function main() {
  if (fs.existsSync(path.join(dest, 'answer-key-and-diagnostics.json'))) throw Error('Output already contains a listening round. Use --out with a new folder to preserve its clips and feedback.');
  fs.mkdirSync(dest, { recursive: true });
  const report = { created: new Date().toISOString(), purpose: 'Controlled placement and duration comparisons',
    landmarkStatus: '17s is user-reported and approximate. Follow-up 15s is interpreted as Poker Face vocal entrance for pair 04. These are not verified lyric/drop labels; pair 04 brackets the outgoing ending.',
    processing: 'Same neutral-EQ offline renderer as round one; 6s context, no new distortion/filter effect.', pairs: [] };
  const loaded = new Map(), notes = ['pair,experiment,preferred_clip,comments'];
  async function track(name) {
    if (!loaded.has(name)) loaded.set(name, await loadTrack(path.join(songs, name), loaded.size + 1));
    return loaded.get(name);
  }
  for (const [id, preferred] of [['04', 'B'], ['05', 'B'], ['08', 'C'], ['09', 'C']]) {
    const original = reference.pairs.find(p => p.id === id);
    if (!original) throw Error('Missing round-one pair ' + id);
    const a = await track(original.outgoing), b = await track(original.incoming);
    // Reject changed file editions: source cue seconds are meaningful only for these recordings.
    for (const t of [a, b]) {
      const old = reference.tracks.find(r => r.name === t.name);
      if (!old || old.hash !== t.hash) throw Error('Track/analysis differs from round-one reference: ' + t.name);
    }
    const base = placement(original.clips.find(c => c.clip === preferred).candidate);
    const input = { outgoing: a, incoming: b };
    const start = performance.now(), search = rankSectionTransitions(input);
    const pair = { id, outgoing: a.name, incoming: b.name, referenceClip: preferred,
      referenceStatus: id === '09' ? 'Old baseline for comparison; listener rejected all round-one versions.' : 'Round-one preferred version (qualified on 04 and 05).',
      searchMs: performance.now() - start, search, groups: [] };
    const groups = [];
    const landmark = id === '04' ? 15 : 17;
    groups.push({ name: 'entry', question: 'Which entrance fits best? Outgoing placement, duration, gain curve and tempo stay fixed.', choices: [
      { name: 'round-one-reference', candidate: base },
      { name: 'start-at-reported-' + landmark + 's-landmark', candidate: { ...base, incoming: landmark, beatMatched: false, overlapBars: null } },
      { name: 'reported-' + landmark + 's-landmark-at-equal-gains', candidate: atLandmark(base, landmark) }
    ] });
    if (id === '04') {
      const end = base.outgoing + base.overlapSeconds * base.outgoingRate;
      const anchored = atLandmark(base, landmark);
      groups.push({ name: 'ending', question: 'Which ending best preserves the last phrase? Only outgoing placement changes; lyric positions are not yet verified.', choices: [
        { name: 'reference-ending-with-15s-landmark', candidate: anchored },
        { name: 'ending-two-seconds-earlier', candidate: { ...anchored, outgoing: base.outgoing - 2 * base.outgoingRate } },
        { name: 'ending-at-audible-tail', candidate: { ...anchored, outgoing: base.outgoing + (a.cues.exit - end) } }
      ] });
    } else {
      groups.push({ name: 'duration', question: 'Which duration fits best? Outgoing fade end stays fixed and the reported 17s moment stays at equal deck gains; start cues move to preserve those anchors.',
        choices: [4, 8, 16].map(seconds => ({ name: seconds + '-seconds-around-fixed-landmarks', candidate: atLandmark(base, landmark, seconds) })) });
    }
    for (const group of groups) {
      const folder = path.join(dest, 'pair-' + id, group.name); fs.mkdirSync(folder, { recursive: true });
      // Stable concealed order, independent of heuristic ranking.
      const hash = name => crypto.createHash('sha256').update(id + group.name + name).digest('hex');
      group.choices.sort((x, y) => hash(x.name).localeCompare(hash(y.name)));
      const clips = [];
      for (const [index, entry] of group.choices.entries()) {
        const c = entry.candidate, end = c.outgoing + c.overlapSeconds * c.outgoingRate;
        if (c.outgoing < 0 || end > a.buffer.duration || c.incoming < 0 || c.incoming + c.overlapSeconds * c.incomingRate > b.buffer.duration) throw Error('Experiment exceeds source bounds');
        const clip = String.fromCharCode(65 + index);
        const signal = render(command, a, b, c, path.join(folder, clip + '.mp3'), sectionGains, levelTrim, 6);
        clips.push({ clip, source: entry.name, candidate: c, assessment: scoreSectionCandidate(input, c), signal });
      }
      pair.groups.push({ experiment: group.name, question: group.question, clips });
      notes.push([id, group.name, '', ''].join(','));
    }
    report.pairs.push(pair);
    console.log(JSON.stringify({ pair: id, groups: pair.groups.length, evaluated: search.evaluated, laterEntries: search.entryAlternatives.map(c => Number(c.incoming.toFixed(2))) }));
  }
  fs.writeFileSync(path.join(dest, 'answer-key-and-diagnostics.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(dest, 'listening-notes.csv'), notes.join('\n') + '\n');
  fs.writeFileSync(path.join(dest, 'LISTEN-FIRST.md'), `# Placement comparisons — round two

There are 24 clips in eight groups. Compare A/B/C **within each group**, at the same volume. Letters are shuffled independently of round one and of the other groups.

- Pair 04: One More Time → Poker Face. The follow-up “around 0:15” is interpreted as Poker Face's vocal entrance. The ending group moves only the outgoing position, with the incoming 0:15 moment at equal deck gains. This brackets the final outgoing phrase; its exact timestamp is still pending.
- Pair 05: Poker Face → Titanium.
- Pair 08: Billie Jean → Poker Face.
- Pair 09: One More Time → Titanium. Its old baseline is included as a reference, not an endorsed choice.

Start with **entry** in each pair: compare the old entrance with two placements around your reported 0:15 (04) or 0:17 (05/08/09) moment. Timing is approximate, not automatic vocal/drop detection. Outgoing placement, overlap duration, curve and tempo remain fixed.

For 05/08/09 then try **duration**: compare 4/8/16 seconds, keeping the outgoing ending and the incoming moment at equal deck gains. Start cues move to maintain those anchors, so these are aligned duration comparisons, not identical source windows.

Choose the most natural version and note unfinished phrases, lost energy, weak entrances or missing music. “None” and ties are valid. Use listening-notes.csv; open answer-key-and-diagnostics.json only afterward.

Six seconds of context is included before/after each overlap. Processing is unchanged from the first pack: 44.1 kHz stereo, common gain/level/bass shaping, neutral EQ, no added grunge effect. These are offline renders, not the Electron output chain. The new search results in the diagnostics are separate from these manually anchored experiments. A null assessment means the current scorer rejected that experiment; it does not prevent you comparing its musical effect.
`);
  console.log('Round-two listening pack: ' + dest);
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(runtime.dispose);
