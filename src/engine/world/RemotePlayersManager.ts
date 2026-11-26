import * as THREE from 'three';
import { COOP_MAX_PLAYERS } from '../../store/useGameStore';
import type {
  CoopWorldPing,
  GameAct,
  PlayerSnapshot,
} from '../../types/game';
import { REFLECTION_LAYER } from './PlanarReflector';

const MAX_REMOTE_PLAYERS = Math.max(1, COOP_MAX_PLAYERS - 1);
const MAX_WORLD_PINGS = 8;
const POSE_SMOOTH_LAMBDA = 12.0;
const FLASHLIGHT_INTENSITY_LAMBDA = 10.0;
const TELEPORT_SNAP_DIST_SQ = 25.0; // > 5m snaps immediately
const WALK_SPEED_THRESHOLD = 0.12;
const SPOTLIGHT_MAX_INTENSITY = 3.6;
const BEAM_LENGTH = 5.6;
const BEAM_PEAK_OPACITY = 0.36;

// Pre-allocated scratch math objects (ZERO per-frame allocations in update())
const _targetPos = new THREE.Vector3();
const _targetFlashDir = new THREE.Vector3();
const _flashWorldPos = new THREE.Vector3();
const _flashTargetPos = new THREE.Vector3();
const _localFlashDir = new THREE.Vector3();
const _invRootQuat = new THREE.Quaternion();
const _beamQuat = new THREE.Quaternion();
const _negZ = new THREE.Vector3(0, 0, -1);
const _seenPlayerIds = new Set<string>();

interface RemoteAvatarRig {
  playerId: string;
  root: THREE.Group;
  bodyGroup: THREE.Group;
  headGroup: THREE.Group;
  leftLegPivot: THREE.Group;
  rightLegPivot: THREE.Group;
  leftArmPivot: THREE.Group;
  rightArmPivot: THREE.Group;
  flashlightMount: THREE.Group;
  beamMesh: THREE.Mesh;
  beamMaterial: THREE.ShaderMaterial;
  lensMaterial: THREE.MeshStandardMaterial;
  accentMaterial: THREE.MeshStandardMaterial;
  spotLight: THREE.SpotLight;
  spotTarget: THREE.Object3D;
  nameSprite: THREE.Sprite;
  nameCanvas: HTMLCanvasElement;
  nameTexture: THREE.CanvasTexture;
  nameMaterial: THREE.SpriteMaterial;
  lastTagName: string;
  lastTagColor: string;
  lastTagSpeaking: boolean;
  // Smoothed state
  initialized: boolean;
  smoothedPos: THREE.Vector3;
  smoothedYaw: number;
  smoothedPitch: number;
  smoothedFlashDir: THREE.Vector3;
  smoothedFlashIntensity: number;
  smoothedSpeed: number;
  walkPhase: number;
  idlePhase: number;
}

interface PingVisualSlot {
  group: THREE.Group;
  outerRing: THREE.Mesh;
  innerRing: THREE.Mesh;
  outerMat: THREE.MeshBasicMaterial;
  innerMat: THREE.MeshBasicMaterial;
  inUse: boolean;
}

