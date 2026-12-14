import RAPIER from '@dimforge/rapier2d-compat';
import { Application, Graphics, Container } from 'pixi.js';
import { MATERIALS } from './materials';
import {
  estimateStrokeInkCost,
  processStrokeToShape,
  type Vec2,
} from './StrokeProcessor';
import {
  StressAndDisasterSystem,
  type PhysicsBlock,
} from './StressAndDisasterSystem';
import { JointWeldSystem } from './JointWeldSystem';
import { getBiomeAtX, sampleTerrainY, TerrainManager } from './TerrainManager';
import { Stickman } from './entities/Stickman';
import { CargoVehicle } from './entities/CargoVehicle';
import { useGameStore } from '../store/useGameStore';

const FIXED_DT = 1 / 60;
const MAX_FRAME_DT = 0.1;
const PIXELS_PER_METER = 50;

export class GameWorld {
  private container: HTMLElement;
  private app: Application | null = null;
  private world: RAPIER.World | null = null;
  private eventQueue: RAPIER.EventQueue | null = null;

  private worldContainer = new Container();
  private terrainLayer = new Container();
  private blocksLayer = new Container();
  private jointsGraphics = new Graphics();
  private entitiesLayer = new Container();
  private previewGraphics = new Graphics();
  private fxGraphics = new Graphics();

  private terrainManager: TerrainManager | null = null;
  private leftWallBody: RAPIER.RigidBody | null = null;

  private stickman: Stickman | null = null;
  private vehicle: CargoVehicle | null = null;
  private keysPressed = new Set<string>();

  private blocks: PhysicsBlock[] = [];
  private colliderToBlock = new Map<number, PhysicsBlock>();
  private nextBlockId = 1;

  private stressSystem = new StressAndDisasterSystem();
  private jointWeldSystem = new JointWeldSystem();

  private cameraX = 0;
  private lastReportedCameraX = -1;

  private activePointers = new Map<number, Vec2>();
  private isDrawing = false;
  private drawPointerId: number | null = null;
  private isPanning = false;
  private lastPanMidX = 0;
  private currentStroke: Vec2[] = [];

  private rafId: number | null = null;
  private lastTime = 0;
  private accumulator = 0;
  private destroyed = false;

  private fpsFrames = 0;
  private fpsElapsed = 0;

  private resizeObserver: ResizeObserver | null = null;

  constructor(container: HTMLElement) {
    this.container = container;
  }

  public async init(): Promise<void> {
    await RAPIER.init();
    if (this.destroyed) return;

    const app = new Application();
    await app.init({
      resizeTo: this.container,
      backgroundColor: 0x0f172a,
      antialias: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      autoDensity: true,
    });

    if (this.destroyed) {
      app.destroy(true);
      return;
    }

    this.app = app;
    this.container.appendChild(app.canvas);

    this.worldContainer.addChild(this.terrainLayer);
    this.worldContainer.addChild(this.blocksLayer);
    this.worldContainer.addChild(this.jointsGraphics);
    this.worldContainer.addChild(this.entitiesLayer);
    this.worldContainer.addChild(this.previewGraphics);
    this.worldContainer.addChild(this.fxGraphics);
    app.stage.addChild(this.worldContainer);

    this.world = new RAPIER.World({ x: 0, y: 9.81 });
    this.eventQueue = new RAPIER.EventQueue(true);

    this.terrainManager = new TerrainManager(
      this.world,
      this.terrainLayer,
      PIXELS_PER_METER,
      app.screen.height
    );

    this.rebuildLeftBoundary();
    this.terrainManager.update(this.cameraX, app.screen.width);
    this.syncCameraToStore(true);
    this.bindInputEvents(app.canvas);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);

    this.resizeObserver = new ResizeObserver(() => {
      if (!this.destroyed && this.app && this.terrainManager) {
        this.app.resize();
        this.rebuildLeftBoundary();
        this.terrainManager.setScreenHeight(this.app.screen.height);
        this.terrainManager.update(this.cameraX, this.app.screen.width);
      }
    });
    this.resizeObserver.observe(this.container);

    useGameStore.getState().setIsReady(true);

    if (typeof window !== 'undefined') {
      (window as unknown as Record<string, unknown>).__GAME_DEBUG__ = {
        getSnapshot: () => this.getDebugSnapshot(),
        jumpToX: (x: number) => this.jumpToX(x),
      };
    }

