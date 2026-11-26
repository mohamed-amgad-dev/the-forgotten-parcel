import * as THREE from 'three';
import { coopManager } from '../net/CoopManager';
import { useGameStore } from '../store/useGameStore';
import type {
  CoopSignalType,
  GameAct,
  PlayerZone,
  QaViewpointId,
  QualityTier,
} from '../types/game';
import { audioDirector } from './AudioDirector';
import { FPSController } from './FPSController';
import { InteractionSystem } from './InteractionSystem';
import { SceneLightingDirector } from './SceneLightingDirector';
import { RemotePlayersManager } from './world/RemotePlayersManager';
import { buildWorld, type WorldBuildResult } from './world/WorldBuilder';

export interface EnginePerfStats {
  fps: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  qualityTier: QualityTier;
  reflectorActive: boolean;
  pointerLocked: boolean;
}

// Pre-allocated hot-loop scratch vectors (ZERO allocations in tick())
const _playerPos = new THREE.Vector3();
const _listenerForward = new THREE.Vector3();
const _listenerUp = new THREE.Vector3(0, 1, 0);
const _titleLookAt = new THREE.Vector3(0, 2.2, -3.5);
const _epilogueCamTarget = new THREE.Vector3();
const _epilogueLookTarget = new THREE.Vector3();
const _epilogueCurrentLook = new THREE.Vector3();
const _posePosTuple: [number, number, number] = [0, 0, 0];
const _poseFlashDir = new THREE.Vector3();
const _poseFlashDirTuple: [number, number, number] = [0, 0, -1];
const _pingPos = new THREE.Vector3();
const _qaTeleportPos = new THREE.Vector3();

const TWIST_SILENCE_MS = 2500;

interface QaViewpointSpec {
  position: [number, number, number];
  yaw: number;
  pitch: number;
}

const QA_VIEWPOINTS: Record<QaViewpointId, QaViewpointSpec> = {
  // N1: Clear wide view of delivery scooter, wet puddles, fountain, and Building #14
  plaza_scooter: {
    position: [5.9, 0, 12.1],
    yaw: 0.39,
    pitch: 0.0,
  },
  // N2: Clear view of closed café «قهوة الرصيف» signboard, glass note, and bistro tables
  cafe_facade: {
    position: [-4.8, 0, -1.6],
    yaw: 1.51,
    pitch: 0.08,
  },
  // N3: Clear view of Building #14 entrance, plaque 14, and backlit Apt #3 2nd-floor window
  building14_window: {
    position: [0.8, 0, -2.2],
    yaw: 0.0,
    pitch: 0.2,
  },
  // N4: Inside Apt #3 living room (y = 3.6) facing old wooden radio, dining table, and tea cup
  apartment_radio: {
    position: [2.45, 3.6, -11.45],
    yaw: 0.46,
    pitch: -0.2,
  },
  // N5: Inside inner study room (y = 3.6) facing desk parcel, karim box, and open window over plaza
  study_desk: {
    position: [-1.15, 3.6, -12.55],
    yaw: 2.4,
    pitch: -0.22,
  },
};

