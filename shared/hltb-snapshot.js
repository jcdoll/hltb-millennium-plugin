const channel = new URL('https://devln737.github.io/hltb-for-steam-unofficial/data/v2/');
const publicKey = {
  kty: 'EC',
  crv: 'P-256',
  x: 'Cna5Y2StFag996HThLBW7gZdc0drcBbgGZ1GqXWkZEI',
  y: 'Drkqhr-hTTjiDKpYZJ0mzy1iIepi9-Lf4v6w8zsOjK4',
};

async function download(path, cache = 'default') {
  const url = new URL(path, channel);
  const response = await fetch(url, { cache, signal: AbortSignal.timeout(20000), redirect: 'error' });
  if (!response.ok) throw new Error('Snapshot download failed: ' + response.status + ' ' + url);
  return new Uint8Array(await response.arrayBuffer());
}

const decoder = new TextDecoder('utf-8', { fatal: true });

async function checkHash(bytes, expected) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('') !== expected) {
    throw new Error('Snapshot checksum mismatch');
  }
}

async function openBucket(pack, entry, magic) {
  const compressed = pack.subarray(entry.offset, entry.offset + entry.compressedBytes);
  const reader = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const bytes = new Uint8Array(entry.uncompressedBytes);
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.length > bytes.length) throw new Error('Oversized snapshot bucket');
      bytes.set(value, length);
      length += value.length;
    }
  } finally {
    await reader.cancel();
  }
  if (length !== bytes.length) throw new Error('Truncated snapshot bucket');
  await checkHash(bytes, entry.uncompressedSha256);
  if (decoder.decode(bytes.subarray(0, 4)) !== magic) throw new Error('Invalid snapshot bucket');
  let offset = 4;
  return {
    integer() {
      let value = 0;
      for (let shift = 0; shift < 35 && offset < bytes.length; shift += 7) {
        const byte = bytes[offset++];
        value += (byte & 127) * 2 ** shift;
        if (byte < 128 && value <= 0xffffffff) return value;
      }
      throw new Error('Invalid snapshot integer');
    },
    suffix(length) {
      if (offset + length > bytes.length) throw new Error('Truncated snapshot title');
      const value = bytes.subarray(offset, offset + length);
      offset += length;
      return value;
    },
    finished() {
      return offset === bytes.length;
    },
  };
}

async function readTitles(pack, entries) {
  const titles = new Map();
  for (const entry of entries) {
    const reader = await openBucket(pack, entry, 'HT7T');
    const count = reader.integer();
    const rows = [];
    let title = new Uint8Array();
    for (let index = 0; index < count; index++) {
      const prefix = reader.integer();
      const suffixLength = reader.integer();
      if (prefix > title.length) throw new Error('Invalid snapshot title prefix');
      const nextTitle = new Uint8Array(prefix + suffixLength);
      nextTitle.set(title.subarray(0, prefix));
      nextTitle.set(reader.suffix(suffixLength), prefix);
      title = nextTitle;
      const game = {
        title: decoder.decode(title),
        id: reader.integer(),
        main: reader.integer(),
        extras: reader.integer(),
        completionist: reader.integer(),
      };
      // The update date and three change-history values are not needed for lookup.
      for (let field = 0; field < 4; field++) reader.integer();
      rows.push(game);
    }
    if (!reader.finished()) throw new Error('Unexpected snapshot title data');
    titles.set(Number.parseInt(entry.name, 16), rows);
  }
  return titles;
}

async function readSteamGames(pack, entries, titles) {
  const games = new Map();
  for (const entry of entries) {
    const reader = await openBucket(pack, entry, 'HT7S');
    const count = reader.integer();
    let appId = 0;
    for (let index = 0; index < count; index++) {
      const delta = reader.integer();
      appId += delta;
      const location = reader.integer();
      const game = titles.get(location >>> 16)?.[location & 0xffff];
      if (!delta || appId > 0xffffffff || !game?.id || games.has(appId)) {
        throw new Error('Invalid Steam mapping in snapshot');
      }
      games.set(appId, game);
    }
    if (!reader.finished()) throw new Error('Unexpected snapshot Steam data');
  }
  return games;
}

function isSnapshotVersion(value) {
  return typeof value === 'string' && /^\d{4}\.\d{2}\.\d{2}\.\d{1,12}$/.test(value);
}

export function compareVersions(left, right) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
}

export async function downloadSnapshot(currentVersion, readBytes = download) {
  const [pointerBytes, signatureBytes] = await Promise.all([
    readBytes('stable.json', 'no-cache'),
    readBytes('stable.sig', 'no-cache'),
  ]);
  const encodedSignature = decoder.decode(signatureBytes).trim();
  if (!/^[A-Za-z0-9+/]{86}==$/.test(encodedSignature)) throw new Error('Invalid HLTB snapshot signature encoding');
  const signature = Uint8Array.from(atob(encodedSignature), char => char.charCodeAt(0));
  const key = await crypto.subtle.importKey('jwk', publicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature, pointerBytes)) {
    throw new Error('Invalid HLTB snapshot signature');
  }
  const pointer = JSON.parse(decoder.decode(pointerBytes));
  if (pointer.schema !== 1 || !isSnapshotVersion(pointer.snapshotVersion) || !/^versions\/\d{4}\.\d{2}\.\d{2}\.\d+\/manifest\.json$/.test(pointer.manifestPath)) {
    throw new Error('Unsupported snapshot pointer');
  }
  if (currentVersion && compareVersions(pointer.snapshotVersion, currentVersion) <= 0) return null;
  const manifestBytes = await readBytes(pointer.manifestPath);
  await checkHash(manifestBytes, pointer.manifestSha256);
  const manifest = JSON.parse(decoder.decode(manifestBytes));
  if (manifest.schema !== 7 || manifest.format !== 'front-coded-uleb128-delta-v3'
    || manifest.snapshotVersion !== pointer.snapshotVersion || manifest.pack?.path !== 'snapshot.pack'
    || !/^\d{4}-\d{2}-\d{2}$/.test(manifest.sourceUpdatedAt)) {
    throw new Error('Unsupported HLTB snapshot format');
  }
  const packagePath = pointer.manifestPath.replace(/manifest\.json$/, manifest.pack.path);
  const pack = await readBytes(packagePath);
  await checkHash(pack, manifest.pack.sha256);
  const titles = await readTitles(pack, manifest.entries.filter(entry => entry.kind === 'title'));
  const games = await readSteamGames(pack, manifest.entries.filter(entry => entry.kind === 'steam'), titles);
  if (!games.size || games.size !== manifest.steamMappingCount) {
    throw new Error('Unexpected Steam mapping count');
  }

  return { version: manifest.snapshotVersion, date: manifest.sourceUpdatedAt, games };
}
