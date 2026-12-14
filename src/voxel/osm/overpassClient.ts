import type { OverpassResponse, VoxelMapData } from './types';

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

const CACHE_PREFIX = 'voxel_osm_cache_v1:';

function buildCacheKey(lat: number, lon: number, radiusMeters: number): string {
  return `${CACHE_PREFIX}${lat.toFixed(4)},${lon.toFixed(4)},${Math.round(radiusMeters)}`;
}

function readCache(key: string): OverpassResponse | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as OverpassResponse;
    if (Array.isArray(parsed.elements)) return parsed;
    return null;
  } catch {
    return null;
  }
}

function writeCache(key: string, data: OverpassResponse): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(data));
  } catch {
    // Ignore quota or private mode storage errors
  }
}

function computeBoundingBox(lat: number, lon: number, radiusMeters: number) {
  const latDelta = radiusMeters / 111320;
  const lonDelta = radiusMeters / (111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  return {
    south: lat - latDelta,
    west: lon - lonDelta,
    north: lat + latDelta,
    east: lon + lonDelta,
  };
}

function buildOverpassQuery(lat: number, lon: number, radiusMeters: number): string {
  const { south, west, north, east } = computeBoundingBox(lat, lon, radiusMeters);
  const bbox = `${south.toFixed(6)},${west.toFixed(6)},${north.toFixed(6)},${east.toFixed(6)}`;
  return `
[out:json][timeout:18];
(
  way["building"](${bbox});
  way["highway"](${bbox});
  way["natural"="water"](${bbox});
  way["waterway"](${bbox});
  way["leisure"="park"](${bbox});
  way["landuse"="grass"](${bbox});
  node["natural"="tree"](${bbox});
);
(._;>;);
out body;
`.trim();
}

export async function fetchOsmData(
  lat: number,
  lon: number,
  radiusMeters: number
): Promise<OverpassResponse> {
  const cacheKey = buildCacheKey(lat, lon, radiusMeters);
  const cached = readCache(cacheKey);
  if (cached) return cached;

  const query = buildOverpassQuery(lat, lon, radiusMeters);
  let lastError: Error | null = null;

  for (const endpoint of OVERPASS_ENDPOINTS) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 16000);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
      });
      window.clearTimeout(timer);

      if (!res.ok) {
        throw new Error(`Overpass API HTTP ${res.status}`);
      }

      const data = (await res.json()) as OverpassResponse;
      if (!data || !Array.isArray(data.elements)) {
        throw new Error('Overpass API 回傳格式無效');
      }

      writeCache(cacheKey, data);
      return data;
    } catch (err) {
      window.clearTimeout(timer);
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw lastError ?? new Error('無法連線至 Overpass API');
}

export async function loadStaticVoxelMap(url: string): Promise<VoxelMapData> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`無法載入靜態地圖 (${res.status})`);
  }
  return (await res.json()) as VoxelMapData;
}
