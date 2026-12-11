export interface Snapshot {
  version: string;
  date: string;
  games: Map<number, {
    id: number;
    title: string;
    main: number;
    extras: number;
    completionist: number;
  }>;
}

export function compareVersions(left: string, right: string): number;
export function downloadSnapshot(currentVersion?: string, readBytes?: (path: string) => Promise<Uint8Array>): Promise<Snapshot | null>;
