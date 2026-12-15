import * as THREE from 'three';
import { AttackSystem } from './AttackSystem';
import { FirstPersonHand } from './FirstPersonHand';
import { fetchVectorTilesForArea } from './osm/vectorTileClient';
import {
  chunkBoundsToLatLon,
  convertVectorTilesToVoxelMap,
  rasterizeVectorTilesChunk,
} from './osm/vectorTileToVoxel';
import type { OsmPresetLocation } from './osm/types';
import { useVoxelStore, type VoxelAttackType } from './useVoxelStore';
import { VoxelPhysics } from './voxelPhysics';
import { CHUNK_SIZE, VoxelTerrain } from './VoxelTerrain';

const LOAD_RADIUS = 4;
const UNLOAD_RADIUS = 6;
const MAX_CHUNKS_PER_FRAME = 2;

type MapStreamMode =
  | { type: 'procedural' }
  | { type: 'vector'; originLat: number; originLon: number; metersPerVoxel: number };

export interface VoxelDebugSnapshot {
  isReady: boolean;
  voxelCount: number;
  selectedAttack: VoxelAttackType;
  playerPos: { x: number; y: number; z: number };
  debrisCount: number;
  fps: number;
}

declare global {
  interface Window {
    __VOXEL_DEBUG__?: {
      getSnapshot: () => VoxelDebugSnapshot;
      castCurrentAttack: () => void;
      resetTerrain: () => void;
    };
  }
}

export class VoxelWorld {
  private container: HTMLElement;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private terrain: VoxelTerrain;
  private physics: VoxelPhysics;
  private hand: FirstPersonHand;
  private attackSystem: AttackSystem;

  private rafId = 0;
  private lastTime = 0;
  private fpsAccum = 0;
  private fpsFrames = 0;
  private currentFps = 60;
  private destroyed = false;

  // Player first-person state
  private playerPos = new THREE.Vector3(0, 6, 7);
  private playerVelY = 0;
  private yaw = 0; // looking toward -Z (the front tree at 0, y, 0)
  private pitch = -0.12;
  private isGrounded = false;
  private readonly eyeHeight = 1.65;

  // Input state
  private keys = new Set<string>();
  private touchMoveForward = 0; // -1..1
  private touchMoveRight = 0; // -1..1
  private activePointerId: number | null = null;
  private pointerStartX = 0;
  private pointerStartY = 0;
  private pointerLastX = 0;
  private pointerLastY = 0;
  private pointerDragged = false;
  private pointerInAttackMode = false;
  private swipeHitClose = false;
  private lastSwipeCutTime = 0;
  private swipePoints: Array<{ x: number; y: number }> = [];
  private swipeStrokeId = 0;

  private unsubscribeStore: (() => void) | null = null;

  // Dynamic chunk streaming state
  private mapMode: MapStreamMode = { type: 'procedural' };
  private mapGenerationId = 0;
  private chunkQueue: Array<{ cx: number; cz: number }> = [];
  private queuedChunkKeys = new Set<string>();
  private loadingChunks = new Set<string>();
  private lastPlayerChunkKey = '';

  /** Async because the Rapier3D WASM module must be initialised before physics can run. */
  public static async create(container: HTMLElement): Promise<VoxelWorld> {
    const terrain = new VoxelTerrain();
    const physics = await VoxelPhysics.create(terrain);
    return new VoxelWorld(container, terrain, physics);
  }

  private constructor(container: HTMLElement, terrain: VoxelTerrain, physics: VoxelPhysics) {
    this.container = container;
    this.terrain = terrain;
    this.physics = physics;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x87ceeb);
    this.scene.fog = new THREE.Fog(0x87ceeb, 26, 60);

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;
    this.camera = new THREE.PerspectiveCamera(70, width / height, 0.1, 100);
    this.scene.add(this.camera);

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.touchAction = 'none';
    container.appendChild(this.renderer.domElement);