function shortestAngleDelta(from: number, to: number): number {
  let diff = (to - from + Math.PI) % (Math.PI * 2);
  if (diff < 0) diff += Math.PI * 2;
  return diff - Math.PI;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(
      size / 2,
      size / 2,
      size * 0.08,
      size / 2,
      size / 2,
      size * 0.48,
    );
    grad.addColorStop(0, 'rgba(3, 6, 10, 0.72)');
    grad.addColorStop(0.55, 'rgba(3, 6, 10, 0.34)');
    grad.addColorStop(1, 'rgba(3, 6, 10, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createFlashlightBeamMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color('#ffe9c6') },
      uOpacity: { value: BEAM_PEAK_OPACITY },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      void main() {
        float ndotv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
        float fresnel = pow(ndotv, 1.25);
        // vUv.y = 1.0 at lens apex, 0.0 at far cone rim
        float nearFade = smoothstep(1.0, 0.92, vUv.y);
        float farFade = pow(clamp(vUv.y, 0.0, 1.0), 1.35);
        float alpha = fresnel * nearFade * farFade * uOpacity;
        gl_FragColor = vec4(uColor * alpha, alpha);
      }
    `,
  });
}

function drawNameTagCanvas(
  canvas: HTMLCanvasElement,
  name: string,
  accentColor: string,
  isSpeaking: boolean,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const label = (name || 'Courier').slice(0, 20);
  ctx.font = '600 26px "Cairo", "Segoe UI", system-ui, sans-serif';
  const textWidth = Math.min(w - 58, Math.ceil(ctx.measureText(label).width));
  const pillW = Math.max(92, textWidth + 46);
  const pillH = 44;
  const pillX = (w - pillW) * 0.5;
  const pillY = (h - pillH) * 0.5;
  const r = 14;

  // Translucent dark slate pill
  ctx.beginPath();
  ctx.moveTo(pillX + r, pillY);
  ctx.lineTo(pillX + pillW - r, pillY);
  ctx.quadraticCurveTo(pillX + pillW, pillY, pillX + pillW, pillY + r);
  ctx.lineTo(pillX + pillW, pillY + pillH - r);
  ctx.quadraticCurveTo(
    pillX + pillW,
    pillY + pillH,
    pillX + pillW - r,
    pillY + pillH,
  );
  ctx.lineTo(pillX + r, pillY + pillH);
  ctx.quadraticCurveTo(pillX, pillY + pillH, pillX, pillY + pillH - r);
  ctx.lineTo(pillX, pillY + r);
  ctx.quadraticCurveTo(pillX, pillY, pillX + r, pillY);
  ctx.closePath();

  ctx.fillStyle = 'rgba(10, 14, 21, 0.72)';
  ctx.fill();
  ctx.lineWidth = isSpeaking ? 2.2 : 1.25;
  ctx.strokeStyle = isSpeaking ? accentColor : 'rgba(220, 228, 240, 0.22)';
  ctx.stroke();

  // Courier color / speaking dot
  const dotX = pillX + 20;
  const dotY = h * 0.5;
  ctx.beginPath();
  ctx.arc(dotX, dotY, isSpeaking ? 6.5 : 5, 0, Math.PI * 2);
  ctx.fillStyle = accentColor;
  ctx.fill();

  if (isSpeaking) {
    ctx.beginPath();
    ctx.arc(dotX, dotY, 10, 0, Math.PI * 2);
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  // Name text
  ctx.fillStyle = '#eef2f6';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, pillX + 34, h * 0.5 + 1, pillW - 44);
}

/**
 * Renders up to 3 remote co-op courier avatars with expressive grounded silhouettes,
 * live moving non-shadow-casting pocket flashlights + volumetric beams, wet puddle
 * reflections (REFLECTION_LAYER = 1), procedural walk/idle animation, atmospheric
 * name tags, and 3D world ping ripples.
 */
export class RemotePlayersManager {
  private readonly scene: THREE.Scene;
  private readonly root = new THREE.Group();
  private readonly avatars = new Map<string, RemoteAvatarRig>();
  private readonly pingSlots: PingVisualSlot[] = [];

  // Shared geometries & base materials (disposed cleanly in dispose())
  private readonly sharedGeometries: THREE.BufferGeometry[] = [];
  private readonly sharedMaterials: THREE.Material[] = [];
  private readonly contactShadowTex: THREE.CanvasTexture;

  private readonly coatMat: THREE.MeshStandardMaterial;
  private readonly trouserMat: THREE.MeshStandardMaterial;
  private readonly bootMat: THREE.MeshStandardMaterial;
  private readonly satchelMat: THREE.MeshStandardMaterial;
  private readonly skinMat: THREE.MeshStandardMaterial;
  private readonly flashlightBodyMat: THREE.MeshStandardMaterial;
  private readonly contactShadowMat: THREE.MeshBasicMaterial;

  // Shared geometry primitives
  private readonly shadowDiscGeo: THREE.CircleGeometry;
  private readonly torsoGeo: THREE.CylinderGeometry;
  private readonly coatSkirtGeo: THREE.CylinderGeometry;
  private readonly shouldersGeo: THREE.CapsuleGeometry;
  private readonly collarGeo: THREE.TorusGeometry;
  private readonly stripeGeo: THREE.BoxGeometry;
  private readonly headGeo: THREE.SphereGeometry;
  private readonly hoodGeo: THREE.SphereGeometry;
  private readonly legGeo: THREE.CylinderGeometry;
  private readonly bootGeo: THREE.BoxGeometry;
  private readonly armGeo: THREE.CylinderGeometry;
  private readonly satchelGeo: THREE.BoxGeometry;
  private readonly strapGeo: THREE.BoxGeometry;
  private readonly flashBodyGeo: THREE.CylinderGeometry;
  private readonly flashLensGeo: THREE.CircleGeometry;
  private readonly beamGeo: THREE.ConeGeometry;
  private readonly pingOuterGeo: THREE.RingGeometry;
  private readonly pingInnerGeo: THREE.RingGeometry;

  private avatarIndexCounter = 0;
  private disposed = false;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.root.name = 'CoopRemotePlayersRoot';
    this.scene.add(this.root);

    this.contactShadowTex = createContactShadowTexture();

    // Shared wet-night courier materials
    this.coatMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#1b222c',
        roughness: 0.42,
        metalness: 0.08,
      }),
    );
    this.trouserMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#14181f',
        roughness: 0.62,
        metalness: 0.04,
      }),
    );
    this.bootMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#0e1014',
        roughness: 0.36,
        metalness: 0.12,
      }),
    );
    this.satchelMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#2c221b',
        roughness: 0.56,
        metalness: 0.06,
      }),
    );
    this.skinMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#8f725c',
        roughness: 0.72,
        metalness: 0.02,
      }),
    );
    this.flashlightBodyMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#262b33',
        roughness: 0.35,
        metalness: 0.75,
      }),
    );
    this.contactShadowMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        map: this.contactShadowTex,
        transparent: true,
        depthWrite: false,
        opacity: 0.85,
      }),
    );

    // Shared geometries
    this.shadowDiscGeo = this.trackGeo(new THREE.CircleGeometry(0.46, 20));
    this.shadowDiscGeo.rotateX(-Math.PI / 2);

    this.torsoGeo = this.trackGeo(new THREE.CylinderGeometry(0.19, 0.22, 0.58, 12));
    this.coatSkirtGeo = this.trackGeo(new THREE.CylinderGeometry(0.215, 0.26, 0.36, 12, 1, false));
    this.shouldersGeo = this.trackGeo(new THREE.CapsuleGeometry(0.11, 0.28, 6, 10));
    this.shouldersGeo.rotateZ(Math.PI / 2);

    this.collarGeo = this.trackGeo(new THREE.TorusGeometry(0.115, 0.032, 8, 16));
    this.collarGeo.rotateX(Math.PI / 2);

    this.stripeGeo = this.trackGeo(new THREE.BoxGeometry(0.065, 0.026, 0.14));
    this.headGeo = this.trackGeo(new THREE.SphereGeometry(0.115, 14, 12));
    this.hoodGeo = this.trackGeo(
      new THREE.SphereGeometry(0.128, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.62),
    );

    this.legGeo = this.trackGeo(new THREE.CylinderGeometry(0.072, 0.058, 0.68, 10));
    this.bootGeo = this.trackGeo(new THREE.BoxGeometry(0.11, 0.1, 0.23));
    this.armGeo = this.trackGeo(new THREE.CylinderGeometry(0.052, 0.044, 0.52, 10));

    this.satchelGeo = this.trackGeo(new THREE.BoxGeometry(0.09, 0.26, 0.32));
    this.strapGeo = this.trackGeo(new THREE.BoxGeometry(0.045, 0.62, 0.025));

    // Pocket flashlight aligned along -Z
    this.flashBodyGeo = this.trackGeo(new THREE.CylinderGeometry(0.022, 0.026, 0.19, 10));
    this.flashBodyGeo.rotateX(Math.PI / 2);
    this.flashLensGeo = this.trackGeo(new THREE.CircleGeometry(0.021, 12));
    this.flashLensGeo.rotateY(Math.PI);

    // Open volumetric beam cone: apex at origin, extending along -Z
    this.beamGeo = this.trackGeo(
      new THREE.ConeGeometry(1.12, BEAM_LENGTH, 18, 1, true),
    );
    // Default ConeGeometry has apex at +H/2, base at -H/2 along Y.
    // RotateX(-PI/2) puts apex at -Z? Let's verify:
    // (0, +H/2, 0) rotated around X by +PI/2 -> (0, 0, +H/2), base at (0, 0, -H/2).
    // Then translate(0, 0, -H/2) puts apex at (0, 0, 0) and base at (0, 0, -H)!
    this.beamGeo.rotateX(Math.PI / 2);
    this.beamGeo.translate(0, 0, -BEAM_LENGTH * 0.5);

    this.pingOuterGeo = this.trackGeo(new THREE.RingGeometry(0.42, 0.5, 28));
    this.pingOuterGeo.rotateX(-Math.PI / 2);
    this.pingInnerGeo = this.trackGeo(new THREE.RingGeometry(0.18, 0.24, 24));
    this.pingInnerGeo.rotateX(-Math.PI / 2);

    // Pre-allocate pooled 3D ping rings (zero allocations during gameplay)
    for (let i = 0; i < MAX_WORLD_PINGS; i++) {
      const group = new THREE.Group();
      group.visible = false;

      const outerMat = new THREE.MeshBasicMaterial({
        color: '#e89b48',
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const innerMat = new THREE.MeshBasicMaterial({
        color: '#ffe9c6',
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });

      const outerRing = new THREE.Mesh(this.pingOuterGeo, outerMat);
      const innerRing = new THREE.Mesh(this.pingInnerGeo, innerMat);
      innerRing.position.y = 0.015;
      group.add(outerRing, innerRing);
      this.root.add(group);

      this.pingSlots.push({
        group,
        outerRing,
        innerRing,
        outerMat,
        innerMat,
        inUse: false,
      });
    }
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.sharedGeometries.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.sharedMaterials.push(mat);
    return mat;
  }

  private createAvatarRig(snapshot: PlayerSnapshot): RemoteAvatarRig {
    const accentColor = snapshot.color || '#58a6c8';
    const root = new THREE.Group();
    root.name = `RemoteCourier_${snapshot.id}`;

    // Grounded fake-AO contact shadow (layer 0 only)
    const shadowDisc = new THREE.Mesh(this.shadowDiscGeo, this.contactShadowMat);
    shadowDisc.position.y = 0.015;
    root.add(shadowDisc);

    // Per-player accent material (subtle reflective courier trim)
    const accentMaterial = new THREE.MeshStandardMaterial({
      color: accentColor,
      emissive: accentColor,
      emissiveIntensity: 0.35,
      roughness: 0.35,
      metalness: 0.15,
    });

    const lensMaterial = new THREE.MeshStandardMaterial({
      color: '#fff4dc',
      emissive: '#ffe9c6',
      emissiveIntensity: 3.0,
      roughness: 0.12,
      toneMapped: false,
    });

    const beamMaterial = createFlashlightBeamMaterial();

    // Articulated upper body group (bobs/breathes)
    const bodyGroup = new THREE.Group();
    bodyGroup.position.y = 0.74;
    root.add(bodyGroup);

    // Trenchcoat torso + hem + shoulders + collar
    const torso = new THREE.Mesh(this.torsoGeo, this.coatMat);
    torso.position.y = 0.44;
    torso.layers.enable(REFLECTION_LAYER);
    bodyGroup.add(torso);

    const coatSkirt = new THREE.Mesh(this.coatSkirtGeo, this.coatMat);
    coatSkirt.position.y = 0.05;
    coatSkirt.layers.enable(REFLECTION_LAYER);
    bodyGroup.add(coatSkirt);

    const shoulders = new THREE.Mesh(this.shouldersGeo, this.coatMat);
    shoulders.position.y = 0.68;
    shoulders.layers.enable(REFLECTION_LAYER);
    bodyGroup.add(shoulders);

    const collar = new THREE.Mesh(this.collarGeo, accentMaterial);
    collar.position.set(0, 0.74, 0);
    collar.layers.enable(REFLECTION_LAYER);
    bodyGroup.add(collar);

    // Reflective shoulder courier stripes
    const leftStripe = new THREE.Mesh(this.stripeGeo, accentMaterial);
    leftStripe.position.set(-0.2, 0.73, 0);
    leftStripe.layers.enable(REFLECTION_LAYER);
    const rightStripe = new THREE.Mesh(this.stripeGeo, accentMaterial);
    rightStripe.position.set(0.2, 0.73, 0);
    rightStripe.layers.enable(REFLECTION_LAYER);
    bodyGroup.add(leftStripe, rightStripe);

    // Crossbody delivery satchel on left hip + diagonal chest strap
    const satchel = new THREE.Mesh(this.satchelGeo, this.satchelMat);
    satchel.position.set(-0.25, 0.14, 0.04);
    satchel.rotation.z = 0.08;
    satchel.layers.enable(REFLECTION_LAYER);
    bodyGroup.add(satchel);

    const strapFront = new THREE.Mesh(this.strapGeo, this.satchelMat);
    strapFront.position.set(-0.02, 0.44, -0.19);
    strapFront.rotation.z = -0.62;
    bodyGroup.add(strapFront);

    // Head + raised rain hood silhouette
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 0.87, 0);
    const headMesh = new THREE.Mesh(this.headGeo, this.skinMat);
    headMesh.layers.enable(REFLECTION_LAYER);
    const hoodMesh = new THREE.Mesh(this.hoodGeo, this.coatMat);
    hoodMesh.position.set(0, 0.015, 0.015);
    hoodMesh.rotation.x = -0.22;
    hoodMesh.layers.enable(REFLECTION_LAYER);
    headGroup.add(headMesh, hoodMesh);
    bodyGroup.add(headGroup);

    // Legs (pivot at hip y = 0.74)
    const leftLegPivot = new THREE.Group();
    leftLegPivot.position.set(-0.1, 0.74, 0);
    const leftLeg = new THREE.Mesh(this.legGeo, this.trouserMat);
    leftLeg.position.y = -0.34;
    const leftBoot = new THREE.Mesh(this.bootGeo, this.bootMat);
    leftBoot.position.set(0, -0.69, -0.04);
    leftLegPivot.add(leftLeg, leftBoot);
    root.add(leftLegPivot);

    const rightLegPivot = new THREE.Group();
    rightLegPivot.position.set(0.1, 0.74, 0);
    const rightLeg = new THREE.Mesh(this.legGeo, this.trouserMat);
    rightLeg.position.y = -0.34;
    const rightBoot = new THREE.Mesh(this.bootGeo, this.bootMat);
    rightBoot.position.set(0, -0.69, -0.04);
    rightLegPivot.add(rightLeg, rightBoot);
    root.add(rightLegPivot);

    // Left arm (swings naturally opposite right leg)
    const leftArmPivot = new THREE.Group();
    leftArmPivot.position.set(-0.26, 0.67, 0);
    const leftArm = new THREE.Mesh(this.armGeo, this.coatMat);
    leftArm.position.y = -0.24;
    leftArmPivot.add(leftArm);
    bodyGroup.add(leftArmPivot);

    // Right arm holding pocket flashlight
    const rightArmPivot = new THREE.Group();
    rightArmPivot.position.set(0.26, 0.65, 0);
    const rightArm = new THREE.Mesh(this.armGeo, this.coatMat);
    rightArm.position.set(0, -0.18, -0.1);
    rightArm.rotation.x = Math.PI * 0.32;
    rightArmPivot.add(rightArm);

    // Flashlight mount at right hand
    const flashlightMount = new THREE.Group();
    flashlightMount.position.set(0.01, -0.26, -0.24);
    rightArmPivot.add(flashlightMount);

    const flashBody = new THREE.Mesh(this.flashBodyGeo, this.flashlightBodyMat);
    flashlightMount.add(flashBody);

    const flashLens = new THREE.Mesh(this.flashLensGeo, lensMaterial);
    flashLens.position.set(0, 0, -0.098);
    flashLens.layers.enable(REFLECTION_LAYER);
    flashlightMount.add(flashLens);

    const beamMesh = new THREE.Mesh(this.beamGeo, beamMaterial);
    beamMesh.position.set(0, 0, -0.1);
    beamMesh.renderOrder = 3;
    beamMesh.layers.enable(REFLECTION_LAYER);
    flashlightMount.add(beamMesh);

    bodyGroup.add(rightArmPivot);

    // Real dynamic non-shadow-casting SpotLight (strictly castShadow = false!)
    const spotLight = new THREE.SpotLight(
      0xffe9c6,
      snapshot.flashlightOn ? SPOTLIGHT_MAX_INTENSITY : 0,
      18,
      0.5,
      0.55,
      1.5,
    );
    spotLight.castShadow = false;
    const spotTarget = new THREE.Object3D();
    spotLight.target = spotTarget;
    this.root.add(spotLight, spotTarget);

    // Subtle atmospheric floating name tag (layer 0 only)
    const nameCanvas = document.createElement('canvas');
    nameCanvas.width = 256;
    nameCanvas.height = 64;
    drawNameTagCanvas(
      nameCanvas,
      snapshot.name,
      accentColor,
      Boolean(snapshot.isSpeaking),
    );
    const nameTexture = new THREE.CanvasTexture(nameCanvas);
    nameTexture.minFilter = THREE.LinearFilter;
    nameTexture.magFilter = THREE.LinearFilter;
    nameTexture.needsUpdate = true;

    const nameMaterial = new THREE.SpriteMaterial({
      map: nameTexture,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      opacity: 0.9,
    });
    const nameSprite = new THREE.Sprite(nameMaterial);
    nameSprite.position.set(0, 1.92, 0);
    nameSprite.scale.set(0.95, 0.24, 1);
    root.add(nameSprite);

    this.root.add(root);

    const rig: RemoteAvatarRig = {
      playerId: snapshot.id,
      root,
      bodyGroup,
      headGroup,
      leftLegPivot,
      rightLegPivot,
      leftArmPivot,
      rightArmPivot,
      flashlightMount,
      beamMesh,
      beamMaterial,
      lensMaterial,
      accentMaterial,
      spotLight,
      spotTarget,
      nameSprite,
      nameCanvas,
      nameTexture,
      nameMaterial,
      lastTagName: snapshot.name,
      lastTagColor: accentColor,
      lastTagSpeaking: Boolean(snapshot.isSpeaking),
      initialized: false,
      smoothedPos: new THREE.Vector3(),
      smoothedYaw: snapshot.yaw,
      smoothedPitch: snapshot.pitch,
      smoothedFlashDir: new THREE.Vector3(
        snapshot.flashlightDir[0],
        snapshot.flashlightDir[1],
        snapshot.flashlightDir[2],
      ).normalize(),
      smoothedFlashIntensity: snapshot.flashlightOn
        ? SPOTLIGHT_MAX_INTENSITY
        : 0,
      smoothedSpeed: 0,
      walkPhase: 0,
      idlePhase: this.avatarIndexCounter++ * 2.1,
    };

    return rig;
  }

  private disposeAvatarRig(rig: RemoteAvatarRig): void {
    this.root.remove(rig.root);
    this.root.remove(rig.spotLight);
    this.root.remove(rig.spotTarget);
    rig.beamMaterial.dispose();
    rig.lensMaterial.dispose();
    rig.accentMaterial.dispose();
    rig.nameTexture.dispose();
    rig.nameMaterial.dispose();
  }

  public update(
    dt: number,
    elapsedTime: number,
    remotePlayers: ReadonlyMap<string, PlayerSnapshot>,
    activePings: readonly CoopWorldPing[],
    act: GameAct,
    localCameraPos: THREE.Vector3,
  ): void {
    if (this.disposed) return;

    const safeDt = Math.min(Math.max(dt, 0.0001), 0.05);
    const smoothAlpha = 1 - Math.exp(-POSE_SMOOTH_LAMBDA * safeDt);
    const flashAlpha = 1 - Math.exp(-FLASHLIGHT_INTENSITY_LAMBDA * safeDt);
    const hideAvatars = act === 'BOOT' || act === 'TITLE';
    const hideNameTags =
      hideAvatars || act === 'TWIST' || act === 'EPILOGUE';
    const suppressFlashlights = hideAvatars || act === 'EPILOGUE';

    _seenPlayerIds.clear();

    // 1. Update / spawn up to MAX_REMOTE_PLAYERS avatars
    let count = 0;
    remotePlayers.forEach((snap, id) => {
      if (snap.isLocal) return;
      if (count >= MAX_REMOTE_PLAYERS && !this.avatars.has(id)) return;
      count++;
      _seenPlayerIds.add(id);

      let rig = this.avatars.get(id);
      if (!rig) {
        rig = this.createAvatarRig(snap);
        this.avatars.set(id, rig);
      }

      rig.root.visible = !hideAvatars;
      if (hideAvatars) {
        rig.spotLight.intensity = 0;
        return;
      }

      _targetPos.set(snap.position[0], snap.position[1], snap.position[2]);
      _targetFlashDir.set(
        snap.flashlightDir[0],
        snap.flashlightDir[1],
        snap.flashlightDir[2],
      );
      if (_targetFlashDir.lengthSq() < 1e-5) {
        _targetFlashDir.set(-Math.sin(snap.yaw), 0, -Math.cos(snap.yaw));
      } else {
        _targetFlashDir.normalize();
      }

      const distSq = rig.smoothedPos.distanceToSquared(_targetPos);
      if (!rig.initialized || distSq > TELEPORT_SNAP_DIST_SQ) {
        rig.smoothedPos.copy(_targetPos);
        rig.smoothedYaw = snap.yaw;
        rig.smoothedPitch = snap.pitch;
        rig.smoothedFlashDir.copy(_targetFlashDir);
        rig.smoothedSpeed = 0;
        rig.initialized = true;
      } else {
        const prevX = rig.smoothedPos.x;
        const prevZ = rig.smoothedPos.z;
        rig.smoothedPos.lerp(_targetPos, smoothAlpha);

        const moveX = rig.smoothedPos.x - prevX;
        const moveZ = rig.smoothedPos.z - prevZ;
        const instSpeed = Math.hypot(moveX, moveZ) / safeDt;
        rig.smoothedSpeed += (instSpeed - rig.smoothedSpeed) * smoothAlpha;

        rig.smoothedYaw +=
          shortestAngleDelta(rig.smoothedYaw, snap.yaw) * smoothAlpha;
        rig.smoothedPitch += (snap.pitch - rig.smoothedPitch) * smoothAlpha;
        rig.smoothedFlashDir
          .lerp(_targetFlashDir, smoothAlpha)
          .normalize();
      }

      // Position & yaw on avatar root
      rig.root.position.copy(rig.smoothedPos);
      rig.root.rotation.y = rig.smoothedYaw;

      // Natural procedural walking vs idle breathing animation
      const isWalking = rig.smoothedSpeed > WALK_SPEED_THRESHOLD;
      const walkBlend = isWalking
        ? Math.min(1.0, (rig.smoothedSpeed - WALK_SPEED_THRESHOLD) / 1.8)
        : 0;

      if (isWalking) {
        rig.walkPhase += safeDt * (4.8 + Math.min(rig.smoothedSpeed, 3.6) * 2.1);
      }

      const strideSin = Math.sin(rig.walkPhase);
      const strideBob = Math.abs(Math.sin(rig.walkPhase)) * 0.032 * walkBlend;
      const breathBob =
        Math.sin(elapsedTime * 1.85 + rig.idlePhase) * 0.011 * (1 - walkBlend);

      rig.bodyGroup.position.y = 0.74 + strideBob + breathBob;
      rig.bodyGroup.rotation.z = strideSin * 0.028 * walkBlend;

      const legSwing = strideSin * 0.46 * walkBlend;
      rig.leftLegPivot.rotation.x = legSwing;
      rig.rightLegPivot.rotation.x = -legSwing;
      rig.leftArmPivot.rotation.x = -legSwing * 0.65;

      // Head follows remote pitch gently
      rig.headGroup.rotation.x = Math.max(
        -0.55,
        Math.min(0.55, rig.smoothedPitch * 0.72),
      );

      // Smooth pocket flashlight intensity & live aiming
      const targetIntensity =
        !suppressFlashlights && snap.flashlightOn
          ? SPOTLIGHT_MAX_INTENSITY
          : 0;
      rig.smoothedFlashIntensity +=
        (targetIntensity - rig.smoothedFlashIntensity) * flashAlpha;

      const intensityRatio = rig.smoothedFlashIntensity / SPOTLIGHT_MAX_INTENSITY;
      rig.spotLight.intensity = rig.smoothedFlashIntensity;
      rig.lensMaterial.emissiveIntensity = 0.15 + intensityRatio * 3.45;
      rig.beamMesh.visible = intensityRatio > 0.02;
      rig.beamMaterial.uniforms.uOpacity.value =
        BEAM_PEAK_OPACITY * intensityRatio;

      // Align flashlight mount in local avatar space to point along smoothedFlashDir
      _invRootQuat.copy(rig.root.quaternion).invert();
      _localFlashDir.copy(rig.smoothedFlashDir).applyQuaternion(_invRootQuat).normalize();
      _beamQuat.setFromUnitVectors(_negZ, _localFlashDir);
      rig.flashlightMount.quaternion.copy(_beamQuat);

      // Update SpotLight world position & target (zero alloc)
      rig.root.updateMatrixWorld(false);
      rig.flashlightMount.getWorldPosition(_flashWorldPos);
      _flashTargetPos
        .copy(_flashWorldPos)
        .addScaledVector(rig.smoothedFlashDir, 10.0);
      rig.spotLight.position.copy(_flashWorldPos);
      rig.spotTarget.position.copy(_flashTargetPos);
      rig.spotTarget.updateMatrixWorld();

      // Accent color & name tag refresh only when changed
      const accentColor = snap.color || '#58a6c8';
      const speaking = Boolean(snap.isSpeaking);
      if (
        rig.lastTagName !== snap.name ||
        rig.lastTagColor !== accentColor ||
        rig.lastTagSpeaking !== speaking
      ) {
        rig.lastTagName = snap.name;
        rig.lastTagColor = accentColor;
        rig.lastTagSpeaking = speaking;
        rig.accentMaterial.color.set(accentColor);
        rig.accentMaterial.emissive.set(accentColor);
        drawNameTagCanvas(rig.nameCanvas, snap.name, accentColor, speaking);
        rig.nameTexture.needsUpdate = true;
      }

      // Name tag visibility & smooth distance fade
      if (hideNameTags) {
        rig.nameSprite.visible = false;
      } else {
        const camDist = rig.smoothedPos.distanceTo(localCameraPos);
        if (camDist > 20.0 || camDist < 0.7) {
          rig.nameSprite.visible = false;
        } else {
          rig.nameSprite.visible = true;
          const nearFade = Math.min(1, Math.max(0, (camDist - 0.7) / 1.1));
          const farFade = Math.min(1, Math.max(0, (20.0 - camDist) / 4.5));
          rig.nameMaterial.opacity = 0.92 * nearFade * farFade;
          rig.nameSprite.position.y =
            1.92 + Math.sin(elapsedTime * 2.1 + rig.idlePhase) * 0.018;
        }
      }
    });

    // Remove disconnected players
    this.avatars.forEach((rig, id) => {
      if (!_seenPlayerIds.has(id)) {
        this.disposeAvatarRig(rig);
        this.avatars.delete(id);
      }
    });

    // 2. Update pooled 3D world ping ripples
    const nowMs = Date.now();
    const showPings = !hideAvatars && act !== 'EPILOGUE';
    let slotIdx = 0;

    if (showPings) {
      for (let i = 0; i < activePings.length && slotIdx < this.pingSlots.length; i++) {
        const ping = activePings[i];
        const totalMs = Math.max(1000, ping.expiresAt - ping.createdAt);
        const ageMs = nowMs - ping.createdAt;
        if (ageMs < 0 || ageMs >= totalMs) continue;

        const lifeT = ageMs / totalMs; // 0..1
        const fadeEnv =
          Math.min(1, lifeT / 0.08) * Math.pow(Math.max(0, 1 - lifeT), 1.25);
        const pulse = (ageMs * 0.001 * 0.85) % 1.0;

        const slot = this.pingSlots[slotIdx++];
        slot.group.visible = true;
        slot.group.position.set(
          ping.position[0],
          ping.position[1] + 0.04,
          ping.position[2],
        );

        const outerScale = 0.55 + pulse * 2.1;
        const innerScale = 0.45 + ((pulse + 0.5) % 1.0) * 1.45;
        slot.outerRing.scale.set(outerScale, 1, outerScale);
        slot.innerRing.scale.set(innerScale, 1, innerScale);

        slot.outerMat.color.set(ping.color || '#e89b48');
        slot.outerMat.opacity = fadeEnv * (1 - pulse) * 0.65;
        slot.innerMat.opacity = fadeEnv * (1 - ((pulse + 0.5) % 1.0)) * 0.48;
      }
    }

    for (let i = slotIdx; i < this.pingSlots.length; i++) {
      this.pingSlots[i].group.visible = false;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.avatars.forEach((rig) => {
      this.disposeAvatarRig(rig);
    });
    this.avatars.clear();

    for (const slot of this.pingSlots) {
      this.root.remove(slot.group);
      slot.outerMat.dispose();
      slot.innerMat.dispose();
    }
    this.pingSlots.length = 0;

    this.scene.remove(this.root);

    this.contactShadowTex.dispose();
    for (const mat of this.sharedMaterials) {
      mat.dispose();
    }
    this.sharedMaterials.length = 0;

    for (const geo of this.sharedGeometries) {
      geo.dispose();
    }
    this.sharedGeometries.length = 0;
  }
}
