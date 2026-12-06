// Automatic backup to a folder on the user's computer (File System Access API: Chrome / Edge / Opera on desktop).
// Each document is written as its own project file "<title> (<id>).sspz" after it changes, so the folder always holds
// an up-to-date copy that can be opened with "Open project" or restored on another device.
import * as db from './database.js';
import { buildBackup } from './storage.js';
import { listDocs } from './project.js';
import { bus, debounce, safeName } from './util.js';

const KEY_DIR = 'autoBackupDir';
const KEY_MAP = 'autoBackupMap'; // docId -> { file, updatedAt }
const KEY_STATUS = 'autoBackupStatus';

export const autoBackupSupported = () => typeof window.showDirectoryPicker === 'function';

let running = null;

export async function getFolder() { try { return await db.kvGet(KEY_DIR); } catch (_) { return null; } }
export async function getStatus() { return (await db.kvGet(KEY_STATUS)) || { lastRunAt: 0, files: 0, error: null }; }

/** 'granted' | 'prompt' | 'denied' | 'none' */
export async function folderPermission(handle, request = false) {
  if (!handle) return 'none';
  try {
    const opts = { mode: 'readwrite' };
    if (typeof handle.queryPermission !== 'function') return 'granted'; // e.g. origin-private folders
    let s = await handle.queryPermission(opts);
    if (s !== 'granted' && request) s = await handle.requestPermission(opts);
    return s;
  } catch (_) { return 'denied'; }
}

/** Asks the user for a folder (must run from a click). Returns the handle or null if cancelled. */
export async function chooseFolder() {
  let handle;
  try { handle = await window.showDirectoryPicker({ id: 'ssp-backup', mode: 'readwrite', startIn: 'documents' }); }
  catch (e) { if (e && e.name === 'AbortError') return null; throw e; }
  await useFolder(handle);
  return handle;
}

/** Stores a folder handle (also used by tests with an origin-private folder) and starts from a clean file map. */
export async function useFolder(handle) {
  await db.kvSet(KEY_DIR, handle);
  await db.kvSet(KEY_MAP, {});
}

export async function forgetFolder() { await db.kvSet(KEY_DIR, null); await db.kvSet(KEY_MAP, {}); }

const fileName = (d) => `${safeName(d.title, 'document').slice(0, 80)} (${d.id.slice(-6)}).sspz`;

/**
 * Writes every document that changed since its last backup. Returns { written, files, skipped }.
 * Never deletes a backup of a document that was trashed or deleted: the folder is a safety copy.
 */
export async function runBackup({ all = false, onProgress } = {}) {
  if (running) return running;
  running = (async () => {
    const dir = await getFolder();
    if (!dir) return { written: 0, files: 0, skipped: 'nofolder' };
    if ((await folderPermission(dir)) !== 'granted') return { written: 0, files: 0, skipped: 'permission' };
    const map = (await db.kvGet(KEY_MAP)) || {};
    const docs = (await listDocs()).filter((d) => !d.deleted && (d.pageIds || []).length);
    const todo = docs.filter((d) => all || !map[d.id] || map[d.id].updatedAt !== d.updatedAt || map[d.id].file !== fileName(d));
    let written = 0;
    try {
      for (const d of todo) {
        const blob = await buildBackup([d.id], { includeSettings: false });
        const name = fileName(d);
        const fh = await dir.getFileHandle(name, { create: true });
        const w = await fh.createWritable();
        await w.write(blob); await w.close();
        // the title changed: remove the file written under the old name
        if (map[d.id] && map[d.id].file !== name) { try { await dir.removeEntry(map[d.id].file); } catch (_) { /* already gone */ } }
        map[d.id] = { file: name, updatedAt: d.updatedAt };
        await db.kvSet(KEY_MAP, map);
        written++;
        onProgress && onProgress(written / todo.length);
      }
      const status = { lastRunAt: Date.now(), files: Object.keys(map).length, error: null, folder: dir.name };
      await db.kvSet(KEY_STATUS, status);
      if (written) await db.kvSet('lastBackupAt', status.lastRunAt);
      bus.emit('autobackup', status);
      return { written, files: status.files };
    } catch (e) {
      const status = { ...(await getStatus()), error: e.message || String(e), lastErrorAt: Date.now() };
      await db.kvSet(KEY_STATUS, status);
      bus.emit('autobackup', status);
      throw e;
    }
  })();
  try { return await running; } finally { running = null; }
}

/** Starts watching for saves. isEnabled() is read each time so the setting can change at runtime. */
export function initAutoBackup(isEnabled) {
  const later = debounce(() => { if (isEnabled()) runBackup().catch((e) => console.warn('auto-backup failed', e)); }, 15000);
  bus.on('doc-saved', later);
  bus.on('docs-changed', later);
  // flush when the tab is hidden or closed, so the latest edits are on disk
  document.addEventListener('visibilitychange', () => { if (document.hidden && isEnabled()) runBackup().catch(() => {}); });
}
