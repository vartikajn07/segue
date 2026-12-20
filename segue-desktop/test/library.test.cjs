const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ANALYSIS_VERSION, containsPath, initializeLibrary, createLibrary } = require('../electron/library.cjs');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'segue-library-'));
  const db = new DatabaseSync(':memory:');
  // Match better-sqlite3's transaction wrapper using Node's built-in SQLite.
  db.transaction = fn => (...args) => {
    db.exec('BEGIN');
    try { const result = fn(...args); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  initializeLibrary(db);
  const watchers = new Map();
  let notifications = 0;
  const options = { notify: () => notifications++, watch: root => {
    const watcher = new EventEmitter();
    watcher.closed = false;
    watcher.close = async () => { watcher.closed = true; };
    watchers.set(root, watcher);
    return watcher;
  } };
  const library = createLibrary(db, options);
  t.after(async () => { await library.close(); db.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const folder = name => { const root = path.join(directory, name); fs.mkdirSync(root, { recursive: true }); return root; };
  const audio = (root, name) => { const file = path.join(root, name); fs.writeFileSync(file, 'audio'); return file; };
  const tracks = () => db.prepare('SELECT * FROM tracks ORDER BY file_path').all();
  const cache = file => db.prepare("UPDATE tracks SET analysis_status = 'analyzed', bpm = 120, analysis_version = ?, analyzed_at = CURRENT_TIMESTAMP WHERE file_path = ?").run(ANALYSIS_VERSION, file);
  return { directory, db, library, watchers, options, folder, audio, tracks, cache, notifications: () => notifications };
}

test('overlapping roots are deduplicated and removal retains shared tracks and cache', async t => {
  const f = fixture(t);
  const parent = f.folder('music');
  const child = f.folder('music/album');
  const sibling = f.folder('music-extra');
  const parentFile = f.audio(parent, 'one.mp3');
  const childFile = f.audio(child, 'two.flac');
  f.audio(sibling, 'three.wav');
  f.library.scan(parent); f.library.scan(child); f.library.scan(sibling);
  assert.equal(f.tracks().length, 3);
  f.cache(parentFile); f.cache(childFile);
  const oldWatcher = f.watchers.get(parent);
  assert.equal((await f.library.remove(parent)).removedTracks, 1);
  assert.equal(oldWatcher.closed, true);
  const shared = f.tracks().find(track => track.file_path === childFile);
  assert.equal(shared.missing, 0); assert.equal(shared.analysis_status, 'analyzed');
  assert.equal(f.library.listRoots().length, 2);
  assert.equal(f.library.listRoots().find(root => root.path === child).track_count, 1);
  assert.ok(fs.existsSync(parentFile));
  // An event queued before removal cannot put this track back into the library.
  oldWatcher.emit('change', parentFile);
  assert.equal(f.tracks().find(track => track.file_path === parentFile).missing, 1);
  f.library.scan(parent);
  const restored = f.tracks().find(track => track.file_path === parentFile);
  assert.equal(restored.missing, 0); assert.equal(restored.analysis_status, 'analyzed'); assert.equal(restored.bpm, 120);
});

test('rescans preserve unchanged cache, invalidate changed files, and reconcile deletions', t => {
  const f = fixture(t), root = f.folder('music');
  const unchanged = f.audio(root, 'cached.mp3'), changed = f.audio(root, 'changed.wav'), removed = f.audio(root, 'removed.flac');
  fs.writeFileSync(path.join(root, 'notes.txt'), 'not audio');
  f.library.scan(root); [unchanged, changed, removed].forEach(f.cache);
  fs.appendFileSync(changed, 'changed'); fs.unlinkSync(removed);
  assert.equal(f.library.scan(root).audioFilesFound, 2);
  assert.equal(f.tracks().find(track => track.file_path === unchanged).analysis_status, 'analyzed');
  assert.equal(f.tracks().find(track => track.file_path === changed).analysis_status, 'pending');
  assert.equal(f.tracks().find(track => track.file_path === removed).missing, 1);
  assert.equal(f.library.listRoots()[0].missing_count, 1);
  assert.ok(f.library.listRoots()[0].last_scanned_at);
});

test('unavailable rescan preserves the index and reports folder availability', t => {
  const f = fixture(t), root = f.folder('music'); f.audio(root, 'one.mp3'); f.library.scan(root);
  fs.renameSync(root, root + '-offline');
  assert.throws(() => f.library.scan(root));
  assert.equal(f.tracks()[0].missing, 0);
  assert.equal(f.library.listRoots()[0].available, false);
});

test('startup restores watchers and requeues interrupted or outdated analysis', async t => {
  const f = fixture(t), root = f.folder('music');
  f.audio(root, 'old.mp3'); f.audio(root, 'interrupted.wav'); f.library.scan(root);
  f.db.prepare("UPDATE tracks SET analysis_status = 'analyzed', analysis_version = 'old-version' WHERE extension = '.mp3'").run();
  f.db.prepare("UPDATE tracks SET analysis_status = 'analyzing' WHERE extension = '.wav'").run();
  await f.library.close(); initializeLibrary(f.db);
  assert.ok(f.tracks().every(track => track.analysis_status === 'pending'));
  const restarted = createLibrary(f.db, f.options); t.after(() => restarted.close()); restarted.restoreWatchers();
  assert.equal(f.watchers.get(root).closed, false);
  const file = f.audio(root, 'new.mp3'); f.watchers.get(root).emit('add', file);
  assert.equal(f.tracks().length, 3); assert.ok(f.notifications() > 0);
  fs.unlinkSync(file); f.watchers.get(root).emit('unlink', file);
  assert.equal(f.tracks().find(track => track.file_path === file).missing, 1);
});

test('directory boundaries prevent removing sibling folders with a shared prefix', () => {
  assert.equal(containsPath('/music', '/music-extra/one.mp3'), false);
  assert.equal(containsPath('/music', '/music/album/one.mp3'), true);
  assert.equal(containsPath('/music', '/music/../outside/one.mp3'), false);
  assert.equal(containsPath('C:\\Music', 'C:\\Music-extra\\one.mp3'), false);
});

test('removing a folder releases an in-flight analysis claim without deleting its cache', async t => {
  const f = fixture(t), root = f.folder('music');
  const file = f.audio(root, 'one.mp3'); f.library.scan(root); f.cache(file);
  f.db.prepare("UPDATE tracks SET analysis_status = 'analyzing' WHERE file_path = ?").run(file);
  await f.library.remove(root);
  assert.equal(f.tracks()[0].missing, 1); assert.equal(f.tracks()[0].analysis_status, 'pending');
  assert.equal(f.tracks()[0].bpm, 120);
  f.library.scan(root);
  assert.equal(f.tracks()[0].missing, 0); assert.equal(f.tracks()[0].analysis_status, 'pending');
});

test('preload APIs reach registered Electron handlers for folders, cache details, and retries', async t => {
  const vm = require('node:vm');
  const f = fixture(t), handlers = new Map(), appEvents = new Map();
  f.db.pragma = sql => f.db.exec(`PRAGMA ${sql}`);
  const electron = {
    app: { getPath: () => f.directory, whenReady: () => Promise.resolve(), on: (name, callback) => appEvents.set(name, callback), quit: () => {} },
    BrowserWindow: class { constructor() { this.webContents = { send() {} }; } loadFile() {} static getAllWindows() { return []; } },
    dialog: { showOpenDialog: async () => ({ canceled: true }) },
    ipcMain: { handle: (name, callback) => handlers.set(name, callback) },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../electron/main.cjs'), 'utf8'), {
    require: name => name === 'electron' ? electron : name === 'better-sqlite3' ? function() { return f.db; } : name === './library.cjs' ? {
      ANALYSIS_VERSION, initializeLibrary,
      createLibrary: (db, options) => createLibrary(db, { ...options, watch: f.options.watch }),
    } : require(name),
    __dirname: path.join(__dirname, '../electron'), process: { platform: 'linux', env: {} }, console,
  });
  await new Promise(resolve => setImmediate(resolve));
  let api;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../electron/preload.cjs'), 'utf8'), {
    require: () => ({
      contextBridge: { exposeInMainWorld: (_name, exposed) => { api = exposed; } },
      ipcRenderer: { invoke: async (name, ...args) => handlers.get(name)({}, ...args) },
    }),
  });
  const root = f.folder('music'); f.audio(root, 'one.mp3');
  assert.equal((await api.scanLibrary(root)).audioFilesFound, 1);
  assert.equal((await api.listLibraryRoots())[0].track_count, 1);
  const track = (await api.listTracks())[0];
  assert.ok('duration_seconds' in track && 'analysis_version' in track);
  const result = { bpm: 120, musicalKey: 'A minor', energy: 0.5, confidence: 0.8, durationSeconds: 60, beatTicks: [0, 0.5] };
  await api.claimPendingAnalysis(); await api.failTrackAnalysis(track.id);
  assert.equal(await api.retryTrackAnalysis(track.id), true);
  assert.equal(await api.retryTrackAnalysis(track.id), false);
  await api.claimPendingAnalysis(); await api.completeTrackAnalysis(track.id, result);
  assert.equal((await api.listTracks())[0].analysis_version, ANALYSIS_VERSION);
  const playback = await api.readTrackForPlayback(track.id);
  assert.equal(Buffer.from(playback.bytes).toString(), 'audio');
  assert.deepEqual(Array.from(playback.beatTicks), [0, 0.5]);
  f.db.prepare("UPDATE tracks SET beat_ticks_json = 'invalid' WHERE id = ?").run(track.id);
  assert.deepEqual(Array.from((await api.readTrackForPlayback(track.id)).beatTicks), []);
  assert.equal((await api.removeLibraryRoot(root)).removedTracks, 1);
  assert.equal((await api.listTracks()).length, 0);
  await assert.rejects(api.readTrackForPlayback(track.id), /no longer available/);
  await assert.rejects(api.completeTrackAnalysis(track.id, result), /no longer claimed/);
  assert.equal(await api.retryFailedAnalysis(), 0);
  assert.ok(fs.existsSync(path.join(root, 'one.mp3')));
});
