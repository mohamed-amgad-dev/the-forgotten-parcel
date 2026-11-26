import * as THREE from 'three';
import {
  BloomEffect,
  EffectComposer,
  EffectPass,
  RenderPass,
  SMAAEffect,
  ToneMappingEffect,
  ToneMappingMode,
  VignetteEffect,
} from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import type { GameAct, PlayerZone, QualityTier } from '../types/game';
import type { PlanarReflector } from './world/PlanarReflector';

const ACT_FOG_DENSITY: Record<GameAct, number> = {
  BOOT: 0.028,
  TITLE: 0.028,
  ACT_1: 0.028,
  ACT_2: 0.034,
  ACT_3: 0.041,
  TWIST: 0.045,
  EPILOGUE: 0.032,
};

const NIGHT_BG_HEX = '#071019';
const N8AO_TINT_HEX = '#0a1524';

export interface QualityChangeCallback {
  (tier: QualityTier): void;
}

export class SceneLightingDirector {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly composer: EffectComposer;
  public readonly flashlight: THREE.SpotLight;
  public readonly moonlight: THREE.DirectionalLight;
  public readonly hemisphereLight: THREE.HemisphereLight;

  private readonly renderPass: RenderPass;
  private readonly n8aoPass: N8AOPostPass;
  private readonly effectPass: EffectPass;
  private readonly bloomEffect: BloomEffect;
  private readonly vignetteEffect: VignetteEffect;
  private readonly toneMappingEffect: ToneMappingEffect;
  private readonly smaaEffect: SMAAEffect;
  private readonly fog: THREE.FogExp2;

  private envRenderTarget: THREE.WebGLRenderTarget | null = null;
  private qualityTier: QualityTier = 'high';
  private onQualityChange?: QualityChangeCallback;

  // Rolling FPS & adaptive quality state (2s windows, 3 consecutive drops < 48 FPS)
  private windowElapsed = 0;
  private windowFrames = 0;
  private lowFpsWindows = 0;
  private smoothedFps = 60;
  private adaptiveGraceElapsed = 0;

  // Smooth flashlight intensity damping
  private flashlightTargetIntensity = 2.6;

  constructor(
    canvas: HTMLCanvasElement,
    initialFov = 70,
    onQualityChange?: QualityChangeCallback,
  ) {
    this.onQualityChange = onQualityChange;

    const width = Math.max(canvas.clientWidth || window.innerWidth, 1);
    const height = Math.max(canvas.clientHeight || window.innerHeight, 1);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.setSize(width, height, false);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(NIGHT_BG_HEX);
    this.fog = new THREE.FogExp2(NIGHT_BG_HEX, ACT_FOG_DENSITY.TITLE);
    this.scene.fog = this.fog;

    this.camera = new THREE.PerspectiveCamera(
      initialFov,
      width / height,
      0.1,
      90,
    );

    // 1. Static 256px PMREM night environment (0.00 ms/frame)
    this.buildStaticNightEnvironment();

    // 2. Hemisphere sky/ground fill so night shadows stay legible
    this.hemisphereLight = new THREE.HemisphereLight('#1c2e42', '#090e14', 0.65);
    this.scene.add(this.hemisphereLight);

    // 3. Single static shadow-casting DirectionalLight (baked once at boot)
    this.moonlight = new THREE.DirectionalLight('#6b88ab', 0.45);
    this.moonlight.position.set(10, 22, 12);
    this.moonlight.target.position.set(0, 1, -4);
    this.moonlight.castShadow = true;
    this.moonlight.shadow.autoUpdate = false;
    this.moonlight.shadow.needsUpdate = true;
    this.moonlight.shadow.mapSize.set(1024, 1024);
    this.moonlight.shadow.camera.left = -18;
    this.moonlight.shadow.camera.right = 18;
    this.moonlight.shadow.camera.top = 18;
    this.moonlight.shadow.camera.bottom = -18;
    this.moonlight.shadow.camera.near = 2;
    this.moonlight.shadow.camera.far = 48;
    this.moonlight.shadow.normalBias = 0.08;
    this.moonlight.shadow.bias = -0.0005;
    this.scene.add(this.moonlight);
    this.scene.add(this.moonlight.target);

    // 4. Single dynamic shadow-casting SpotLight (player pocket flashlight)
    this.flashlight = new THREE.SpotLight(
      '#fff1d8',
      this.flashlightTargetIntensity,
      18,
      0.48,
      0.55,
      1.6,
    );
    this.flashlight.castShadow = true;
    this.flashlight.shadow.mapSize.set(1024, 1024);
    this.flashlight.shadow.normalBias = 0.06;
    this.flashlight.shadow.bias = -0.0005;
    this.flashlight.shadow.camera.near = 0.15;
    this.flashlight.shadow.camera.far = 18;
    this.flashlight.position.set(0, 1.5, 9);
    this.flashlight.target.position.set(0, 1.4, 5);
    this.scene.add(this.flashlight);
    this.scene.add(this.flashlight.target);

    // 5. Strict post-processing chain:
    // EffectComposer(HalfFloat, multisampling 0) -> RenderPass -> N8AOPostPass -> EffectPass(Bloom, Vignette, AGX, SMAA)
    this.composer = new EffectComposer(this.renderer, {
      multisampling: 0,
      frameBufferType: THREE.HalfFloatType,
    });

    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);

