import { fetchSnapshotGame } from '../shared/snapshot-updates';
import { callable } from '@steambrew/webkit';

// Also defined in frontend/types.ts (separate build target, can't share code)
export interface HltbGameResult {
  searched_name: string;
  game_id?: number;
  game_name?: string;
  snapshot_date?: string;
  snapshot_version?: string;
  comp_main?: number | null;
  comp_plus?: number | null;
  comp_100?: number | null;
}

// Also defined in frontend/services/hltbApi.ts (separate build target, can't share code)
interface BackendResponse {
  success: boolean;
  error?: string;
  manualId?: number;
  data?: HltbGameResult;
  fromCache?: boolean;
  isStale?: boolean;
}

const GetHltbData = callable<[{ app_id: number; fallback_name?: string; force_refresh?: boolean }], string>('GetHltbData');
const DownloadHltbSnapshot = callable<[{ path: string }], string>('DownloadHltbSnapshot');

export interface FetchResult {
  data: HltbGameResult | null;
  refreshPromise: Promise<HltbGameResult | null> | null;
}

export async function fetchHltbData(appId: number, fallbackName?: string): Promise<FetchResult> {
  try {
    const resultJson = await GetHltbData({ app_id: appId, fallback_name: fallbackName });
    if (!resultJson) return { data: null, refreshPromise: null };

    const result: BackendResponse = JSON.parse(resultJson);
    if (!result.success || !result.data) {
      return { data: null, refreshPromise: fetchSnapshotGame(DownloadHltbSnapshot, appId, null, result.manualId) };
    }

    // Background refresh for stale data or misses (same pattern as library)
    const isMiss = result.data && !result.data.game_id;
    if (result.fromCache && (result.isStale || isMiss)) {
      const refreshPromise = GetHltbData({ app_id: appId, fallback_name: fallbackName, force_refresh: true })
        .then(async (json) => {
          if (!json) return null;
          const response: BackendResponse = JSON.parse(json);
          const refreshed = response.success ? response.data ?? null : null;
          if (refreshed?.snapshot_date || (!refreshed && isMiss)) {
            return await fetchSnapshotGame(DownloadHltbSnapshot, appId, refreshed, response.manualId) ?? refreshed;
          }
          return refreshed;
        })
        .catch(() => null);
      return { data: result.data, refreshPromise };
    }

    const refreshPromise = result.data.snapshot_date ? fetchSnapshotGame(DownloadHltbSnapshot, appId, result.data, result.manualId) : null;
    return { data: result.data, refreshPromise };
  } catch (e) {
    console.error('[HLTB] Backend call failed:', e);
    return { data: null, refreshPromise: null };
  }
}
