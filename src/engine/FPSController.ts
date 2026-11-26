import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { useGameStore } from '../store/useGameStore';
import type { CoopSignalType, SurfaceType } from '../types/game';
import { audioDirector } from './AudioDirector';

const CAPSULE_RADIUS = 0.36;
const CAPSULE_HEIGHT = 1.65;
const EYE_HEIGHT = 1.56;
const WALK_SPEED = 2.25;
const BRISK_SPEED = 3.25;
const GRAVITY = -16.0;
const MOVE_DAMP_LAMBDA = 12.0;
const FLASHLIGHT_LAG_LAMBDA = 10.0;
const HEAD_BOB_AMPLITUDE = 0.032;
const HEAD_BOB_SWAY = 0.012;
const MAX_PITCH = Math.PI * 0.45;
const BASE_MOUSE_SENS = 0.0021;

// Pre-allocated module-level scratch math objects (ZERO allocations in update())
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _wishDir = new THREE.Vector3();
const _tempVec = new THREE.Vector3();
const _tempVec2 = new THREE.Vector3();
const _triPoint = new THREE.Vector3();
const _capsulePoint = new THREE.Vector3();
const _doorClosest = new THREE.Vector3();
const _tempBox = new THREE.Box3();
const _capsuleSeg = new THREE.Line3();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');

const _camForward = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _camUp = new THREE.Vector3();
const _flashPos = new THREE.Vector3();
const _flashTarget = new THREE.Vector3();
const _worldUp = new THREE.Vector3(0, 1, 0);

export interface FPSControllerCallbacks {
  getSurfaceAt: (pos: THREE.Vector3) => SurfaceType;
  onFootstep: (surface: SurfaceType, speedRatio: number) => void;
  onInteract: () => void;
  onToggleFlashlight: () => void;
  onCoopSignal?: (signalType: CoopSignalType) => void;
}

export class FPSController {
  private readonly canvas: HTMLCanvasElement;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly flashlight: THREE.SpotLight;
  private readonly bvh: MeshBVH;
  private readonly studyDoorClosedCollider: THREE.Box3;
  private readonly callbacks: FPSControllerCallbacks;

  // Player spatial state (footPosition is at bottom of capsule)
  private readonly footPosition = new THREE.Vector3();
  private readonly velocity = new THREE.Vector3();
  private readonly flashCurrentDir = new THREE.Vector3(0, 0, -1);
  private yaw = 0;
  private pitch = 0;
  private onGround = false;

  // Head-bob & footstep nadir tracking
  private bobPhase = 0;
  private lastStepCount = 0;
  private stepCooldown = 0;
  private bobBlend = 0;

  // Input state
  private readonly pressedKeys = new Set<string>();
  private pointerLocked = false;
  private programmaticUnlock = false;
  private dragLookEnabled = true;
  private isDraggingLook = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private lastDragX = 0;
  private lastDragY = 0;
  private dragMovedDist = 0;

  private disposed = false;