    // Lighting
    const hemi = new THREE.HemisphereLight(0xdff4ff, 0x4b5d44, 0.95);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff7e6, 0.9);
    sun.position.set(18, 30, 14);
    this.scene.add(sun);

    // Subsystems
    this.scene.add(this.terrain.group);
    this.scene.add(this.physics.group);

    this.hand = new FirstPersonHand();
    this.camera.add(this.hand.root);

    this.attackSystem = new AttackSystem(this.terrain, this.physics);
    this.scene.add(this.attackSystem.group);

    // Place player on surface at spawn
    this.resetPlayerPosition();

    // Sync initial attack type & material style with store
    const initialState = useVoxelStore.getState();
    this.hand.setAttackType(initialState.selectedAttack);
    this.terrain.setMaterialStyle(initialState.materialStyle);
    this.unsubscribeStore = useVoxelStore.subscribe((state, prev) => {
      if (state.selectedAttack !== prev.selectedAttack) {
        this.hand.setAttackType(state.selectedAttack);
      }
      if (state.materialStyle !== prev.materialStyle) {
        this.terrain.setMaterialStyle(state.materialStyle);
      }
    });

    this.bindEvents();

    useVoxelStore.getState().setStats(this.terrain.getVoxelCount(), 60);
    useVoxelStore.getState().setIsReady(true);

    window.__VOXEL_DEBUG__ = {
      getSnapshot: () => this.getDebugSnapshot(),
      castCurrentAttack: () => this.castCurrentAttack(),
      resetTerrain: () => this.resetTerrain(),
    };

    this.lastTime = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  private resetPlayerPosition(spawnX = 0, spawnZ = 7): void {
    const groundY = this.terrain.getHeightAt(spawnX, spawnZ);
    this.playerPos.set(spawnX, groundY + this.eyeHeight, spawnZ);
    this.playerVelY = 0;
    this.yaw = 0;
    this.pitch = -0.1;
  }

  private resetStreamingState(): void {
    this.mapGenerationId += 1;
    this.chunkQueue = [];
    this.queuedChunkKeys.clear();
    this.loadingChunks.clear();
    this.lastPlayerChunkKey = '';
  }

  private updateChunkStreaming(): void {
    const pcx = Math.floor(this.playerPos.x / CHUNK_SIZE);
    const pcz = Math.floor(this.playerPos.z / CHUNK_SIZE);
    const playerChunkKey = `${pcx},${pcz}`;

    if (playerChunkKey !== this.lastPlayerChunkKey) {
      this.lastPlayerChunkKey = playerChunkKey;

      // 1. Unload chunks outside UNLOAD_RADIUS
      for (const [cx, cz] of this.terrain.getLoadedChunkCoords()) {
        if (Math.max(Math.abs(cx - pcx), Math.abs(cz - pcz)) > UNLOAD_RADIUS) {
          const removedCols = this.terrain.unloadChunk(cx, cz);
          if (removedCols.length > 0) {
            this.physics.removeColumns(removedCols);
          }
        }
      }

      // 2. Enqueue missing chunks within LOAD_RADIUS, nearest first
      const missing: Array<{ cx: number; cz: number; distSq: number }> = [];
      for (let dx = -LOAD_RADIUS; dx <= LOAD_RADIUS; dx++) {
        for (let dz = -LOAD_RADIUS; dz <= LOAD_RADIUS; dz++) {
          const cx = pcx + dx;
          const cz = pcz + dz;
          const key = `${cx},${cz}`;
          if (
            this.terrain.hasChunk(cx, cz) ||
            this.queuedChunkKeys.has(key) ||
            this.loadingChunks.has(key)
          ) {
            continue;
          }
          missing.push({ cx, cz, distSq: dx * dx + dz * dz });
        }
      }
      missing.sort((a, b) => a.distSq - b.distSq);
      for (const item of missing) {
        const key = `${item.cx},${item.cz}`;
        this.queuedChunkKeys.add(key);
        this.chunkQueue.push({ cx: item.cx, cz: item.cz });
      }
    }

    // 3. Process up to MAX_CHUNKS_PER_FRAME chunks this frame
    let processed = 0;
    while (processed < MAX_CHUNKS_PER_FRAME && this.chunkQueue.length > 0) {
      const next = this.chunkQueue.shift()!;
      const key = `${next.cx},${next.cz}`;
      this.queuedChunkKeys.delete(key);

      if (this.terrain.hasChunk(next.cx, next.cz) || this.loadingChunks.has(key)) continue;
      if (Math.max(Math.abs(next.cx - pcx), Math.abs(next.cz - pcz)) > UNLOAD_RADIUS) continue;

      if (this.mapMode.type === 'procedural') {
        const cells = this.terrain.generateProceduralChunk(next.cx, next.cz);
        const cols = this.terrain.loadChunkVoxels(next.cx, next.cz, cells);
        if (cols.length > 0) this.physics.refreshColumns(cols);
        processed += 1;
      } else {
        const mode = this.mapMode;
        const genId = this.mapGenerationId;
        this.loadingChunks.add(key);
        const area = chunkBoundsToLatLon(
          next.cx,
          next.cz,
          CHUNK_SIZE,
          mode.originLat,
          mode.originLon,
          mode.metersPerVoxel
        );
        void fetchVectorTilesForArea(area.lat, area.lon, area.radiusMeters)
          .then((tiles) => {
            if (this.destroyed || this.mapGenerationId !== genId) return;
            if (this.terrain.hasChunk(next.cx, next.cz)) return;
            const curPcx = Math.floor(this.playerPos.x / CHUNK_SIZE);
            const curPcz = Math.floor(this.playerPos.z / CHUNK_SIZE);
            if (Math.max(Math.abs(next.cx - curPcx), Math.abs(next.cz - curPcz)) > UNLOAD_RADIUS) {
              return;
            }
            const cells = rasterizeVectorTilesChunk(tiles, {
              cx: next.cx,
              cz: next.cz,
              chunkSize: CHUNK_SIZE,
              originLat: mode.originLat,
              originLon: mode.originLon,
              metersPerVoxel: mode.metersPerVoxel,
            });
            const cols = this.terrain.loadChunkVoxels(next.cx, next.cz, cells);
            if (cols.length > 0) this.physics.refreshColumns(cols);
          })
          .catch(() => {
            // Silently ignore transient chunk fetch errors; chunk can be retried on next move
          })
          .finally(() => {
            this.loadingChunks.delete(key);
          });
        processed += 1;
      }
    }
  }

  public loadProceduralMap(): void {
    this.mapMode = { type: 'procedural' };
    this.resetStreamingState();
    this.attackSystem.clear();
    this.terrain.generateProcedural();
    this.physics.reset();
    this.resetPlayerPosition(0, 7);
    useVoxelStore.getState().setMapState({
      activeMapName: '程序化地形',
      isLoadingMap: false,
      mapError: null,
    });
    useVoxelStore.getState().setStats(this.terrain.getVoxelCount(), this.currentFps);
  }

  public async loadOsmPreset(preset: OsmPresetLocation): Promise<void> {
    await this.loadOsmByCoords(
      preset.lat,
      preset.lon,
      preset.name,
      preset.radiusMeters,
      preset.metersPerVoxel
    );
  }

  public async loadOsmByCoords(
    lat: number,
    lon: number,
    name = `OSM (${lat.toFixed(4)}, ${lon.toFixed(4)})`,
    radiusMeters = 85,
    metersPerVoxel = 2.5
  ): Promise<void> {
    const store = useVoxelStore.getState();
    store.setMapState({ isLoadingMap: true, mapError: null });

    try {
      const tiles = await fetchVectorTilesForArea(lat, lon, radiusMeters);
      if (this.destroyed) return;

      const mapData = convertVectorTilesToVoxelMap(tiles, {
        name,
        centerLat: lat,
        centerLon: lon,
        radiusMeters,
        metersPerVoxel,
      });

      this.mapMode = {
        type: 'vector',
        originLat: lat,
        originLon: lon,
        metersPerVoxel,
      };
      this.resetStreamingState();
      this.attackSystem.clear();
      this.terrain.loadVoxelMap(mapData);
      this.physics.reset();
      this.resetPlayerPosition(mapData.spawn.x, mapData.spawn.z);

      useVoxelStore.getState().setMapState({
        activeMapName: mapData.name,
        isLoadingMap: false,
        mapError: null,
      });
      useVoxelStore.getState().setStats(this.terrain.getVoxelCount(), this.currentFps);
    } catch (err) {
      if (this.destroyed) return;
      const message = err instanceof Error ? err.message : '向量圖磚載入失敗';
      useVoxelStore.getState().setMapState({
        isLoadingMap: false,
        mapError: message,
      });
    }
  }

  public getDebugSnapshot(): VoxelDebugSnapshot {
    return {
      isReady: useVoxelStore.getState().isReady,
      voxelCount: this.terrain.getVoxelCount(),
      selectedAttack: useVoxelStore.getState().selectedAttack,
      playerPos: {
        x: Math.round(this.playerPos.x * 100) / 100,
        y: Math.round(this.playerPos.y * 100) / 100,
        z: Math.round(this.playerPos.z * 100) / 100,
      },
      debrisCount: this.physics.getBodyCount(),
      fps: this.currentFps,
    };
  }

  public castCurrentAttack(): void {
    const attack = useVoxelStore.getState().selectedAttack;
    this.hand.triggerCastAnimation();

    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
    const origin =
      attack === 'missile' || attack === 'grenade'
        ? this.hand.getCastOriginWorld()
        : this.camera.position.clone();

    this.attackSystem.triggerAttack(attack, origin, dir);
    useVoxelStore.getState().setStats(this.terrain.getVoxelCount(), this.currentFps);
  }

  private getRayFromClientPoint(clientX: number, clientY: number): THREE.Ray {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, this.camera);
    return raycaster.ray;
  }

  public resetTerrain(): void {
    this.resetStreamingState();
    this.attackSystem.clear();
    this.terrain.reset();
    this.physics.reset();
    this.resetPlayerPosition();
    useVoxelStore.getState().setStats(this.terrain.getVoxelCount(), this.currentFps);
  }

  public setTouchMove(forward: number, right: number): void {
    this.touchMoveForward = forward;
    this.touchMoveRight = right;
  }

  public triggerJump(): void {
    if (this.isGrounded) {
      this.playerVelY = 7.4;
      this.isGrounded = false;
    }
  }

  private bindEvents(): void {
    const dom = this.renderer.domElement;
    dom.addEventListener('pointerdown', this.onPointerDown);
    dom.addEventListener('pointermove', this.onPointerMove);
    dom.addEventListener('pointerup', this.onPointerUp);
    dom.addEventListener('pointercancel', this.onPointerUp);
    dom.addEventListener('touchmove', this.onTouchMovePrevent, { passive: false });
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.clearMovementInputs);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    window.addEventListener('resize', this.onResize);
  }

  private onTouchMovePrevent = (e: TouchEvent): void => {
    e.preventDefault();
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (this.activePointerId !== null) return;
    this.activePointerId = e.pointerId;
    this.pointerStartX = e.clientX;
    this.pointerStartY = e.clientY;
    this.pointerLastX = e.clientX;
    this.pointerLastY = e.clientY;
    this.pointerDragged = false;
    this.pointerInAttackMode = useVoxelStore.getState().controlMode === 'attack';
    this.swipeHitClose = false;
    this.lastSwipeCutTime = 0;
    this.swipeStrokeId++;
    this.swipePoints = [{ x: e.clientX, y: e.clientY }];
    this.renderer.domElement.setPointerCapture(e.pointerId);
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (e.pointerId !== this.activePointerId) return;
    const dx = e.clientX - this.pointerLastX;
    const dy = e.clientY - this.pointerLastY;
    this.pointerLastX = e.clientX;
    this.pointerLastY = e.clientY;

    const totalDist = Math.hypot(e.clientX - this.pointerStartX, e.clientY - this.pointerStartY);

    if (this.pointerInAttackMode) {
      const lastPt = this.swipePoints[this.swipePoints.length - 1];
      if (!lastPt || Math.hypot(e.clientX - lastPt.x, e.clientY - lastPt.y) >= 10) {
        if (this.swipePoints.length < 24) {
          this.swipePoints.push({ x: e.clientX, y: e.clientY });
        }
      }

      if (totalDist > 18) {
        this.pointerDragged = true;
        const now = performance.now();
        if (now - this.lastSwipeCutTime >= 45) {
          this.lastSwipeCutTime = now;
          const ray = this.getRayFromClientPoint(e.clientX, e.clientY);
          const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion).normalize();
          const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion).normalize();
          const swipeDirWorld = camRight
            .multiplyScalar(e.clientX - this.pointerStartX)
            .addScaledVector(camUp, -(e.clientY - this.pointerStartY));
          if (this.attackSystem.performSwipeCut(ray.origin, ray.direction, swipeDirWorld, this.swipeStrokeId)) {
            this.swipeHitClose = true;
            this.hand.triggerCastAnimation();
            useVoxelStore.getState().setStats(this.terrain.getVoxelCount(), this.currentFps);
          }
        }
      }
      return;
    }

    if (totalDist > 6) {
      this.pointerDragged = true;
    }

    const sensitivity = 0.0052;
    this.yaw -= dx * sensitivity;
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * sensitivity, -1.25, 1.25);
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (e.pointerId !== this.activePointerId) return;
    if (this.renderer.domElement.hasPointerCapture(e.pointerId)) {
      this.renderer.domElement.releasePointerCapture(e.pointerId);
    }
    this.activePointerId = null;

    if (this.pointerInAttackMode) {
      if (e.button !== 0 && e.pointerType === 'mouse') return;

      if (this.pointerDragged) {
        // Swipe gesture: if no close-range blocks were cut, fire a long-range sword wave matching the swipe shape
        if (!this.swipeHitClose) {
          const lastPt = this.swipePoints[this.swipePoints.length - 1];
          if (!lastPt || Math.hypot(e.clientX - lastPt.x, e.clientY - lastPt.y) >= 4) {
            this.swipePoints.push({ x: e.clientX, y: e.clientY });
          }

          let sumX = 0;
          let sumY = 0;
          for (const p of this.swipePoints) {
            sumX += p.x;
            sumY += p.y;
          }
          const midX = sumX / this.swipePoints.length;
          const midY = sumY / this.swipePoints.length;

          const rect = this.renderer.domElement.getBoundingClientRect();
          const minDim = Math.max(1, Math.min(rect.width, rect.height));
          const localPoints = this.swipePoints.map((p) => ({
            x: (p.x - midX) / minDim,
            y: -(p.y - midY) / minDim,
          }));

          const ray = this.getRayFromClientPoint(midX, midY);
          const cameraRight = new THREE.Vector3(1, 0, 0)
            .applyQuaternion(this.camera.quaternion)
            .normalize();
          const cameraUp = new THREE.Vector3(0, 1, 0)
            .applyQuaternion(this.camera.quaternion)
            .normalize();

          this.hand.triggerCastAnimation();
          this.attackSystem.launchSwordWave(
            this.camera.position.clone(),
            ray.direction,
            localPoints,
            cameraRight,
            cameraUp,
            this.swipeStrokeId
          );
        }
      } else {
        // Tap / click: fire straight missile, parabolic grenade, or push toward clicked point
        const ray = this.getRayFromClientPoint(e.clientX, e.clientY);
        const selected = useVoxelStore.getState().selectedAttack;
        const clickAttack: VoxelAttackType = selected === 'slice' ? 'missile' : selected;
        const origin =
          clickAttack === 'missile' || clickAttack === 'grenade'
            ? this.hand.getCastOriginWorld()
            : this.camera.position.clone();
        this.hand.triggerCastAnimation();
        this.attackSystem.triggerAttack(clickAttack, origin, ray.direction);
      }

      useVoxelStore.getState().setStats(this.terrain.getVoxelCount(), this.currentFps);
      return;
    }

    // Look mode: quick tap / click without dragging casts the current attack at center crosshair
    if (!this.pointerDragged && e.button === 0) {
      this.castCurrentAttack();
    }
  };

  private clearMovementInputs = (): void => {
    this.keys.clear();
    this.touchMoveForward = 0;
    this.touchMoveRight = 0;
  };

  private onVisibilityChange = (): void => {
    if (document.hidden) {
      this.clearMovementInputs();
    }
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLElement && target.isContentEditable)
    ) {
      return;
    }

    this.keys.add(e.code);
    if (e.code === 'Space') {
      this.triggerJump();
    } else if (e.code === 'KeyQ') {
      useVoxelStore.getState().toggleControlMode();
    } else if (e.code === 'Digit1') {
      useVoxelStore.getState().setSelectedAttack('slice');
    } else if (e.code === 'Digit2') {
      useVoxelStore.getState().setSelectedAttack('missile');
    } else if (e.code === 'Digit3') {
      useVoxelStore.getState().setSelectedAttack('grenade');
    } else if (e.code === 'Digit4') {
      useVoxelStore.getState().setSelectedAttack('push');
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private onResize = (): void => {
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  };

  /** Ground height under the player: the highest solid surface (terrain or falling debris) below the eye. */
  private groundTopAt(x: number, z: number): number {
    const surface = this.physics.getSurfaceY(x, z, this.playerPos.y);
    return surface ?? this.terrain.getHeightAt(x, z);
  }

  private loop = (now: number): void => {
    if (this.destroyed) return;
    this.rafId = requestAnimationFrame(this.loop);

    const dt = Math.min(0.05, (now - this.lastTime) / 1000);
    this.lastTime = now;

    // Movement
    let forward = this.touchMoveForward;
    let right = this.touchMoveRight;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) forward += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) forward -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) right += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) right -= 1;

    const isMoving = Math.abs(forward) > 0.01 || Math.abs(right) > 0.01;
    if (isMoving) {
      const moveSpeed = 6.2;
      const forwardVec = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
      const rightVec = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
      const move = forwardVec
        .multiplyScalar(forward)
        .addScaledVector(rightVec, right)
        .normalize()
        .multiplyScalar(moveSpeed * dt);

      const nextX = this.playerPos.x + move.x;
      const nextZ = this.playerPos.z + move.z;
      const nextCx = Math.floor(nextX / CHUNK_SIZE);
      const nextCz = Math.floor(nextZ / CHUNK_SIZE);
      if (this.terrain.hasChunk(nextCx, nextCz)) {
        this.playerPos.x = nextX;
        this.playerPos.z = nextZ;
      }
    }

    // Stream chunks around the player
    this.updateChunkStreaming();

    // Gravity & ground collision (terrain columns + falling rigid bodies)
    this.playerVelY -= 20 * dt;
    this.playerPos.y += this.playerVelY * dt;
    const groundY = this.groundTopAt(this.playerPos.x, this.playerPos.z) + this.eyeHeight;
    if (this.playerPos.y <= groundY) {
      this.playerPos.y = groundY;
      this.playerVelY = 0;
      this.isGrounded = true;
    } else {
      this.isGrounded = false;
    }

    // Update attack effects & camera shake, then step rigid-body physics
    const shake = this.attackSystem.update(dt);
    this.physics.step(dt);
    const shakeX = shake > 0 ? (Math.random() - 0.5) * shake * 0.25 : 0;
    const shakeY = shake > 0 ? (Math.random() - 0.5) * shake * 0.25 : 0;

    this.camera.position.set(
      this.playerPos.x + shakeX,
      this.playerPos.y + shakeY,
      this.playerPos.z
    );
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.y = this.yaw;
    this.camera.rotation.x = this.pitch;

    this.hand.update(dt, isMoving && this.isGrounded);
    this.renderer.render(this.scene, this.camera);

    // FPS & stats update
    this.fpsAccum += dt;
    this.fpsFrames += 1;
    if (this.fpsAccum >= 0.4) {
      this.currentFps = Math.round(this.fpsFrames / this.fpsAccum);
      this.fpsAccum = 0;
      this.fpsFrames = 0;
      useVoxelStore.getState().setStats(this.terrain.getVoxelCount(), this.currentFps);
    }
  };

  public destroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.rafId);

    const dom = this.renderer.domElement;
    dom.removeEventListener('pointerdown', this.onPointerDown);
    dom.removeEventListener('pointermove', this.onPointerMove);
    dom.removeEventListener('pointerup', this.onPointerUp);
    dom.removeEventListener('pointercancel', this.onPointerUp);
    dom.removeEventListener('touchmove', this.onTouchMovePrevent);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.clearMovementInputs);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    window.removeEventListener('resize', this.onResize);

    if (this.unsubscribeStore) {
      this.unsubscribeStore();
      this.unsubscribeStore = null;
    }

    this.attackSystem.dispose();
    this.hand.dispose();
    this.physics.dispose();
    this.terrain.dispose();
    this.renderer.dispose();

    if (dom.parentElement === this.container) {
      this.container.removeChild(dom);
    }

    delete window.__VOXEL_DEBUG__;
    useVoxelStore.getState().setIsReady(false);
  }
}
