# Segue

Segue is a Windows desktop music player that helps local tracks move naturally from one to the next. It analyzes tempo, key, energy and acoustic cues, then schedules beat-aligned blends when the tracks and timing support them. Native-tempo crossfades or a clean cut are used when a matched blend is not a good fit. Transition placement uses bounded acoustic evidence near track edges; it does not claim reliable vocal, chorus or drop recognition.

The current app is an early project and transitions vary by recording and pair. Segue is built for listening to a local library: add folders, arrange a queue, and let playback handle upcoming transitions.

## Run the desktop app

Requirements: Node.js 22 and pnpm. The desktop app is in `segue-desktop`; run commands from that directory:

```sh
cd segue-desktop
pnpm install
pnpm dev
```

In the app, add a local music folder, queue tracks, then press Play. Audio stays on the user's device. A locally synchronized cloud folder can be added like any other folder.

Create a production renderer build with `pnpm build`. To build the Windows installer, use `pnpm package` on Windows.

## Project layout

- `segue-desktop/` — current Electron and Angular music player, local library indexing, analysis, playback, waveforms and transition controls.
- `decision-engine/` — TypeScript metadata-based transition and sequencing decisions imported by the desktop app.
- `phase3-integration/` — earlier browser integration prototype.
- `essentia-analysis-poc/` — earlier Essentia analysis prototype.
- `crossfade-poc/` — earlier audio crossfade prototype.
- `segue-desktop/prototypes/` — offline experiments for transition placement, acoustic content recognition and transition effects. These are research tools, not additional production playback features.

## Stack

Electron, Angular, TypeScript, Web Audio, Essentia.js, SoundTouch, and SQLite via better-sqlite3. The app uses pnpm for its desktop workspace and local dependencies.

## Local audio and privacy

Segue reads audio from folders selected by the user and indexes metadata locally. The repository does not include a music library. Add your own files to the running app; do not commit copyrighted audio or other media you do not have permission to redistribute.

## License

The Segue source in this repository is licensed under the MIT License; see [LICENSE](LICENSE). Third-party packages and bundled assets retain their respective licenses. See the license files in `segue-desktop/src/assets/design/` and the package metadata for details.
