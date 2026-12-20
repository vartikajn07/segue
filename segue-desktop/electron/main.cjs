const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const Database = require("better-sqlite3");
const { ANALYSIS_VERSION, initializeLibrary, createLibrary } = require("./library.cjs");
const fs = require("node:fs");
const path = require("node:path");

let mainWindow;
let database;
let library;

function databasePath() { return path.join(app.getPath("userData"), "segue.sqlite"); }

function initializeDatabase() {
  database = new Database(databasePath());
  database.pragma("journal_mode = WAL");
  initializeLibrary(database);
  library = createLibrary(database, { notify: notifyLibraryChanged });
  library.restoreWatchers();
}
function notifyLibraryChanged() { mainWindow?.webContents.send("library:changed"); }

function claimPendingAnalysis() {
  return database.transaction(() => {
    const track = database.prepare(`SELECT id, filename, file_path, extension, size_bytes FROM tracks
      WHERE missing = 0 AND analysis_status = 'pending' ORDER BY id LIMIT 1`).get();
    if (!track) return null;
    const claimed = database.prepare("UPDATE tracks SET analysis_status = 'analyzing', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND analysis_status = 'pending'").run(track.id);
    return claimed.changes ? track : null;
  })();
}

function readTrackForAnalysis(id) {
  const track = database.prepare("SELECT file_path FROM tracks WHERE id = ? AND missing = 0").get(id);
  if (!track || !fs.existsSync(track.file_path)) throw new Error("Track is no longer available in the library.");
  return fs.readFileSync(track.file_path);
}

function completeTrackAnalysis(id, result) {
  const number = (value, name) => {
    if (!Number.isFinite(value)) throw new Error(`Invalid ${name} analysis result.`);
    return value;
  };
  const beatTicks = Array.isArray(result.beatTicks) ? result.beatTicks.filter(Number.isFinite) : [];
  const changed = database.prepare(`UPDATE tracks SET bpm = ?, musical_key = ?, energy = ?, confidence = ?,
    beat_ticks_json = ?, duration_seconds = ?, analysis_version = ?, analyzed_at = CURRENT_TIMESTAMP,
    analysis_status = 'analyzed', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND missing = 0 AND analysis_status = 'analyzing'`).run(
    number(result.bpm, "BPM"), String(result.musicalKey || "Unknown"), number(result.energy, "energy"),
    number(result.confidence, "confidence"), JSON.stringify(beatTicks), number(result.durationSeconds, "duration"),
    ANALYSIS_VERSION, id,
  );
  if (!changed.changes) throw new Error("Track was no longer claimed for analysis.");
  notifyLibraryChanged();
}

function failTrackAnalysis(id) {
  database.prepare("UPDATE tracks SET analysis_status = 'failed', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND analysis_status = 'analyzing'").run(id);
  notifyLibraryChanged();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    backgroundColor: "#121416",
    autoHideMenuBar: true,
    minWidth: 880,
    minHeight: 600,
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false },
  });
  if (process.env.SEGUE_DEV_SERVER_URL) mainWindow.loadURL(process.env.SEGUE_DEV_SERVER_URL);
  else mainWindow.loadFile(path.join(__dirname, "..", "dist", "segue-desktop", "browser", "index.html"));
}

app.whenReady().then(() => {
  initializeDatabase();
  ipcMain.handle("library:choose-folder", async () => {
    const result = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory"] });
    if (result.canceled || !result.filePaths[0]) return null;
    return library.scan(result.filePaths[0]);
  });
  ipcMain.handle("library:scan", (_event, rootPath) => library.scan(rootPath));
  ipcMain.handle("library:list-roots", () => library.listRoots());
  ipcMain.handle("library:remove-root", (_event, rootPath) => library.remove(rootPath));
  ipcMain.handle("library:list-tracks", () => database.prepare(`SELECT id, filename, file_path, extension, size_bytes, bpm, musical_key, energy, confidence, duration_seconds, analysis_version, analysis_status, missing, analyzed_at FROM tracks WHERE missing = 0 ORDER BY filename COLLATE NOCASE`).all());
  ipcMain.handle("analysis:claim-next", () => claimPendingAnalysis());
  ipcMain.handle("playback:read-track", (_event, id) => {
    const track = database.prepare("SELECT analysis_status, beat_ticks_json FROM tracks WHERE id = ? AND missing = 0").get(id);
    if (!track) throw new Error("Track is no longer available in the library.");
    let beatTicks = [];
    if (track.analysis_status === "analyzed" && track.beat_ticks_json) {
      try { const parsed = JSON.parse(track.beat_ticks_json); if (Array.isArray(parsed)) beatTicks = parsed.filter(tick => Number.isFinite(tick) && tick >= 0); } catch { /* invalid cache falls back to a cut */ }
    }
    return { bytes: readTrackForAnalysis(id), beatTicks };
  });
  ipcMain.handle("analysis:read-track", (_event, id) => readTrackForAnalysis(id));
  ipcMain.handle("analysis:complete", (_event, id, result) => completeTrackAnalysis(id, result));
  ipcMain.handle("analysis:failed", (_event, id) => failTrackAnalysis(id));
  ipcMain.handle("analysis:retry-track", (_event, id) => {
    const result = database.prepare("UPDATE tracks SET analysis_status = 'pending', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND missing = 0 AND analysis_status = 'failed'").run(id);
    if (result.changes) notifyLibraryChanged();
    return result.changes > 0;
  });
  ipcMain.handle("analysis:retry-failed", () => {
    const result = database.prepare("UPDATE tracks SET analysis_status = 'pending', updated_at = CURRENT_TIMESTAMP WHERE missing = 0 AND analysis_status = 'failed'").run();
    if (result.changes) notifyLibraryChanged();
    return result.changes;
  });
  createWindow();
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
let closing = false;
app.on("before-quit", event => {
  if (closing) return;
  event.preventDefault(); closing = true;
  void Promise.resolve(library?.close()).catch(error => console.error("Library shutdown failed", error)).finally(() => { database?.close(); app.quit(); });
});
