import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

export interface LoadedTile {
  z: number;
  x: number;
  y: number;
  tile: VectorTile;
}

/** OpenMapTiles native maximum zoom: highest detail for building footprints. */
const TILE_ZOOM = 14;
const OPENFREEMAP_TILEJSON = 'https://tiles.openfreemap.org/planet';
const VERSATILES_TEMPLATE = 'https://tiles.versatiles.org/tiles/osm/{z}/{x}/{y}';
const FETCH_TIMEOUT_MS = 12000;

let openFreeMapTemplate: Promise<string> | null = null;
const tileCache = new Map<string, Promise<VectorTile>>();

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function lonToTileX(lon: number, z: number): number {
  return Math.floor(((lon + 180) / 360) * 2 ** z);
}

function latToTileY(lat: number, z: number): number {
  const rad = (lat * Math.PI) / 180;
  const merc = Math.log(Math.tan(rad) + 1 / Math.cos(rad));
  return Math.floor(((1 - merc / Math.PI) / 2) * 2 ** z);
}

function fillTemplate(template: string, z: number, x: number, y: number): string {
  return template
    .replace('{z}', String(z))
    .replace('{x}', String(x))
    .replace('{y}', String(y));
}

async function fetchBytes(url: string): Promise<ArrayBuffer> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.arrayBuffer();
  } finally {
    window.clearTimeout(timer);
  }
}

/** Some hosts serve gzip-compressed tiles without a Content-Encoding header; detect and inflate them. */
async function gunzipIfNeeded(buf: ArrayBuffer): Promise<ArrayBuffer> {
  const bytes = new Uint8Array(buf);
  if (bytes.length < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
    return buf;
  }
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('瀏覽器不支援 gzip 解壓');
  }
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return await new Response(stream).arrayBuffer();
}

/** Reads the current tile URL template from OpenFreeMap's TileJSON, cached for the session. */
function getOpenFreeMapTemplate(): Promise<string> {
  if (!openFreeMapTemplate) {
    openFreeMapTemplate = fetchBytes(OPENFREEMAP_TILEJSON)
      .then((buf) => {
        const json = JSON.parse(new TextDecoder().decode(buf)) as { tiles?: string[] };
        const template = json.tiles?.[0];
        if (!template) {
          throw new Error('TileJSON 缺少 tiles 欄位');
        }
        return template;
      })
      .catch((err: unknown) => {
        openFreeMapTemplate = null;
        throw err;
      });
  }
  return openFreeMapTemplate;
}

async function downloadTileBytes(z: number, x: number, y: number): Promise<ArrayBuffer> {
  const errors: string[] = [];

  try {
    const template = await getOpenFreeMapTemplate();
    const buf = await fetchBytes(fillTemplate(template, z, x, y));
    return await gunzipIfNeeded(buf);
  } catch (err) {
    errors.push(`OpenFreeMap: ${errorMessage(err)}`);
  }

  try {
    const buf = await fetchBytes(fillTemplate(VERSATILES_TEMPLATE, z, x, y));
    return await gunzipIfNeeded(buf);
  } catch (err) {
    errors.push(`VersaTiles: ${errorMessage(err)}`);
  }

  throw new Error(`向量圖磚下載失敗（${errors.join('；')}）`);
}

function loadTile(z: number, x: number, y: number): Promise<VectorTile> {
  const key = `${z}/${x}/${y}`;
  let pending = tileCache.get(key);
  if (!pending) {
    pending = downloadTileBytes(z, x, y).then((buf) => new VectorTile(new PbfReader(new Uint8Array(buf))));
    // Drop failed requests so a later retry can succeed
    pending.catch(() => tileCache.delete(key));
    tileCache.set(key, pending);
  }
  return pending;
}

/** Downloads and decodes all z=14 vector tiles covering a circular area around (lat, lon). */
export async function fetchVectorTilesForArea(
  lat: number,
  lon: number,
  radiusMeters: number
): Promise<LoadedTile[]> {
  const z = TILE_ZOOM;
  const latDelta = radiusMeters / 111320;
  const lonDelta = radiusMeters / (111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));

  const minX = lonToTileX(lon - lonDelta, z);
  const maxX = lonToTileX(lon + lonDelta, z);
  const minY = latToTileY(lat + latDelta, z);
  const maxY = latToTileY(lat - latDelta, z);

  const coords: Array<{ x: number; y: number }> = [];
  for (let x = minX; x <= maxX; x++) {
    for (let y = minY; y <= maxY; y++) {
      coords.push({ x, y });
    }
  }

  return Promise.all(
    coords.map(async ({ x, y }) => ({
      z,
      x,
      y,
      tile: await loadTile(z, x, y),
    }))
  );
}