    this.lastTime = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  private getDebugSnapshot() {
    const store = useGameStore.getState();
    return {
      isReady: store.isReady,
      cameraX: this.cameraX,
      currentBiome: store.currentBiome,
      currentInk: store.currentInk,
      maxInk: store.maxInk,
      fps: store.fps,
      blockCount: this.blocks.length,
      jointCount: this.jointWeldSystem.getJointCount(),
      entityMode: store.entityMode,
      vehicleStatus: store.vehicleStatus,
      stickman: this.stickman
        ? { ...this.stickman.getWorldPosition(), grounded: this.stickman.getGrounded() }
        : null,
      vehicle: this.vehicle
        ? { ...this.vehicle.getWorldPosition(), cargoLost: this.vehicle.cargoLost }
        : null,
      blocks: this.blocks.map((b) => {
        const pos = b.body.translation();
        return {
          id: b.id,
          materialId: b.material.id,
          x: Math.round(pos.x * PIXELS_PER_METER),
          y: Math.round(pos.y * PIXELS_PER_METER),
          stress: Number(b.stress.toFixed(3)),
          burnLevel: Number(b.burnLevel.toFixed(3)),
        };
      }),
    };
  }

  private rebuildLeftBoundary(): void {
    if (!this.world || !this.app) return;
    if (this.leftWallBody) this.world.removeRigidBody(this.leftWallBody);

    const height = this.app.screen.height;
    const wallThickness = 40;
    const leftDesc = RAPIER.RigidBodyDesc.fixed().setTranslation(
      (-wallThickness / 2) / PIXELS_PER_METER,
      (height / 2) / PIXELS_PER_METER
    );
    this.leftWallBody = this.world.createRigidBody(leftDesc);
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(
        wallThickness / 2 / PIXELS_PER_METER,
        (height * 4) / 2 / PIXELS_PER_METER
      ),
      this.leftWallBody
    );
  }

  private bindInputEvents(canvas: HTMLCanvasElement): void {
    canvas.style.touchAction = 'none';
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerCancel);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    canvas.addEventListener('contextmenu', this.onContextMenu);
  }

  private onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    this.keysPressed.add(e.code);
    if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'KeyW') {
      this.stickman?.requestJump();
    }
    this.syncKeyboardMove();
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keysPressed.delete(e.code);
    this.syncKeyboardMove();
  };

  private syncKeyboardMove(): void {
    if (!this.stickman) return;
    const left = this.keysPressed.has('KeyA') || this.keysPressed.has('ArrowLeft');
    const right = this.keysPressed.has('KeyD') || this.keysPressed.has('ArrowRight');
    const dir: -1 | 0 | 1 = left && !right ? -1 : right && !left ? 1 : 0;
    this.stickman.setMoveDir(dir);
  }

  public setStickmanMove(dir: -1 | 0 | 1): void {
    this.stickman?.setMoveDir(dir);
  }

  public triggerStickmanJump(): void {
    this.stickman?.requestJump();
  }

  private clearActiveEntities(): void {
    if (this.world && this.stickman) {
      this.stickman.destroy(this.world, this.entitiesLayer);
      this.stickman = null;
    }
    if (this.world && this.vehicle) {
      this.vehicle.destroy(this.world, this.entitiesLayer);
      this.vehicle = null;
    }
    useGameStore.getState().setVehicleStatus('idle');
  }

  public toggleStickmanMode(): void {
    if (!this.world || !this.app) return;
    const store = useGameStore.getState();
    if (store.entityMode === 'stickman') {
      this.clearActiveEntities();
      store.setEntityMode('build');
      return;
    }
    this.clearActiveEntities();
    const spawnX = Math.max(80, this.cameraX + 100);
    const spawnY = sampleTerrainY(spawnX, this.app.screen.height) - 60;
    this.stickman = new Stickman(
      this.world,
      this.entitiesLayer,
      spawnX,
      spawnY,
      PIXELS_PER_METER
    );
    store.setEntityMode('stickman');
  }

  public toggleVehicleMode(): void {
    if (!this.world || !this.app) return;
    const store = useGameStore.getState();
    if (store.entityMode === 'vehicle') {
      this.clearActiveEntities();
      store.setEntityMode('build');
      return;
    }
    this.clearActiveEntities();
    const spawnX = Math.max(100, this.cameraX + 110);
    const spawnY = sampleTerrainY(spawnX, this.app.screen.height) - 65;
    this.vehicle = new CargoVehicle(
      this.world,
      this.entitiesLayer,
      spawnX,
      spawnY,
      PIXELS_PER_METER
    );
    store.setEntityMode('vehicle');
    store.setVehicleStatus('running');
  }

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    this.panBy(delta * 0.8);
  };

  private getScreenPoint(e: PointerEvent): Vec2 {
    const rect = this.app!.canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  }

  private screenToWorld(pt: Vec2): Vec2 {
    return {
      x: pt.x + this.cameraX,
      y: pt.y,
    };
  }

  private cancelDrawing(): void {
    this.isDrawing = false;
    this.drawPointerId = null;
    this.currentStroke = [];
    this.previewGraphics.clear();
    useGameStore.getState().setPreviewInkCost(0);
  }

  private getActivePointersMidX(): number {
    let sum = 0;
    for (const p of this.activePointers.values()) {
      sum += p.x;
    }
    return sum / Math.max(1, this.activePointers.size);
  }

  private onPointerDown = (e: PointerEvent): void => {
    const pt = this.getScreenPoint(e);
    this.activePointers.set(e.pointerId, pt);
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);

    // Desktop right-click or middle-click pans the camera
    if (e.pointerType === 'mouse' && (e.button === 2 || e.button === 1)) {
      this.cancelDrawing();
      this.isPanning = true;
      this.lastPanMidX = pt.x;
      return;
    }

    // Two-finger touch switches from drawing to horizontal camera panning
    if (this.activePointers.size >= 2) {
      this.cancelDrawing();
      this.isPanning = true;
      this.lastPanMidX = this.getActivePointersMidX();
      return;
    }

    // Single-finger / left-click starts drawing
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    this.isPanning = false;
    this.isDrawing = true;
    this.drawPointerId = e.pointerId;
    this.currentStroke = [this.screenToWorld(pt)];
    this.renderPreviewStroke();
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.activePointers.has(e.pointerId)) return;
    const pt = this.getScreenPoint(e);
    this.activePointers.set(e.pointerId, pt);

    if (this.isPanning) {
      const midX =
        this.activePointers.size >= 2 ? this.getActivePointersMidX() : pt.x;
      const dx = this.lastPanMidX - midX;
      this.lastPanMidX = midX;
      this.panBy(dx);
      return;
    }

    if (!this.isDrawing || e.pointerId !== this.drawPointerId) return;

    const worldPt = this.screenToWorld(pt);
    const last = this.currentStroke[this.currentStroke.length - 1];
    if (!last || Math.hypot(worldPt.x - last.x, worldPt.y - last.y) >= 4) {
      this.currentStroke.push(worldPt);
      const store = useGameStore.getState();
      const mat = MATERIALS[store.materialId];
      const previewCost = estimateStrokeInkCost(this.currentStroke, mat.inkMultiplier);
      store.setPreviewInkCost(previewCost);
      this.renderPreviewStroke();
    }
  };

  private onPointerUp = (e: PointerEvent): void => {
    this.activePointers.delete(e.pointerId);

    if (this.isPanning) {
      if (this.activePointers.size === 0) {
        this.isPanning = false;
      } else {
        this.lastPanMidX = this.getActivePointersMidX();
      }
      return;
    }

    if (!this.isDrawing || e.pointerId !== this.drawPointerId) return;

    this.isDrawing = false;
    this.drawPointerId = null;
    this.previewGraphics.clear();

    const store = useGameStore.getState();
    const mat = MATERIALS[store.materialId];
    const shape = processStrokeToShape(this.currentStroke, mat.inkMultiplier);
    this.currentStroke = [];
    store.setPreviewInkCost(0);

    if (!shape) return;
    if (shape.inkCost > store.currentInk) return;

    this.spawnPhysicsBlock(shape, mat.id);
    store.consumeInk(shape.inkCost);
  };

  private onPointerCancel = (e: PointerEvent): void => {
    this.activePointers.delete(e.pointerId);
    if (e.pointerId === this.drawPointerId) {
      this.cancelDrawing();
    }
    if (this.activePointers.size === 0) {
      this.isPanning = false;
    }
  };

  public panBy(deltaX: number): void {
    this.cameraX = Math.max(0, this.cameraX + deltaX);
    if (this.app && this.terrainManager) {
      this.terrainManager.update(this.cameraX, this.app.screen.width);
    }
    this.syncCameraToStore(false);
  }

  public jumpToX(x: number): void {
    this.cameraX = Math.max(0, x);
    if (this.app && this.terrainManager) {
      this.terrainManager.update(this.cameraX, this.app.screen.width);
    }
    this.syncCameraToStore(true);
  }

  private syncCameraToStore(force: boolean): void {
    const rounded = Math.round(this.cameraX);
    if (!force && Math.abs(rounded - this.lastReportedCameraX) < 10) return;
    this.lastReportedCameraX = rounded;
    const centerX = this.cameraX + (this.app?.screen.width ?? 0) * 0.5;
    useGameStore.getState().setCameraState(rounded, getBiomeAtX(centerX));
  }

  private renderPreviewStroke(): void {
    this.previewGraphics.clear();
    if (this.currentStroke.length < 2) return;

    const store = useGameStore.getState();
    const mat = MATERIALS[store.materialId];
    const enoughInk = store.previewInkCost <= store.currentInk;

    this.previewGraphics.moveTo(this.currentStroke[0].x, this.currentStroke[0].y);
    for (let i = 1; i < this.currentStroke.length; i++) {
      this.previewGraphics.lineTo(this.currentStroke[i].x, this.currentStroke[i].y);
    }
    this.previewGraphics.stroke({
      color: enoughInk ? mat.fillColor : 0xef4444,
      width: 14,
      cap: 'round',
      join: 'round',
      alpha: 0.6,
    });
  }

  private spawnPhysicsBlock(
    shape: NonNullable<ReturnType<typeof processStrokeToShape>>,
    materialId: keyof typeof MATERIALS
  ): void {
    if (!this.world) return;
    const material = MATERIALS[materialId];

    const bodyDesc = RAPIER.RigidBodyDesc.dynamic().setTranslation(
      shape.centroid.x / PIXELS_PER_METER,
      shape.centroid.y / PIXELS_PER_METER
    );
    const body = this.world.createRigidBody(bodyDesc);
    const colliderHandles: number[] = [];

    for (const poly of shape.convexPolys) {
      const verts = new Float32Array(poly.length * 2);
      for (let i = 0; i < poly.length; i++) {
        verts[i * 2] = poly[i].x / PIXELS_PER_METER;
        verts[i * 2 + 1] = poly[i].y / PIXELS_PER_METER;
      }
      const desc = RAPIER.ColliderDesc.convexHull(verts);
      if (!desc) continue;

      desc
        .setDensity(material.density)
        .setFriction(material.friction)
        .setRestitution(material.restitution)
        .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS);

      const collider = this.world.createCollider(desc, body);
      colliderHandles.push(collider.handle);
    }

    if (colliderHandles.length === 0) {
      this.world.removeRigidBody(body);
      return;
    }

    const g = new Graphics();
    const flatPoints: number[] = [];
    for (const p of shape.outline) {
      flatPoints.push(p.x, p.y);
    }
    g.poly(flatPoints, true)
      .fill({ color: material.fillColor })
      .stroke({ color: material.strokeColor, width: 2.5 });
    g.position.set(shape.centroid.x, shape.centroid.y);
    this.blocksLayer.addChild(g);

    const block: PhysicsBlock = {
      id: this.nextBlockId++,
      body,
      colliderHandles,
      graphics: g,
      material,
      inkCost: shape.inkCost,
      areaPx: shape.areaPx,
      stress: 0,
      burnLevel: 0,
    };

    this.blocks.push(block);
    for (const h of colliderHandles) {
      this.colliderToBlock.set(h, block);
    }

    if (this.app) {
      this.jointWeldSystem.weldNewBlock(
        this.world,
        block,
        this.blocks,
        this.terrainManager,
        this.app.screen.height,
        PIXELS_PER_METER
      );
    }
  }

  private removeBlock(block: PhysicsBlock): void {
    if (!this.world) return;
    this.jointWeldSystem.removeJointsForBlock(this.world, block.id);
    for (const h of block.colliderHandles) {
      this.colliderToBlock.delete(h);
    }
    this.world.removeRigidBody(block.body);
    this.blocksLayer.removeChild(block.graphics);
    block.graphics.destroy();

    const idx = this.blocks.indexOf(block);
    if (idx !== -1) {
      this.blocks.splice(idx, 1);
    }
  }

  public undoLastBlock(): void {
    const last = this.blocks[this.blocks.length - 1];
    if (!last) return;
    const refund = last.inkCost;
    this.removeBlock(last);
    useGameStore.getState().refundInk(refund);
  }

  public clearAll(): void {
    this.clearActiveEntities();
    useGameStore.getState().setEntityMode('build');
    if (this.world) {
      this.jointWeldSystem.clear(this.world);
    }
    this.jointsGraphics.clear();
    while (this.blocks.length > 0) {
      this.removeBlock(this.blocks[this.blocks.length - 1]);
    }
    this.stressSystem.clear();
    useGameStore.getState().resetInk();
    useGameStore.getState().setActiveDisaster('none');
  }

  private loop = (now: number): void => {
    if (this.destroyed || !this.world || !this.app || !this.eventQueue) return;

    const frameDt = Math.min(MAX_FRAME_DT, (now - this.lastTime) / 1000);
    this.lastTime = now;
    this.accumulator += frameDt;

    const disaster = useGameStore.getState().activeDisaster;
    const screenW = this.app.screen.width;
    const screenH = this.app.screen.height;

    let shakeX = 0;
    let shakeY = 0;

    while (this.accumulator >= FIXED_DT) {
      const shake = this.stressSystem.applyEnvironmentAndDisasterForces(
        this.world,
        this.colliderToBlock,
        disaster,
        FIXED_DT,
        this.blocks,
        this.cameraX,
        screenW,
        screenH,
        PIXELS_PER_METER,
        (burned) => this.removeBlock(burned)
      );
      shakeX = shake.shakeX;
      shakeY = shake.shakeY;

      this.stickman?.step(this.world, FIXED_DT, screenH);
      if (this.vehicle) {
        this.vehicle.step(screenH);
        if (this.vehicle.cargoLost && useGameStore.getState().vehicleStatus !== 'failed') {
          useGameStore.getState().setVehicleStatus('failed');
        }
      }

      this.world.step(this.eventQueue);

      this.stressSystem.processStress(
        this.eventQueue,
        this.colliderToBlock,
        this.blocks,
        FIXED_DT,
        PIXELS_PER_METER,
        (fractured) => this.removeBlock(fractured)
      );

      this.accumulator -= FIXED_DT;
    }

    // Smooth camera follow for active entity (Stickman or CargoVehicle)
    const followPos = this.stickman?.getWorldPosition() ?? this.vehicle?.getWorldPosition();
    if (followPos && !this.isPanning) {
      const targetCamX = Math.max(0, followPos.x - screenW * 0.35);
      const nextCamX = this.cameraX + (targetCamX - this.cameraX) * Math.min(1, frameDt * 6);
      if (Math.abs(nextCamX - this.cameraX) > 0.5) {
        this.cameraX = nextCamX;
        this.terrainManager?.update(this.cameraX, screenW);
        this.syncCameraToStore(false);
      }
    }

    // Apply camera transform + earthquake shake
    this.worldContainer.position.set(-this.cameraX + shakeX, shakeY);

    // Sync physics transforms to PixiJS graphics
    for (const block of this.blocks) {
      const pos = block.body.translation();
      block.graphics.position.set(pos.x * PIXELS_PER_METER, pos.y * PIXELS_PER_METER);
      block.graphics.rotation = block.body.rotation();
    }

    this.stickman?.render();
    this.vehicle?.render();

    this.jointWeldSystem.updateAndRender(
      this.world,
      this.jointsGraphics,
      frameDt,
      PIXELS_PER_METER,
      (wx, wy) => this.stressSystem.spawnFractureDebris(wx, wy, 0xfef08a, 10)
    );

    this.stressSystem.updateAndRenderEffects(this.fxGraphics, frameDt);

    // Update FPS & body count stats ~2 times/sec
    this.fpsFrames++;
    this.fpsElapsed += frameDt;
    if (this.fpsElapsed >= 0.5) {
      const fps = Math.round(this.fpsFrames / this.fpsElapsed);
      useGameStore.getState().setStats(this.blocks.length, fps);
      this.fpsFrames = 0;
      this.fpsElapsed = 0;
    }

    this.rafId = requestAnimationFrame(this.loop);
  };

  public destroy(): void {
    this.destroyed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    if (this.app) {
      const canvas = this.app.canvas;
      canvas.removeEventListener('pointerdown', this.onPointerDown);
      canvas.removeEventListener('pointermove', this.onPointerMove);
      canvas.removeEventListener('pointerup', this.onPointerUp);
      canvas.removeEventListener('pointercancel', this.onPointerCancel);
      canvas.removeEventListener('wheel', this.onWheel);
      canvas.removeEventListener('contextmenu', this.onContextMenu);
      this.app.destroy(true);
      this.app = null;
    }

    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    this.clearActiveEntities();

    this.terrainManager?.clear();
    this.terrainManager = null;

    this.world?.free();
    this.world = null;
    this.eventQueue?.free();
    this.eventQueue = null;
    if (typeof window !== 'undefined') {
      delete (window as unknown as Record<string, unknown>).__GAME_DEBUG__;
    }
    useGameStore.getState().setIsReady(false);
  }
}
