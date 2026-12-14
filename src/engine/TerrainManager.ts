import RAPIER from '@dimforge/rapier2d-compat';
import { Container, Graphics } from 'pixi.js';
import { fbm1D, noise1D, WORLD_SEED } from './SeededNoise';

export type BiomeId = 'plains' | 'canyon' | 'volcano';

export interface BiomeMeta {
  id: BiomeId;
  label: string;
  topColor: number;
  fillColor: number;
  liquidColor: number | null;
  cssBadge: string;
}

export const BIOME_META: Record<BiomeId, BiomeMeta> = {
  plains: {
    id: 'plains',
    label: '新手平原',
    topColor: 0x22c55e,
    fillColor: 0x3f2e21,
    liquidColor: 0x38bdf8,
    cssBadge: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  },
  canyon: {
    id: 'canyon',
    label: '狂風峽谷',
    topColor: 0xd97706,
    fillColor: 0x451a03,
    liquidColor: null,
    cssBadge: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  },
  volcano: {
    id: 'volcano',
    label: '火山岩漿區',
    topColor: 0xef4444,
    fillColor: 0x1c1917,
    liquidColor: 0xf97316,
    cssBadge: 'bg-red-500/20 text-red-300 border-red-500/40',
  },
};

export function getBiomeAtX(x: number): BiomeId {
  if (x < 5000) return 'plains';
  if (x < 15000) return 'canyon';
  return 'volcano';
}

const CHUNK_WIDTH = 800;
const SAMPLE_STEP = 40;
const CHUNK_BUFFER_LEFT = 2;
const CHUNK_BUFFER_RIGHT = 3;

interface TerrainChunk {
  index: number;
  body: RAPIER.RigidBody;
  graphics: Graphics;
}

/**
 * Deterministic terrain surface Y coordinate (in pixels, larger Y = lower on screen)
 * given world X and viewport height.
 */
export function sampleTerrainY(x: number, screenHeight: number): number {
  const baseGroundY = screenHeight - 95;
  const clampedX = Math.max(0, x);
  const biome = getBiomeAtX(clampedX);

  if (biome === 'plains') {
    const hills = fbm1D(clampedX * 0.0014, 3, 2.0, 0.5, WORLD_SEED) * 55;
    // Occasional gentle stream dips
    const streamWave = noise1D(clampedX * 0.0022, WORLD_SEED + 77);
    const streamDip = streamWave > 0.52 ? (streamWave - 0.52) * 180 : 0;
    return baseGroundY + hills + streamDip;
  }

  if (biome === 'canyon') {
    const ridge = fbm1D(clampedX * 0.0018, 4, 2.1, 0.5, WORLD_SEED + 200) * 85;
    // Periodic deeper chasms requiring truss bridges
    const chasmWave = noise1D(clampedX * 0.0016, WORLD_SEED + 333);
    const chasmDip = chasmWave > 0.35 ? Math.pow(chasmWave - 0.35, 1.35) * 420 : 0;
    return baseGroundY - 25 + ridge + chasmDip;
  }

  // Volcano biome (x >= 15000)
  const jagged = fbm1D(clampedX * 0.0028, 4, 2.2, 0.55, WORLD_SEED + 500) * 105;
  const calderaWave = noise1D(clampedX * 0.0019, WORLD_SEED + 666);
  const lavaDip = calderaWave > 0.38 ? (calderaWave - 0.38) * 320 : 0;
  return baseGroundY - 15 + jagged + lavaDip;
}

export class TerrainManager {
  private world: RAPIER.World;
  private container: Container;
  private pixelsPerMeter: number;
  private screenHeight: number;
  private chunks = new Map<number, TerrainChunk>();

  constructor(
    world: RAPIER.World,
    container: Container,
    pixelsPerMeter: number,
    screenHeight: number
  ) {
    this.world = world;
    this.container = container;
    this.pixelsPerMeter = pixelsPerMeter;
    this.screenHeight = screenHeight;
  }

  public setScreenHeight(height: number): void {
    if (Math.abs(height - this.screenHeight) < 2) return;
    this.screenHeight = height;
    this.clear();
  }

  public update(cameraX: number, screenWidth: number): void {
    const minChunk = Math.max(0, Math.floor(cameraX / CHUNK_WIDTH) - CHUNK_BUFFER_LEFT);
    const maxChunk = Math.floor((cameraX + screenWidth) / CHUNK_WIDTH) + CHUNK_BUFFER_RIGHT;

    // Unload out-of-range chunks
    for (const [idx, chunk] of this.chunks.entries()) {
      if (idx < minChunk || idx > maxChunk) {
        this.world.removeRigidBody(chunk.body);
        this.container.removeChild(chunk.graphics);
        chunk.graphics.destroy();
        this.chunks.delete(idx);
      }
    }

    // Load missing chunks
    for (let idx = minChunk; idx <= maxChunk; idx++) {
      if (!this.chunks.has(idx)) {
        this.createChunk(idx);
      }
    }
  }

  private createChunk(index: number): void {
    const startX = index * CHUNK_WIDTH;
    const steps = Math.ceil(CHUNK_WIDTH / SAMPLE_STEP);
    const points: { x: number; y: number }[] = [];

    for (let i = 0; i <= steps; i++) {
      const x = startX + i * SAMPLE_STEP;
      const y = sampleTerrainY(x, this.screenHeight);
      points.push({ x, y });
    }

    // Create Rapier2D fixed polyline collider for the chunk surface
    const vertices = new Float32Array(points.length * 2);
    for (let i = 0; i < points.length; i++) {
      vertices[i * 2] = points[i].x / this.pixelsPerMeter;
      vertices[i * 2 + 1] = points[i].y / this.pixelsPerMeter;
    }

    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    const colliderDesc = RAPIER.ColliderDesc.polyline(vertices)
      .setFriction(0.85)
      .setRestitution(0.05);
    this.world.createCollider(colliderDesc, body);

    // Render chunk with biome styling
    const midX = startX + CHUNK_WIDTH * 0.5;
    const biome = BIOME_META[getBiomeAtX(midX)];
    const bottomY = this.screenHeight + 350;

    const g = new Graphics();

    // Optional stream water or lava pool in low dips
    if (biome.liquidColor !== null) {
      const liquidY =
        biome.id === 'volcano' ? this.screenHeight - 36 : this.screenHeight - 48;
      g.rect(startX, liquidY, CHUNK_WIDTH, bottomY - liquidY).fill({
        color: biome.liquidColor,
        alpha: biome.id === 'volcano' ? 0.85 : 0.55,
      });
    }

    // Terrain fill polygon
    const fillPoly: number[] = [];
    for (const p of points) {
      fillPoly.push(p.x, p.y);
    }
    fillPoly.push(startX + CHUNK_WIDTH, bottomY, startX, bottomY);

    g.poly(fillPoly, true).fill({ color: biome.fillColor });

    // Top crust stroke
    g.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      g.lineTo(points[i].x, points[i].y);
    }
    g.stroke({ color: biome.topColor, width: 5, cap: 'round', join: 'round' });

    this.container.addChild(g);
    this.chunks.set(index, { index, body, graphics: g });
  }

  public getChunkBodyAtX(worldX: number): RAPIER.RigidBody | null {
    const idx = Math.max(0, Math.floor(worldX / CHUNK_WIDTH));
    return this.chunks.get(idx)?.body ?? null;
  }

  public clear(): void {
    for (const chunk of this.chunks.values()) {
      this.world.removeRigidBody(chunk.body);
      this.container.removeChild(chunk.graphics);
      chunk.graphics.destroy();
    }
    this.chunks.clear();
  }
}