    this.n8aoPass = new N8AOPostPass(this.scene, this.camera, width, height);
    this.n8aoPass.configuration.halfRes = true;
    this.n8aoPass.setQualityMode('Medium');
    this.n8aoPass.configuration.color = new THREE.Color(N8AO_TINT_HEX);
    this.n8aoPass.configuration.aoRadius = 1.35;
    this.n8aoPass.configuration.distanceFalloff = 0.85;
    this.n8aoPass.configuration.intensity = 1.55;
    this.composer.addPass(this.n8aoPass);

    this.bloomEffect = new BloomEffect({
      mipmapBlur: true,
      luminanceThreshold: 1.0,
      luminanceSmoothing: 0.2,
      intensity: 0.75,
    });
    this.vignetteEffect = new VignetteEffect({
      offset: 0.35,
      darkness: 0.42,
    });
    this.toneMappingEffect = new ToneMappingEffect({
      mode: ToneMappingMode.AGX,
    });
    this.smaaEffect = new SMAAEffect();

    this.effectPass = new EffectPass(
      this.camera,
      this.bloomEffect,
      this.vignetteEffect,
      this.toneMappingEffect,
      this.smaaEffect,
    );
    this.composer.addPass(this.effectPass);
  }

  private buildStaticNightEnvironment(): void {
    const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    pmremGenerator.compileEquirectangularShader();

    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color('#09131e');

    const tempGeometries: THREE.BufferGeometry[] = [];
    const tempMaterials: THREE.Material[] = [];

    const addLightCard = (
      colorHex: string,
      intensity: number,
      pos: [number, number, number],
      lookAt: [number, number, number],
      scale: [number, number],
    ) => {
      const geo = new THREE.PlaneGeometry(scale[0], scale[1]);
      const mat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(colorHex).multiplyScalar(intensity),
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(pos[0], pos[1], pos[2]);
      mesh.lookAt(lookAt[0], lookAt[1], lookAt[2]);
      envScene.add(mesh);
      tempGeometries.push(geo);
      tempMaterials.push(mat);
    };

    // Cool overcast post-rain slate sky dome panel
    addLightCard('#16263a', 0.92, [0, 12, 0], [0, 0, 0], [26, 26]);
    // Dark damp ground bounce
    addLightCard('#080d14', 0.6, [0, -10, 0], [0, 0, 0], [28, 28]);
    // Warm sodium streetlamp cards around the perimeter
    addLightCard('#e89b48', 3.4, [-9, 5, 7], [0, 1, 0], [3.2, 3.2]);
    addLightCard('#e89b48', 3.2, [9, 5, 7], [0, 1, 0], [3.2, 3.2]);
    addLightCard('#ce713c', 2.6, [-9, 5, -7], [0, 1, 0], [3.0, 3.0]);
    // Warm 2nd-floor lit apartment window bounce
    addLightCard('#f2b86d', 3.8, [0, 5.5, -10], [0, 1, 0], [4.0, 2.6]);
    // Subtle cool cafe fridge accent
    addLightCard('#28648a', 1.8, [-11, 2.2, -2], [0, 1, 0], [3.0, 2.0]);

    // PMREMGenerator.fromScene produces a 256px prefiltered cubemap
    this.envRenderTarget = pmremGenerator.fromScene(envScene, 0.04);
    this.scene.environment = this.envRenderTarget.texture;
    this.scene.environmentIntensity = 0.7;

    for (const geo of tempGeometries) geo.dispose();
    for (const mat of tempMaterials) mat.dispose();
    pmremGenerator.dispose();
  }

  public async compileShaders(): Promise<void> {
    this.moonlight.shadow.needsUpdate = true;
    try {
      await this.renderer.compileAsync(this.scene, this.camera);
    } catch {
      // Fallback synchronous compile if WebGL driver rejects async parallel compile
      this.renderer.compile(this.scene, this.camera);
    }
  }

  public bakeStaticShadows(): void {
    this.moonlight.shadow.needsUpdate = true;
  }

  public setFov(fov: number): void {
    const clamped = Math.max(60, Math.min(90, fov));
    if (Math.abs(this.camera.fov - clamped) > 0.01) {
      this.camera.fov = clamped;
      this.camera.updateProjectionMatrix();
    }
  }

  public setFlashlightEnabled(enabled: boolean): void {
    this.flashlightTargetIntensity = enabled ? 2.6 : 0;
  }

  public setSize(width: number, height: number): void {
    const safeW = Math.max(Math.floor(width), 1);
    const safeH = Math.max(Math.floor(height), 1);
    this.camera.aspect = safeW / safeH;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.setSize(safeW, safeH, false);
    this.composer.setSize(safeW, safeH);
    this.n8aoPass.setSize(safeW, safeH);
  }

  public getQualityTier(): QualityTier {
    return this.qualityTier;
  }

  public getSmoothedFps(): number {
    return Math.round(this.smoothedFps);
  }

  public updateAtmosphere(
    dt: number,
    act: GameAct,
    playerZone: PlayerZone,
    reflector: PlanarReflector,
    trackAdaptiveQuality: boolean,
  ): void {
    // 1. Smoothly glide fog density across narrative acts
    const targetFog = ACT_FOG_DENSITY[act] ?? 0.028;
    const fogFactor = 1 - Math.exp(-1.5 * dt);
    this.fog.density += (targetFog - this.fog.density) * fogFactor;

    // 2. Smooth flashlight intensity transition (prevents jarring hard pop)
    const lightFactor = 1 - Math.exp(-18 * dt);
    this.flashlight.intensity +=
      (this.flashlightTargetIntensity - this.flashlight.intensity) *
      lightFactor;
    this.flashlight.visible = this.flashlight.intensity > 0.01;

    // 3. Enforce planar reflector off whenever player is indoors or on low tier
    const shouldReflect =
      playerZone === 'exterior' && this.qualityTier !== 'low';
    if (reflector.isEnabled() !== shouldReflect) {
      reflector.setEnabled(shouldReflect);
    }

    // 4. Rolling FPS & Adaptive Quality degradation
    if (dt > 0.0001) {
      const instantFps = 1 / dt;
      this.smoothedFps += (instantFps - this.smoothedFps) * 0.08;
    }

    if (!trackAdaptiveQuality) {
      this.windowElapsed = 0;
      this.windowFrames = 0;
      return;
    }

    // Give 3s grace period after boot before stepping down quality
    this.adaptiveGraceElapsed += dt;
    if (this.adaptiveGraceElapsed < 3.0) {
      return;
    }

    this.windowElapsed += dt;
    this.windowFrames += 1;

    if (this.windowElapsed >= 2.0) {
      const avgFps = this.windowFrames / this.windowElapsed;
      this.windowElapsed = 0;
      this.windowFrames = 0;

      if (avgFps < 48) {
        this.lowFpsWindows += 1;
        if (this.lowFpsWindows >= 3) {
          this.lowFpsWindows = 0;
          this.stepDownQuality(reflector);
        }
      } else {
        this.lowFpsWindows = 0;
      }
    }
  }

  private stepDownQuality(reflector: PlanarReflector): void {
    if (this.qualityTier === 'high') {
      this.qualityTier = 'medium';
      reflector.setResolution(256);
      this.n8aoPass.setQualityMode('Performance');
      this.onQualityChange?.('medium');
    } else if (this.qualityTier === 'medium') {
      this.qualityTier = 'low';
      reflector.setEnabled(false);
      this.n8aoPass.enabled = false;
      this.onQualityChange?.('low');
    }
  }

  public render(
    dt: number,
    reflector: PlanarReflector,
    playerZone: PlayerZone,
  ): void {
    if (playerZone === 'exterior' && reflector.isEnabled()) {
      reflector.render(this.scene, this.camera, 0);
    }
    this.composer.render(dt);
  }

  public dispose(): void {
    this.n8aoPass.dispose();
    this.bloomEffect.dispose();
    this.vignetteEffect.dispose();
    this.toneMappingEffect.dispose();
    this.smaaEffect.dispose();
    this.effectPass.dispose();
    this.renderPass.dispose();
    this.composer.dispose();

    if (this.envRenderTarget) {
      this.envRenderTarget.dispose();
      this.envRenderTarget = null;
    }
    this.scene.environment = null;
    this.renderer.dispose();
  }
}
