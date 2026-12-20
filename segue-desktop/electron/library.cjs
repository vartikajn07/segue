const fs = require("node:fs");
const path = require("node:path");
const chokidar = require("chokidar");
const ANALYSIS_VERSION = "essentia.js-0.1.3-grid-v2";
const AUDIO_EXTENSIONS = new Set([".mp3", ".flac", ".wav", ".m4a", ".aac", ".ogg"]);

// relative() respects directory boundaries, unlike a path-prefix comparison.
function containsPath(root, filePath) {
  const relative = path.relative(root, filePath);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function initializeLibrary(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS library_roots (
      path TEXT PRIMARY KEY,
      added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_scanned_at TEXT
    );
    CREATE TABLE IF NOT EXISTS tracks (
      id INTEGER PRIMARY KEY,
      file_path TEXT NOT NULL UNIQUE,
      filename TEXT NOT NULL,
      extension TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      modified_at_ms INTEGER NOT NULL,
      file_hash TEXT,
      bpm REAL,
      musical_key TEXT,
      energy REAL,
      confidence REAL,
      beat_ticks_json TEXT,
      duration_seconds REAL,
      analysis_version TEXT,
      analyzed_at TEXT,
      analysis_status TEXT NOT NULL DEFAULT 'pending',
      missing INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS tracks_analysis_status_idx ON tracks(analysis_status);
  `);
  db.prepare("UPDATE tracks SET analysis_status = 'pending' WHERE analysis_status = 'analyzing' OR (analysis_status = 'analyzed' AND (analysis_version IS NULL OR analysis_version != ?))").run(ANALYSIS_VERSION);
}

function createLibrary(db, { notify = () => {}, watch = (...args) => chokidar.watch(...args) } = {}) {
  const watchers = new Map();
  const roots = () => db.prepare("SELECT path, added_at, last_scanned_at FROM library_roots ORDER BY added_at DESC, path").all();
  const covered = filePath => roots().some(root => containsPath(root.path, filePath));
  function upsertTrack(filePath) {
    if (!AUDIO_EXTENSIONS.has(path.extname(filePath).toLowerCase()) || !covered(filePath)) return;
    let stat;
    try { stat = fs.statSync(filePath); } catch (error) { if (error.code === "ENOENT") return; throw error; }
    if (!stat.isFile()) return;
    db.prepare(`INSERT INTO tracks (file_path, filename, extension, size_bytes, modified_at_ms, analysis_status, missing)
      VALUES (?, ?, ?, ?, ?, 'pending', 0)
      ON CONFLICT(file_path) DO UPDATE SET filename = excluded.filename, extension = excluded.extension, missing = 0,
      analysis_status = CASE WHEN tracks.size_bytes != excluded.size_bytes OR tracks.modified_at_ms != excluded.modified_at_ms THEN 'pending' ELSE tracks.analysis_status END,
      size_bytes = excluded.size_bytes, modified_at_ms = excluded.modified_at_ms, updated_at = CURRENT_TIMESTAMP`).run(
        filePath, path.basename(filePath), path.extname(filePath).toLowerCase(), stat.size, Math.floor(stat.mtimeMs));
  }
  function markMissing(filePath) {
    db.prepare("UPDATE tracks SET missing = 1, analysis_status = CASE WHEN analysis_status = 'analyzing' THEN 'pending' ELSE analysis_status END, updated_at = CURRENT_TIMESTAMP WHERE file_path = ?").run(filePath);
  }
  function watchRoot(rootPath) {
    if (watchers.has(rootPath)) return;
    const watcher = watch(rootPath, { ignoreInitial: true });
    // A removed watcher may still deliver events already queued by the OS.
    const update = filePath => { if (!watchers.has(rootPath)) return; try { upsertTrack(filePath); notify(); } catch (error) { console.error("Library watcher update failed", error); } };
    watcher.on("add", update).on("change", update).on("unlink", filePath => { if (watchers.has(rootPath)) { markMissing(filePath); notify(); } });
    watcher.on("unlinkDir", directory => { if (watchers.has(rootPath)) { for (const track of db.prepare("SELECT file_path FROM tracks WHERE missing = 0").all()) if (containsPath(directory, track.file_path)) markMissing(track.file_path); notify(); } });
    watcher.on("error", error => console.error("Library watcher failed", error));
    watchers.set(rootPath, watcher);
  }
  function scan(rootPath) {
    // Complete the filesystem walk before mutating the index: an unreadable folder
    // must not look like an empty folder and invalidate an otherwise useful cache.
    rootPath = fs.realpathSync(rootPath);
    const files = [], pending = [rootPath];
    while (pending.length) {
      const directory = pending.pop();
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const child = path.join(directory, entry.name);
        if (entry.isDirectory()) pending.push(child);
        else if (entry.isFile() && AUDIO_EXTENSIONS.has(path.extname(child).toLowerCase())) files.push(child);
      }
    }
    db.transaction(() => {
      db.prepare("INSERT INTO library_roots (path, last_scanned_at) VALUES (?, CURRENT_TIMESTAMP) ON CONFLICT(path) DO UPDATE SET last_scanned_at = CURRENT_TIMESTAMP").run(rootPath);
      const found = new Set(files);
      for (const track of db.prepare("SELECT file_path FROM tracks WHERE missing = 0").all()) {
        if (containsPath(rootPath, track.file_path) && !found.has(track.file_path)) markMissing(track.file_path);
      }
      files.forEach(upsertTrack);
    })();
    watchRoot(rootPath); notify();
    return { rootPath, audioFilesFound: files.length };
  }
  async function remove(rootPath) {
    if (!roots().some(root => root.path === rootPath)) throw new Error("Folder is not registered in the library.");
    const watcher = watchers.get(rootPath);
    watchers.delete(rootPath);
    if (watcher) await watcher.close();
    const removedTracks = db.transaction(() => {
      db.prepare("DELETE FROM library_roots WHERE path = ?").run(rootPath);
      let count = 0;
      for (const track of db.prepare("SELECT file_path FROM tracks WHERE missing = 0").all()) {
        if (containsPath(rootPath, track.file_path) && !covered(track.file_path)) { markMissing(track.file_path); count++; }
      }
      return count;
    })();
    notify(); return { removedTracks };
  }
  function listRoots() {
    const tracks = db.prepare("SELECT file_path, missing, analysis_status FROM tracks").all();
    return roots().map(root => {
      const members = tracks.filter(track => containsPath(root.path, track.file_path));
      return { ...root, available: fs.existsSync(root.path), track_count: members.filter(track => !track.missing).length, missing_count: members.filter(track => track.missing).length };
    });
  }
  return {
    scan, remove, listRoots,
    restoreWatchers() { roots().forEach(root => watchRoot(root.path)); },
    async close() { const active = [...watchers.values()]; watchers.clear(); await Promise.all(active.map(watcher => watcher.close())); },
  };
}

module.exports = { ANALYSIS_VERSION, containsPath, initializeLibrary, createLibrary };