export class GameEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly lighting: SceneLightingDirector;

  private world: WorldBuildResult | null = null;
  private controller: FPSController | null = null;
  private interaction: InteractionSystem | null = null;
  private remotePlayers: RemotePlayersManager | null = null;

  private unsubscribeStore: (() => void) | null = null;
  private unsubscribePing: (() => void) | null = null;
  private rafId: number | null = null;
  private twistTimerId: number | null = null;

  private initialized = false;
  private disposed = false;
  private lastFrameTime = 0;
  private elapsedTime = 0;
  private pingPruneTimer = 0;
  private lastZone: PlayerZone = 'exterior';
  private lastNearWindow = false;
  private lastAct: GameAct = 'BOOT';
  private epilogueFocused = false;
  private epilogueFocusBlend = 0;
  private activeTwistTimestamp: number | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const initialFov = useGameStore.getState().settings.fov;

    this.lighting = new SceneLightingDirector(
      canvas,
      initialFov,
      (tier: QualityTier) => {
        useGameStore.getState().setQualityTier(tier);
      },
    );
  }

  public async init(): Promise<void> {
    if (this.initialized || this.disposed) return;

    const store = useGameStore.getState();

    // 1. Build entire connected 5-node post-rain world
    this.world = buildWorld(this.lighting.scene, this.lighting.renderer);

    // 2. Register spatial audio anchors from built world
    audioDirector.setSpatialAnchors({
      fountain: this.world.fountainPosition,
      lamps: this.world.streetLamps.map((lamp) => lamp.headPosition),
      cafe: this.world.cafeHumPosition,
      radio: this.world.radioPosition,
      studyWindow: this.world.studyWindowPosition,
      deskWatch: this.world.parcelDeskMesh.getWorldPosition(new THREE.Vector3()),
    });
    audioDirector.setMasterVolume(store.settings.masterVolume);
    audioDirector.setTension(store.worldState.tensionLevel);
    audioDirector.setRadioFrequency(store.worldState.radioFrequency);

    // 3. Create InteractionSystem & FPSController
    this.interaction = new InteractionSystem(
      this.lighting.camera,
      this.world.interactables,
      {
        onExitPointerLock: () => this.exitPointerLock(),
        onFocusWindow: () => this.focusWindowForEpilogue(),
        onStartTwistSilence: () => this.triggerTwistSilenceSequence(),
      },
    );

    this.controller = new FPSController(
      this.canvas,
      this.lighting.camera,
      this.lighting.flashlight,
      this.world.colliderGeometry,
      this.world.studyDoorClosedCollider,
      this.world.spawnPosition,
      this.world.spawnYaw,
      {
        getSurfaceAt: (pos) =>
          this.world ? this.world.getSurfaceAt(pos) : 'wet_asphalt',
        onFootstep: (surface, speedRatio) => {
          audioDirector.triggerFootstep(surface, speedRatio);
        },
        onInteract: () => {
          this.interactWithHovered();
        },
        onToggleFlashlight: () => {
          this.toggleFlashlight();
        },
        onCoopSignal: (signalType: CoopSignalType) => {
          if (!this.controller) return;
          this.controller.getFootPosition(_playerPos);
          coopManager.sendSignal(signalType, [
            _playerPos.x,
            _playerPos.y,
            _playerPos.z,
          ]);
        },
      },
    );

    // 3b. Create remote co-op courier avatars & 3D ping visualizer
    this.remotePlayers = new RemotePlayersManager(this.lighting.scene);
    this.unsubscribePing = coopManager.onPingReceived((ping) => {
      if (this.disposed) return;
      const st = useGameStore.getState();
      const act = st.worldState.act;
      const inTwistSilence =
        st.worldState.twistSilenceStartedAt !== null &&
        !st.worldState.twistSilenceComplete;
      if (act === 'EPILOGUE' || inTwistSilence) return;
      _pingPos.set(ping.position[0], ping.position[1], ping.position[2]);
      audioDirector.playPingChime(_pingPos);
    });

    // 4. Sync discrete Zustand subscriptions (settings, audio, twist, resets)
    this.bindStoreSubscriptions();
    window.addEventListener('resize', this.handleResize);

    // 5. Bake static shadows and pre-compile all WebGL 2 shaders before TITLE
    this.lighting.bakeStaticShadows();
    await this.lighting.compileShaders();

    if (this.disposed) return;

    this.initialized = true;
    this.lastAct = 'TITLE';
    useGameStore.getState().setShaderCompiled(true);

    // 6. Start 60 FPS animation loop
    this.lastFrameTime = performance.now();
    this.rafId = requestAnimationFrame(this.tick);
  }

  private bindStoreSubscriptions(): void {
    this.unsubscribeStore = useGameStore.subscribe((state, prevState) => {
      if (this.disposed) return;

      // FOV updates
      if (state.settings.fov !== prevState.settings.fov) {
        this.lighting.setFov(state.settings.fov);
      }

      // Master volume updates
      if (state.settings.masterVolume !== prevState.settings.masterVolume) {
        audioDirector.setMasterVolume(state.settings.masterVolume);
      }

      // Flashlight toggle
      if (state.flashlightOn !== prevState.flashlightOn) {
        this.lighting.setFlashlightEnabled(state.flashlightOn);
      }

      // Tension level updates
      if (state.worldState.tensionLevel !== prevState.worldState.tensionLevel) {
        audioDirector.setTension(state.worldState.tensionLevel);
      }

      // Radio overlay & frequency updates
      const radioActive = state.activeOverlay === 'radio';
      const prevRadioActive = prevState.activeOverlay === 'radio';
      if (radioActive !== prevRadioActive) {
        audioDirector.setRadioOverlayActive(radioActive);
      }
      if (
        state.worldState.radioFrequency !== prevState.worldState.radioFrequency
      ) {
        audioDirector.setRadioFrequency(state.worldState.radioFrequency);
      }

      // Twist silence triggered (works whether invoked from 3D desk OR InspectionOverlay button)
      if (
        state.worldState.twistSilenceStartedAt !== null &&
        !state.worldState.twistSilenceComplete &&
        state.worldState.twistSilenceStartedAt !== this.activeTwistTimestamp
      ) {
        this.activeTwistTimestamp = state.worldState.twistSilenceStartedAt;
        this.triggerTwistSilenceSequence();
      }

      // Act transitions: TITLE -> ACT_1 (enter square) or reset -> TITLE
      const act = state.worldState.act;
      if (act !== this.lastAct) {
        const prevAct = this.lastAct;
        this.lastAct = act;

        if (prevAct === 'TITLE' && act === 'ACT_1' && this.world && this.controller) {
          this.epilogueFocused = false;
          this.epilogueFocusBlend = 0;
          this.controller.resetPose(
            this.world.spawnPosition,
            this.world.spawnYaw,
          );
          this.lighting.setFlashlightEnabled(state.flashlightOn);
        } else if (act === 'TITLE' && this.world && this.controller) {
          // Full game reset
          this.epilogueFocused = false;
          this.epilogueFocusBlend = 0;
          this.activeTwistTimestamp = null;
          if (this.twistTimerId !== null) {
            window.clearTimeout(this.twistTimerId);
            this.twistTimerId = null;
          }
          audioDirector.startWatchTicking(false);
          this.controller.resetPose(
            this.world.spawnPosition,
            this.world.spawnYaw,
          );
        } else if (act === 'EPILOGUE') {
          this.focusWindowForEpilogue();
        }
      }
    });
  }

  private triggerTwistSilenceSequence(): void {
    if (this.twistTimerId !== null) {
      window.clearTimeout(this.twistTimerId);
    }
    audioDirector.triggerTwistSilence(TWIST_SILENCE_MS / 1000);
    this.twistTimerId = window.setTimeout(() => {
      this.twistTimerId = null;
      if (this.disposed) return;
      useGameStore.getState().completeTwistSilence();
      audioDirector.startWatchTicking(true);
    }, TWIST_SILENCE_MS);
  }

  public requestPointerLock(): void {
    this.controller?.requestPointerLock();
  }

  public exitPointerLock(): void {
    this.controller?.exitPointerLock();
  }

  public setDragLookEnabled(enabled: boolean): void {
    this.controller?.setDragLookEnabled(enabled);
  }

  public toggleFlashlight(): void {
    useGameStore.getState().toggleFlashlight();
    audioDirector.playUiClick('flashlight');
  }

  public interactWithHovered(): void {
    this.interaction?.interactWithHovered();
  }

  public getLocalPlayerPosition(): [number, number, number] {
    if (!this.controller) {
      return [0, 0, 0];
    }
    this.controller.getFootPosition(_playerPos);
    return [_playerPos.x, _playerPos.y, _playerPos.z];
  }

  public teleportToQaViewpoint(viewpoint: QaViewpointId): void {
    const spec = QA_VIEWPOINTS[viewpoint];
    if (!spec || !this.controller) return;

    const store = useGameStore.getState();
    if (store.worldState.act === 'TITLE') {
      store.enterSquare();
    }
    if (store.activeOverlay !== 'none') {
      store.closeOverlay();
    }

    this.epilogueFocused = false;
    this.epilogueFocusBlend = 0;

    _qaTeleportPos.set(spec.position[0], spec.position[1], spec.position[2]);
    this.controller.teleportTo(_qaTeleportPos, spec.yaw, spec.pitch);
    this.lighting.setFlashlightEnabled(useGameStore.getState().flashlightOn);
  }

  public focusWindowForEpilogue(): void {
    if (!this.world) return;
    this.epilogueFocused = true;
    this.epilogueFocusBlend = 0;
    this.exitPointerLock();

    // Stand just behind the half-open study window looking down over the post-rain square
    _epilogueCamTarget.set(
      this.world.studyWindowPosition.x,
      this.world.studyWindowPosition.y + 0.15,
      this.world.studyWindowPosition.z - 0.65,
    );
    _epilogueLookTarget.set(
      this.world.fountainPosition.x,
      0.8,
      this.world.fountainPosition.z + 1.5,
    );
    this.lighting.camera
      .getWorldDirection(_epilogueCurrentLook)
      .multiplyScalar(8)
      .add(this.lighting.camera.position);
  }

  public getPerfStats(): EnginePerfStats {
    const info = this.lighting.renderer.info;
    return {
      fps: this.lighting.getSmoothedFps(),
      drawCalls: info.render.calls,
      triangles: info.render.triangles,
      geometries: info.memory.geometries,
      textures: info.memory.textures,
      qualityTier: this.lighting.getQualityTier(),
      reflectorActive: this.world ? this.world.reflector.isEnabled() : false,
      pointerLocked: this.controller ? this.controller.isPointerLocked() : false,
    };
  }

  private readonly handleResize = (): void => {
    if (this.disposed) return;
    const width = this.canvas.clientWidth || window.innerWidth;
    const height = this.canvas.clientHeight || window.innerHeight;
    this.lighting.setSize(width, height);
  };

  private readonly tick = (now: number): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.tick);

    const rawDt = Math.max(0, (now - this.lastFrameTime) / 1000);
    this.lastFrameTime = now;
    const dt = Math.min(rawDt, 0.05);
    this.elapsedTime += dt;

    if (!this.world || !this.controller || !this.interaction) return;

    const store = useGameStore.getState();
    const { worldState, activeOverlay } = store;
    const act = worldState.act;

    // 1. Update camera & player movement based on act
    if (act === 'BOOT' || act === 'TITLE') {
      // Gentle atmospheric orbit over the wet post-rain square looking toward
      // the stopped fountain, sodium streetlamps, and the single lit 2nd-floor window
      const orbitAngle = Math.sin(this.elapsedTime * 0.14) * 0.34;
      const radius = 12.2;
      const camX = Math.sin(orbitAngle) * radius;
      const camZ = 1.5 + Math.cos(orbitAngle) * radius;
      const camY = 2.45 + Math.sin(this.elapsedTime * 0.32) * 0.14;

      this.lighting.camera.position.set(camX, camY, camZ);
      this.lighting.camera.lookAt(_titleLookAt);
      this.lighting.setFlashlightEnabled(false);
    } else if (this.epilogueFocused || act === 'EPILOGUE') {
      // Smooth glide to study window looking down on the empty wet square
      this.epilogueFocusBlend = Math.min(1, this.epilogueFocusBlend + dt * 0.85);
      const ease = 1 - Math.exp(-3.2 * dt);
      this.lighting.camera.position.lerp(_epilogueCamTarget, ease);
      _epilogueCurrentLook.lerp(_epilogueLookTarget, ease);
      this.lighting.camera.lookAt(_epilogueCurrentLook);
      this.lighting.setFlashlightEnabled(false);
    } else {
      this.controller.update(dt);
    }

    // 2. Track player zone, surface, and acoustic occlusion
    this.controller.getFootPosition(_playerPos);
    const zone: PlayerZone =
      act === 'BOOT' || act === 'TITLE'
        ? 'exterior'
        : this.world.getZoneAt(_playerPos);
    const surface = this.world.getSurfaceAt(_playerPos);

    if (zone !== store.playerZone) {
      store.setPlayerZone(zone);
    }
    if (surface !== store.currentSurface) {
      store.setCurrentSurface(surface);
    }

    const nearStudyWindow =
      zone === 'study' &&
      _playerPos.distanceTo(this.world.studyWindowPosition) < 3.4;

    if (zone !== this.lastZone || nearStudyWindow !== this.lastNearWindow) {
      this.lastZone = zone;
      this.lastNearWindow = nearStudyWindow;
      audioDirector.setZone(zone, nearStudyWindow);
    }

    // 3. Update spatial Web Audio listener & synthesis ticks
    this.lighting.camera.getWorldDirection(_listenerForward);
    audioDirector.setListenerPose(
      this.lighting.camera.position,
      _listenerForward,
      _listenerUp,
    );
    audioDirector.update(dt);

    // 4. Update procedural world animations (wet ripples, lamps, study door, parcel desk)
    this.world.update(this.elapsedTime, dt, {
      studyDoorUnlocked: worldState.studyDoorUnlocked,
      parcelOpened: worldState.parcelOpened,
      epilogueChoice: worldState.epilogueChoice,
      tensionLevel: worldState.tensionLevel,
    });

    // 4b. Stream local co-op pose (zero-alloc) & update remote courier avatars + 3D pings
    if (
      store.sessionMeta.mode === 'coop' &&
      act !== 'BOOT' &&
      act !== 'TITLE'
    ) {
      _posePosTuple[0] = _playerPos.x;
      _posePosTuple[1] = _playerPos.y;
      _posePosTuple[2] = _playerPos.z;
      this.controller.getFlashlightDirection(_poseFlashDir);
      _poseFlashDirTuple[0] = _poseFlashDir.x;
      _poseFlashDirTuple[1] = _poseFlashDir.y;
      _poseFlashDirTuple[2] = _poseFlashDir.z;

      coopManager.sendPose({
        position: _posePosTuple,
        yaw: this.controller.getYaw(),
        pitch: this.controller.getPitch(),
        zone,
        flashlightOn: store.flashlightOn,
        flashlightDir: _poseFlashDirTuple,
      });
    }

    if (store.worldPings.length > 0) {
      this.pingPruneTimer += dt;
      if (this.pingPruneTimer >= 0.5) {
        this.pingPruneTimer = 0;
        store.pruneExpiredPings();
      }
    } else {
      this.pingPruneTimer = 0;
    }

    this.remotePlayers?.update(
      dt,
      this.elapsedTime,
      coopManager.getRemotePoseBuffer(),
      store.worldPings,
      act,
      this.lighting.camera.position,
    );

    // 5. Raycast interaction check (<= 20 interactable meshes, updates store only on change)
    this.interaction.update();

    // 6. Update atmosphere, fog density, reflector zone gate, adaptive quality & render
    const trackAdaptive =
      !document.hidden &&
      activeOverlay === 'none' &&
      act !== 'BOOT' &&
      act !== 'TITLE';

    this.lighting.updateAtmosphere(
      dt,
      act,
      zone,
      this.world.reflector,
      trackAdaptive,
    );

    this.lighting.render(dt, this.world.reflector, zone);
  };

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    if (this.twistTimerId !== null) {
      window.clearTimeout(this.twistTimerId);
      this.twistTimerId = null;
    }

    window.removeEventListener('resize', this.handleResize);
    this.unsubscribeStore?.();
    this.unsubscribeStore = null;

    this.unsubscribePing?.();
    this.unsubscribePing = null;

    this.remotePlayers?.dispose();
    this.remotePlayers = null;

    this.interaction?.dispose();
    this.interaction = null;

    this.controller?.dispose();
    this.controller = null;

    this.world?.dispose();
    this.world = null;

    audioDirector.dispose();
    this.lighting.dispose();
  }
}
