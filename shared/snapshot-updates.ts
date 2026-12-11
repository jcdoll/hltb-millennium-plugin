import { compareVersions, downloadSnapshot, type Snapshot } from './hltb-snapshot.js';

const CHECK_INTERVAL = 24 * 60 * 60 * 1000;
const CHECK_KEY = 'hltb-for-millennium.snapshotCheckedAt';
const SUCCESS_KEY = 'hltb-for-millennium.snapshotCheckedSuccessfullyAt';
const RETRY_INTERVAL = 5 * 60 * 1000;
let pending: Promise<Snapshot | null> | undefined;
let nextCheck = 0;

function openStorage(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('hltb-for-millennium.snapshot', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('snapshots');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function readSnapshot(db: IDBDatabase): Promise<Snapshot | undefined> {
  return new Promise((resolve, reject) => {
    const request = db.transaction('snapshots').objectStore('snapshots').get('current');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function saveSnapshot(db: IDBDatabase, snapshot: Snapshot): Promise<Snapshot> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('snapshots', 'readwrite');
    const store = transaction.objectStore('snapshots');
    const read = store.get('current');
    let latest = snapshot;
    read.onsuccess = () => {
      const current: Snapshot | undefined = read.result;
      if (current && compareVersions(current.version, snapshot.version) >= 0) latest = current;
      else store.put(snapshot, 'current');
    };
    transaction.oncomplete = () => resolve(latest);
    transaction.onabort = () => reject(transaction.error);
  });
}

type Download = (options: { path: string }) => Promise<string>;

async function checkForSnapshot(download: Download, bundledVersion?: string): Promise<Snapshot | null> {
  const db = await openStorage();
  try {
    const saved = await readSnapshot(db);
    const savedIsNewer = saved && (!bundledVersion || compareVersions(saved.version, bundledVersion) > 0);
    const cached = savedIsNewer ? saved : null;
    const now = Date.now();
    const lastCheck = Number(localStorage.getItem(SUCCESS_KEY));
    if (lastCheck <= now && now - lastCheck < CHECK_INTERVAL) return cached;

    localStorage.setItem(CHECK_KEY, String(now));
    try {
      const update = await downloadSnapshot(cached?.version ?? bundledVersion, async path => {
        const response = await download({ path });
        if (!response) throw new Error('Snapshot download failed: ' + path);
        const { hex } = JSON.parse(response);
        if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
          throw new Error('Invalid snapshot response: ' + path);
        }
        const bytes = new Uint8Array(hex.length / 2);
        for (let offset = 0; offset < bytes.length; offset++) {
          bytes[offset] = Number.parseInt(hex.slice(offset * 2, offset * 2 + 2), 16);
        }
        return bytes;
      });
      const snapshot = update ? await saveSnapshot(db, update) : cached;
      localStorage.setItem(SUCCESS_KEY, String(now));
      return snapshot;
    } catch (error) {
      nextCheck = Date.now() + RETRY_INTERVAL;
      console.warn('[HLTB] Snapshot update failed:', describeError(error));
      return cached;
    }
  } finally {
    db.close();
  }
}

function describeError(error: unknown): string {
  if (error instanceof Error || error instanceof DOMException) return error.name + ': ' + error.message;
  return String(error);
}

function toHours(minutes: number): number | undefined {
  return minutes > 0 ? Math.round(minutes / 6) / 10 : undefined;
}

export async function fetchSnapshotGame(download: Download, appId: number, bundled?: {
  snapshot_version?: string;
  snapshot_date?: string;
  game_id?: number;
} | null, manualId?: number) {
  const now = Date.now();
  if (!pending || now >= nextCheck) {
    nextCheck = now + CHECK_INTERVAL;
    pending = checkForSnapshot(download, bundled?.snapshot_version).catch(error => {
      nextCheck = Date.now() + RETRY_INTERVAL;
      console.warn('[HLTB] Snapshot storage unavailable:', describeError(error));
      return null;
    });
  }

  const snapshot = await pending;
  if (!snapshot) return null;
  if (bundled?.snapshot_version && compareVersions(snapshot.version, bundled.snapshot_version) <= 0) return null;
  if (bundled?.snapshot_date && snapshot.date < bundled.snapshot_date) return null;

  const game = snapshot.games.get(appId);
  if (!game || (manualId !== undefined && game.id !== manualId) || (!game.main && !game.extras && !game.completionist)) return null;
  return {
    searched_name: game.title,
    game_name: game.title,
    game_id: game.id,
    snapshot_date: snapshot.date,
    snapshot_version: snapshot.version,
    comp_main: toHours(game.main),
    comp_plus: toHours(game.extras),
    comp_100: toHours(game.completionist),
  };
}
