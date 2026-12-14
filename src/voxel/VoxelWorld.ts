import * as THREE from 'three';
import { AttackSystem } from './AttackSystem';
import { FirstPersonHand } from './FirstPersonHand';
import { convertOsmToVoxelMap } from './osm/osmToVoxel';
import { fetchOsmData } from './osm/overpassClient';
import type { OsmPresetLocation } from './osm/types';
import { useVoxelStore, type VoxelAttackType } from './useVoxelStore';
import { VoxelTerrain } from './VoxelTerrain';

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

  private unsubscribeStore: (() => void) | null = null;

  constructor(container: HTMLElement) {
    this.container = container;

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
    this.terrain = new VoxelTerrain();
    this.scene.add(this.terrain.group);

    this.hand = new FirstPersonHand();
    this.camera.add(this.hand.root);

    this.attackSystem = new AttackSystem(this.terrain);
    this.scene.add(this.attackSystem.group);

    // Place player on surface at spawn
    this.resetPlayerPosition();

    // Sync initial attack type with store
    const initialAttack = useVoxelStore.getState().selectedAttack;
    this.hand.setAttackType(initialAttack);
    this.unsubscribeStore = useVoxelStore.subscribe((state, prev) => {
      if (state.selectedAttack !== prev.selectedAttack) {
        this.hand.setAttackType(state.selectedAttack);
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

  public loadProceduralMap(): void {
    this.attackSystem.clear();
    this.terrain.generateProcedural();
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
      const osm = await fetchOsmData(lat, lon, radiusMeters);
      if (this.destroyed) return;

      const mapData = convertOsmToVoxelMap(osm, {
        name,
        centerLat: lat,
        centerLon: lon,
        radiusMeters,
        metersPerVoxel,
      });

      this.attackSystem.clear();
      this.terrain.loadVoxelMap(mapData);
      this.resetPlayerPosition(mapData.spawn.x, mapData.spawn.z);

      useVoxelStore.getState().setMapState({
        activeMapName: mapData.name,
        isLoadingMap: false,
        mapError: null,
      });
      useVoxelStore.getState().setStats(this.terrain.getVoxelCount(), this.currentFps);
    } catch (err) {
      if (this.destroyed) return;
      const message = err instanceof Error ? err.message : 'OSM 圖資載入失敗';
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
      debrisCount: this.attackSystem.getDebrisCount(),
      fps: this.currentFps,
    };
  }

  public castCurrentAttack(): void {
    const attack = useVoxelStore.getState().selectedAttack;
    this.hand.triggerCastAnimation();

    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
    const origin =
      attack === 'bomb'
        ? this.hand.getCastOriginWorld()
        : this.camera.position.clone();

    this.attackSystem.triggerAttack(attack, origin, dir);
    useVoxelStore.getState().setStats(this.terrain.getVoxelCount(), this.currentFps);
  }

  public resetTerrain(): void {
    this.attackSystem.clear();
    this.terrain.reset();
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
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('resize', this.onResize);
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (this.activePointerId !== null) return;
    this.activePointerId = e.pointerId;
    this.pointerStartX = e.clientX;
    this.pointerStartY = e.clientY;
    this.pointerLastX = e.clientX;
    this.pointerLastY = e.clientY;
    this.pointerDragged = false;
    this.renderer.domElement.setPointerCapture(e.pointerId);
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (e.pointerId !== this.activePointerId) return;
    const dx = e.clientX - this.pointerLastX;
    const dy = e.clientY - this.pointerLastY;
    this.pointerLastX = e.clientX;
    this.pointerLastY = e.clientY;

    if (Math.hypot(e.clientX - this.pointerStartX, e.clientY - this.pointerStartY) > 6) {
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

    // Quick tap / click without dragging casts the current attack
    if (!this.pointerDragged && e.button === 0) {
      this.castCurrentAttack();
    }
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    this.keys.add(e.code);
    if (e.code === 'Space') {
      this.triggerJump();
    } else if (e.code === 'Digit1') {
      useVoxelStore.getState().setSelectedAttack('slice');
    } else if (e.code === 'Digit2') {
      useVoxelStore.getState().setSelectedAttack('bomb');
    } else if (e.code === 'Digit3') {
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

      const bound = this.terrain.halfSize - 1.2;
      this.playerPos.x = THREE.MathUtils.clamp(this.playerPos.x + move.x, -bound, bound);
      this.playerPos.z = THREE.MathUtils.clamp(this.playerPos.z + move.z, -bound, bound);
    }

    // Gravity & simple ground collision
    this.playerVelY -= 20 * dt;
    this.playerPos.y += this.playerVelY * dt;
    const groundY = this.terrain.getHeightAt(this.playerPos.x, this.playerPos.z) + this.eyeHeight;
    if (this.playerPos.y <= groundY) {
      this.playerPos.y = groundY;
      this.playerVelY = 0;
      this.isGrounded = true;
    } else {
      this.isGrounded = false;
    }

    // Update attack physics & get camera shake
    const shake = this.attackSystem.update(dt);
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
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('resize', this.onResize);

    if (this.unsubscribeStore) {
      this.unsubscribeStore();
      this.unsubscribeStore = null;
    }

    this.attackSystem.dispose();
    this.hand.dispose();
    this.terrain.dispose();
    this.renderer.dispose();

    if (dom.parentElement === this.container) {
      this.container.removeChild(dom);
    }

    delete window.__VOXEL_DEBUG__;
    useVoxelStore.getState().setIsReady(false);
  }
}