  constructor(
    canvas: HTMLCanvasElement,
    camera: THREE.PerspectiveCamera,
    flashlight: THREE.SpotLight,
    colliderGeometry: THREE.BufferGeometry,
    studyDoorClosedCollider: THREE.Box3,
    spawnPosition: THREE.Vector3,
    spawnYaw: number,
    callbacks: FPSControllerCallbacks,
  ) {
    this.canvas = canvas;
    this.camera = camera;
    this.flashlight = flashlight;
    this.studyDoorClosedCollider = studyDoorClosedCollider;
    this.callbacks = callbacks;

    this.bvh = new MeshBVH(colliderGeometry);

    this.resetPose(spawnPosition, spawnYaw);

    document.addEventListener('pointerlockchange', this.handlePointerLockChange);
    document.addEventListener('pointerlockerror', this.handlePointerLockError);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleWindowBlur);
    window.addEventListener('mousemove', this.handleMouseMove);
    this.canvas.addEventListener('pointerdown', this.handleCanvasPointerDown);
    window.addEventListener('pointermove', this.handleCanvasPointerMove);
    window.addEventListener('pointerup', this.handleCanvasPointerUp);
  }

  public resetPose(spawnPosition: THREE.Vector3, spawnYaw: number): void {
    this.footPosition.copy(spawnPosition);
    // If spawnPosition was supplied at eye height (> 1.0), keep as foot Y = 0 on plaza
    if (this.footPosition.y > 0.9 && this.footPosition.y < 2.2) {
      this.footPosition.y = 0;
    }
    this.velocity.set(0, 0, 0);
    this.yaw = spawnYaw;
    this.pitch = -0.02;
    this.onGround = true;
    this.bobPhase = 0;
    this.lastStepCount = 0;
    this.bobBlend = 0;

    this.syncCameraTransform(0, 0);
    this.camera.getWorldDirection(this.flashCurrentDir);
    this.updateFlashlight(1.0);
  }

  public getFootPosition(target: THREE.Vector3): THREE.Vector3 {
    return target.copy(this.footPosition);
  }

  public getYaw(): number {
    return this.yaw;
  }

  public getPitch(): number {
    return this.pitch;
  }

  public getFlashlightDirection(target: THREE.Vector3): THREE.Vector3 {
    return target.copy(this.flashCurrentDir);
  }

  /**
   * Direct teleport supporting elevated floors (e.g. Apt #3 / Study at y = 3.6)
   * without clamping y back down to ground level.
   */
  public teleportTo(
    position: THREE.Vector3,
    yaw: number,
    pitch = -0.02,
  ): void {
    this.footPosition.copy(position);
    this.velocity.set(0, 0, 0);
    this.yaw = yaw;
    this.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, pitch));
    this.onGround = true;
    this.bobPhase = 0;
    this.lastStepCount = 0;
    this.bobBlend = 0;
    this.pressedKeys.clear();

    this.syncCameraTransform(0, 0);
    this.camera.getWorldDirection(this.flashCurrentDir);
    this.updateFlashlight(1.0);
  }

  public isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  public setDragLookEnabled(enabled: boolean): void {
    this.dragLookEnabled = enabled;
    if (!enabled) {
      this.isDraggingLook = false;
    }
  }

  public requestPointerLock(): void {
    if (this.disposed) return;
    if (document.pointerLockElement === this.canvas) return;
    this.programmaticUnlock = false;

    try {
      const req = this.canvas.requestPointerLock as (
        options?: { unadjustedMovement?: boolean },
      ) => Promise<void> | void;

      const maybePromise = req.call(this.canvas, { unadjustedMovement: true });
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch((err: unknown) => {
          const name = (err as { name?: string })?.name;
          if (name === 'NotSupportedError') {
            try {
              const fallback = this.canvas.requestPointerLock() as unknown;
              if (
                fallback &&
                typeof (fallback as Promise<void>).catch === 'function'
              ) {
                (fallback as Promise<void>).catch(() => {
                  // Ignore silently; drag-look fallback remains active
                });
              }
            } catch {
              // Drag-look fallback handles restricted environments
            }
          }
        });
      }
    } catch {
      try {
        this.canvas.requestPointerLock();
      } catch {
        // Sandboxed iframe / headless browser — drag-look fallback handles look
      }
    }
  }

  public exitPointerLock(): void {
    if (document.pointerLockElement === this.canvas) {
      this.programmaticUnlock = true;
      try {
        document.exitPointerLock();
      } catch {
        this.programmaticUnlock = false;
      }
    }
    this.pressedKeys.clear();
    this.isDraggingLook = false;
  }

  private readonly handlePointerLockChange = (): void => {
    const locked = document.pointerLockElement === this.canvas;
    const wasLocked = this.pointerLocked;
    this.pointerLocked = locked;
    useGameStore.getState().setPointerLocked(locked);

    if (locked) {
      this.programmaticUnlock = false;
      this.isDraggingLook = false;
      return;
    }

    // Chromium 1250ms protocol: if unlocked unexpectedly (Esc / tab switch)
    // during active gameplay, open pause overlay cleanly without polling.
    if (wasLocked && !this.programmaticUnlock) {
      const state = useGameStore.getState();
      const act = state.worldState.act;
      if (
        state.activeOverlay === 'none' &&
        act !== 'BOOT' &&
        act !== 'TITLE' &&
        act !== 'EPILOGUE'
      ) {
        this.pressedKeys.clear();
        state.setActiveOverlay('pause');
      }
    }
    this.programmaticUnlock = false;
  };

  private readonly handlePointerLockError = (): void => {
    this.programmaticUnlock = false;
    this.pointerLocked = false;
    useGameStore.getState().setPointerLocked(false);
  };

  private readonly handleWindowBlur = (): void => {
    this.pressedKeys.clear();
    this.isDraggingLook = false;
  };

  private readonly handleMouseMove = (e: MouseEvent): void => {
    if (!this.pointerLocked) return;
    const state = useGameStore.getState();
    const act = state.worldState.act;
    if (
      state.activeOverlay !== 'none' ||
      state.chatInputOpen ||
      act === 'BOOT' ||
      act === 'TITLE' ||
      act === 'EPILOGUE'
    ) {
      return;
    }

    // Guard against huge pointerlock delta spikes on some browsers
    const dx = Math.max(-180, Math.min(180, e.movementX));
    const dy = Math.max(-180, Math.min(180, e.movementY));
    const sens = BASE_MOUSE_SENS * state.settings.mouseSensitivity;

    this.yaw -= dx * sens;
    this.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, this.pitch - dy * sens));
  };

  private readonly handleCanvasPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    const state = useGameStore.getState();
    const act = state.worldState.act;
    if (
      state.activeOverlay !== 'none' ||
      state.chatInputOpen ||
      act === 'BOOT' ||
      act === 'TITLE' ||
      act === 'EPILOGUE'
    ) {
      return;
    }

    if (this.pointerLocked) {
      this.callbacks.onInteract();
      return;
    }

    if (this.dragLookEnabled) {
      this.isDraggingLook = true;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.lastDragX = e.clientX;
      this.lastDragY = e.clientY;
      this.dragMovedDist = 0;
    }
  };

  private readonly handleCanvasPointerMove = (e: PointerEvent): void => {
    if (!this.isDraggingLook || this.pointerLocked) return;
    const state = useGameStore.getState();
    if (state.activeOverlay !== 'none') {
      this.isDraggingLook = false;
      return;
    }

    const dx = e.clientX - this.lastDragX;
    const dy = e.clientY - this.lastDragY;
    this.lastDragX = e.clientX;
    this.lastDragY = e.clientY;
    this.dragMovedDist += Math.hypot(dx, dy);

    const sens = BASE_MOUSE_SENS * 1.45 * state.settings.mouseSensitivity;
    this.yaw -= dx * sens;
    this.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, this.pitch - dy * sens));
  };

  private readonly handleCanvasPointerUp = (e: PointerEvent): void => {
    if (!this.isDraggingLook) return;
    this.isDraggingLook = false;

    const totalDelta = Math.hypot(
      e.clientX - this.dragStartX,
      e.clientY - this.dragStartY,
    );
    // Short click on canvas when unlocked: interact if hovering something
    if (totalDelta < 6 && this.dragMovedDist < 8) {
      const state = useGameStore.getState();
      if (state.activeOverlay === 'none') {
        if (state.hoveredInteractable) {
          this.callbacks.onInteract();
        }
      }
    }
  };

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    const state = useGameStore.getState();
    const act = state.worldState.act;
    if (act === 'BOOT' || act === 'TITLE') return;

    // Ignore typing inside form inputs or when co-op whisper chat input is open
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || state.chatInputOpen) return;

    const code = e.code;

    // Tab: toggle Deduction Board (always preventDefault so focus doesn't leave game)
    if (code === 'Tab') {
      e.preventDefault();
      if (act === 'EPILOGUE') return;
      if (state.activeOverlay === 'deduction') {
        audioDirector.playUiClick('paper');
        state.closeOverlay();
      } else if (state.activeOverlay === 'none') {
        this.exitPointerLock();
        audioDirector.playUiClick('paper');
        state.setActiveOverlay('deduction');
      }
      return;
    }

    // Escape: close active overlay or open pause menu
    if (code === 'Escape') {
      if (act === 'EPILOGUE') return;
      const inTwistSilence =
        state.worldState.twistSilenceStartedAt !== null &&
        !state.worldState.twistSilenceComplete;
      if (inTwistSilence) return;

      if (state.activeOverlay !== 'none') {
        state.closeOverlay();
      } else if (!this.pointerLocked) {
        this.pressedKeys.clear();
        state.setActiveOverlay('pause');
      }
      return;
    }

    // I: toggle 3D Parcel Inspection
    if (code === 'KeyI' && !e.repeat) {
      if (act === 'EPILOGUE') return;
      if (state.activeOverlay === 'inspect_parcel') {
        const inTwistSilence =
          state.worldState.twistSilenceStartedAt !== null &&
          !state.worldState.twistSilenceComplete;
        if (!inTwistSilence) {
          state.closeOverlay();
        }
      } else if (state.activeOverlay === 'none') {
        this.exitPointerLock();
        audioDirector.playUiClick('paper');
        state.setActiveOverlay('inspect_parcel', 'parcel');
      }
      return;
    }

    // R: toggle Radio Tuner (available once discovered or inside apartment/study)
    if (code === 'KeyR' && !e.repeat) {
      if (act === 'EPILOGUE') return;
      if (state.activeOverlay === 'radio') {
        state.closeOverlay();
      } else if (state.activeOverlay === 'none') {
        const canUseRadio =
          state.playerZone === 'apartment' ||
          state.playerZone === 'study' ||
          state.worldState.discoveredClues.includes('C5');
        if (canUseRadio) {
          this.exitPointerLock();
          audioDirector.playUiClick('lock_tick');
          state.setActiveOverlay('radio', 'C5');
        }
      }
      return;
    }

    // Only process gameplay movement/action keys when no overlay is open
    if (state.activeOverlay !== 'none' || act === 'EPILOGUE') return;

    // Co-op quiet whisper chat & 1-4 quiet signals
    if (state.sessionMeta.mode === 'coop' && !state.chatInputOpen) {
      if (code === 'KeyT' && !e.repeat) {
        e.preventDefault();
        this.exitPointerLock();
        state.setChatInputOpen(true);
        return;
      }
      if (!e.repeat) {
        if (code === 'Digit1') {
          this.callbacks.onCoopSignal?.('come_here');
          return;
        }
        if (code === 'Digit2') {
          this.callbacks.onCoopSignal?.('found_something');
          return;
        }
        if (code === 'Digit3') {
          this.callbacks.onCoopSignal?.('check_board');
          return;
        }
        if (code === 'Digit4') {
          this.callbacks.onCoopSignal?.('listen_radio');
          return;
        }
      }
    }

    if (code === 'KeyF' && !e.repeat) {
      this.callbacks.onToggleFlashlight();
      return;
    }

    if (code === 'KeyE' && !e.repeat) {
      this.callbacks.onInteract();
      return;
    }

    this.pressedKeys.add(code);
  };

  private readonly handleKeyUp = (e: KeyboardEvent): void => {
    this.pressedKeys.delete(e.code);
  };

  public update(rawDt: number): void {
    const dt = Math.min(rawDt, 0.05);
    const state = useGameStore.getState();
    const canMove =
      state.activeOverlay === 'none' &&
      !state.chatInputOpen &&
      state.worldState.act !== 'BOOT' &&
      state.worldState.act !== 'TITLE' &&
      state.worldState.act !== 'EPILOGUE';

    // 1. Horizontal input direction
    let moveForward = 0;
    let moveRight = 0;
    if (canMove) {
      if (this.pressedKeys.has('KeyW') || this.pressedKeys.has('ArrowUp')) {
        moveForward += 1;
      }
      if (this.pressedKeys.has('KeyS') || this.pressedKeys.has('ArrowDown')) {
        moveForward -= 1;
      }
      if (this.pressedKeys.has('KeyD') || this.pressedKeys.has('ArrowRight')) {
        moveRight += 1;
      }
      if (this.pressedKeys.has('KeyA') || this.pressedKeys.has('ArrowLeft')) {
        moveRight -= 1;
      }
    }

    const isBrisk =
      this.pressedKeys.has('ShiftLeft') || this.pressedKeys.has('ShiftRight');
    const targetSpeed = isBrisk ? BRISK_SPEED : WALK_SPEED;

    _forward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    _right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    _wishDir
      .set(0, 0, 0)
      .addScaledVector(_forward, moveForward)
      .addScaledVector(_right, moveRight);

    if (_wishDir.lengthSq() > 0.0001) {
      _wishDir.normalize().multiplyScalar(targetSpeed);
    }

    // Frame-rate-independent velocity damping
    const damp = 1 - Math.exp(-MOVE_DAMP_LAMBDA * dt);
    this.velocity.x += (_wishDir.x - this.velocity.x) * damp;
    this.velocity.z += (_wishDir.z - this.velocity.z) * damp;

    // Gravity with gentle downward grounding force for smooth stair descent
    if (this.onGround && this.velocity.y < 0) {
      this.velocity.y = -1.6;
    } else {
      this.velocity.y = Math.max(this.velocity.y + GRAVITY * dt, -14.0);
    }

    // 2. Integrate & resolve capsule collision in 2 substeps for crisp stair gliding
    const subSteps = 2;
    const subDt = dt / subSteps;
    const studyUnlocked = state.worldState.studyDoorUnlocked;

    this.onGround = false;
    for (let s = 0; s < subSteps; s++) {
      this.footPosition.x += this.velocity.x * subDt;
      this.footPosition.y += this.velocity.y * subDt;
      this.footPosition.z += this.velocity.z * subDt;

      this.resolveCollisions(studyUnlocked);
    }

    // Safety floor clamp
    if (this.footPosition.y < -1.5) {
      this.footPosition.y = 0;
      this.velocity.y = 0;
      this.onGround = true;
    }

    // 3. Organic Head-Bob & Nadir Footstep Trigger
    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    const speedRatio = Math.min(horizSpeed / WALK_SPEED, 1.45);
    const isMoving = canMove && this.onGround && horizSpeed > 0.25;

    const bobTargetBlend = isMoving ? Math.min(horizSpeed / WALK_SPEED, 1.0) : 0;
    this.bobBlend +=
      (bobTargetBlend - this.bobBlend) * (1 - Math.exp(-10 * dt));

    if (this.stepCooldown > 0) {
      this.stepCooldown -= dt;
    }

    let bobOffsetY = 0;
    let bobOffsetX = 0;

    if (isMoving) {
      // One stride per PI radians -> vertical bob completes 1 full trough per stride
      const stepRate = 5.4 * Math.max(0.65, Math.min(speedRatio, 1.35));
      this.bobPhase += stepRate * dt;

      const currentStepCount = Math.floor(
        (this.bobPhase + Math.PI * 0.5) / Math.PI,
      );
      if (currentStepCount > this.lastStepCount && this.stepCooldown <= 0) {
        this.lastStepCount = currentStepCount;
        this.stepCooldown = 0.24;
        const surface = this.callbacks.getSurfaceAt(this.footPosition);
        this.callbacks.onFootstep(surface, Math.min(speedRatio, 1.25));
      }
    }

    if (state.settings.headBobEnabled && this.bobBlend > 0.005) {
      // Exact trough at bobPhase = n * PI + PI/2
      bobOffsetY =
        Math.sin(this.bobPhase * 2.0) * HEAD_BOB_AMPLITUDE * this.bobBlend;
      bobOffsetX =
        Math.cos(this.bobPhase) * HEAD_BOB_SWAY * this.bobBlend;
    }

    // 4. Apply camera & lagged pocket flashlight transforms
    this.syncCameraTransform(bobOffsetX, bobOffsetY);
    this.updateFlashlight(dt);
  }

  private resolveCollisions(studyUnlocked: boolean): void {
    // Capsule segment from lower sphere center to upper sphere center
    const segStartY = this.footPosition.y + CAPSULE_RADIUS;
    const segEndY = this.footPosition.y + CAPSULE_HEIGHT - CAPSULE_RADIUS;
    _capsuleSeg.start.set(this.footPosition.x, segStartY, this.footPosition.z);
    _capsuleSeg.end.set(this.footPosition.x, segEndY, this.footPosition.z);

    _tempBox.makeEmpty();
    _tempBox.expandByPoint(_capsuleSeg.start);
    _tempBox.expandByPoint(_capsuleSeg.end);
    _tempBox.expandByScalar(CAPSULE_RADIUS + 0.05);

    this.bvh.shapecast({
      intersectsBounds: (box) => box.intersectsBox(_tempBox),
      intersectsTriangle: (tri) => {
        const dist = tri.closestPointToSegment(
          _capsuleSeg,
          _triPoint,
          _capsulePoint,
        );
        if (dist < CAPSULE_RADIUS) {
          const depth = CAPSULE_RADIUS - dist;
          _tempVec.subVectors(_capsulePoint, _triPoint);
          const lenSq = _tempVec.lengthSq();
          if (lenSq > 1e-10) {
            _tempVec.divideScalar(Math.sqrt(lenSq));
          } else {
            _tempVec.set(0, 1, 0);
          }

          // Detect walkable floor/stair slope
          if (_tempVec.y > 0.55) {
            this.onGround = true;
            if (this.velocity.y < 0) {
              this.velocity.y = 0;
            }
          }

          _capsuleSeg.start.addScaledVector(_tempVec, depth);
          _capsuleSeg.end.addScaledVector(_tempVec, depth);
        }
      },
    });

    // Dynamic closed study door AABB barrier when locked
    if (!studyUnlocked && !this.studyDoorClosedCollider.isEmpty()) {
      // Project capsule midpoint onto door AABB
      _tempVec2
        .copy(_capsuleSeg.start)
        .add(_capsuleSeg.end)
        .multiplyScalar(0.5);
      this.studyDoorClosedCollider.clampPoint(_tempVec2, _doorClosest);
      _tempVec.subVectors(_tempVec2, _doorClosest);
      _tempVec.y = 0;
      const distSq = _tempVec.lengthSq();
      const minR = CAPSULE_RADIUS + 0.02;
      if (distSq < minR * minR) {
        const dist = Math.sqrt(distSq);
        if (dist > 1e-5) {
          _tempVec.divideScalar(dist);
        } else {
          _tempVec.set(0, 0, 1);
        }
        const push = minR - dist;
        _capsuleSeg.start.addScaledVector(_tempVec, push);
        _capsuleSeg.end.addScaledVector(_tempVec, push);
      }
    }

    this.footPosition.set(
      _capsuleSeg.start.x,
      _capsuleSeg.start.y - CAPSULE_RADIUS,
      _capsuleSeg.start.z,
    );
  }

  private syncCameraTransform(bobX: number, bobY: number): void {
    _euler.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.quaternion.setFromEuler(_euler);

    _right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    this.camera.position.set(
      this.footPosition.x + _right.x * bobX,
      this.footPosition.y + EYE_HEIGHT + bobY,
      this.footPosition.z + _right.z * bobX,
    );
  }

  private updateFlashlight(dt: number): void {
    this.camera.getWorldDirection(_camForward);
    _camRight.crossVectors(_camForward, _worldUp).normalize();
    _camUp.crossVectors(_camRight, _camForward).normalize();

    // Hand-held offset slightly right & below eye level
    _flashPos
      .copy(this.camera.position)
      .addScaledVector(_camRight, 0.19)
      .addScaledVector(_camUp, -0.16)
      .addScaledVector(_camForward, 0.08);

    // Frame-rate-independent rotational lag (lambda = 10)
    const lagFactor = 1 - Math.exp(-FLASHLIGHT_LAG_LAMBDA * dt);
    this.flashCurrentDir.lerp(_camForward, lagFactor).normalize();

    _flashTarget
      .copy(_flashPos)
      .addScaledVector(this.flashCurrentDir, 10.0);

    this.flashlight.position.copy(_flashPos);
    this.flashlight.target.position.copy(_flashTarget);
    this.flashlight.target.updateMatrixWorld();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.exitPointerLock();
    document.removeEventListener(
      'pointerlockchange',
      this.handlePointerLockChange,
    );
    document.removeEventListener(
      'pointerlockerror',
      this.handlePointerLockError,
    );
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleWindowBlur);
    window.removeEventListener('mousemove', this.handleMouseMove);
    this.canvas.removeEventListener(
      'pointerdown',
      this.handleCanvasPointerDown,
    );
    window.removeEventListener('pointermove', this.handleCanvasPointerMove);
    window.removeEventListener('pointerup', this.handleCanvasPointerUp);
    this.pressedKeys.clear();
  }
}
