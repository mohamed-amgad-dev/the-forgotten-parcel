import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type {
  ClueId,
  EpilogueChoice,
  ExtraInspectableId,
  InspectableId,
  PlayerZone,
  SurfaceType,
} from '../../types/game';
import {
  createProceduralTextures,
  getPuddleDepthAt,
  type ProceduralTextureSet,
} from './ProceduralTextures';
import { createWetAsphaltMaterial } from './WetAsphaltShader';
import { PlanarReflector, REFLECTION_LAYER } from './PlanarReflector';

export interface WorldInteractable {
  id: string;
  inspectableId: InspectableId;
  clueId?: ClueId;
  extraId?: ExtraInspectableId;
  labelKey: string;
  actionKey: string;
  keyHint: string;
  object: THREE.Object3D;
  focusPoint: THREE.Vector3;
  maxDistance?: number;
}

export interface StreetLampRig {
  headPosition: THREE.Vector3;
  coneMaterial: THREE.ShaderMaterial;
  bulbMesh: THREE.Mesh;
  pointLight: THREE.PointLight;
  phase: number;
}

export interface WorldBuildResult {
  root: THREE.Group;
  colliderGeometry: THREE.BufferGeometry;
  interactables: WorldInteractable[];
  streetLamps: StreetLampRig[];
  wetAsphalt: ReturnType<typeof createWetAsphaltMaterial>;
  reflector: PlanarReflector;
  spawnPosition: THREE.Vector3;
  spawnYaw: number;
  studyDoorPivot: THREE.Object3D;
  studyDoorClosedCollider: THREE.Box3;
  parcelDeskMesh: THREE.Object3D;
  parcelOpenedGroup: THREE.Object3D;
  watchMesh: THREE.Object3D;
  apartmentLight: THREE.PointLight;
  radioPosition: THREE.Vector3;
  fountainPosition: THREE.Vector3;
  cafeHumPosition: THREE.Vector3;
  studyWindowPosition: THREE.Vector3;
  getZoneAt(pos: THREE.Vector3): PlayerZone;
  getSurfaceAt(pos: THREE.Vector3): SurfaceType;
  update(
    elapsedTime: number,
    dt: number,
    state: {
      studyDoorUnlocked: boolean;
      parcelOpened: boolean;
      epilogueChoice: EpilogueChoice;
      tensionLevel: number;
    }
  ): void;
  dispose(): void;
}

/* -------------------------------------------------------------------------- */
/* Geometry Normalization & Merging Utilities                                 */
/* -------------------------------------------------------------------------- */

function normalizeForMerge(src: THREE.BufferGeometry, matrix?: THREE.Matrix4): THREE.BufferGeometry {
  const g = src.index ? src.toNonIndexed() : src.clone();
  if (matrix) {
    g.applyMatrix4(matrix);
  }
  if (!g.getAttribute('normal')) {
    g.computeVertexNormals();
  }
  const posCount = g.getAttribute('position').count;
  if (!g.getAttribute('uv')) {
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(posCount * 2), 2));
  }
  // Keep only position, normal, uv so mergeGeometries never rejects mismatched attributes
  for (const attrName of Object.keys(g.attributes)) {
    if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
      g.deleteAttribute(attrName);
    }
  }
  return g;
}

function mergeNormalized(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  if (geos.length === 0) {
    return new THREE.BoxGeometry(0.001, 0.001, 0.001);
  }
  const merged = mergeGeometries(geos, false);
  for (const g of geos) {
    g.dispose();
  }
  if (!merged) {
    throw new Error('Failed to merge normalized world geometries');
  }
  return merged;
}

function mergeColliderGeometries(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const posOnly = geos.map((src) => {
    const g = src.index ? src.toNonIndexed() : src.clone();
    for (const attrName of Object.keys(g.attributes)) {
      if (attrName !== 'position') {
        g.deleteAttribute(attrName);
      }
    }
    src.dispose();
    return g;
  });
  const merged = mergeGeometries(posOnly, false);
  for (const g of posOnly) {
    g.dispose();
  }
  if (!merged) {
    throw new Error('Failed to merge collider geometry');
  }
  merged.computeVertexNormals();
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

function makeTransformedBox(
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0
): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz));
  m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(1, 1, 1));
  const norm = normalizeForMerge(g, m);
  g.dispose();
  return norm;
}

function makeTransformedCylinder(
  rt: number,
  rb: number,
  h: number,
  seg: number,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0
): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz));
  m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(1, 1, 1));
  const norm = normalizeForMerge(g, m);
  g.dispose();
  return norm;
}

function makeTransformedGeo(
  src: THREE.BufferGeometry,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1
): THREE.BufferGeometry {
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz));
  m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(sx, sy, sz));
  const norm = normalizeForMerge(src, m);
  src.dispose();
  return norm;
}

function enableReflectionRecursive(obj: THREE.Object3D): void {
  obj.layers.enable(REFLECTION_LAYER);
  obj.traverse((child) => {
    child.layers.enable(REFLECTION_LAYER);
  });
}

/* -------------------------------------------------------------------------- */
/* Volumetric Sodium Streetlamp Cone Shader                                   */
/* -------------------------------------------------------------------------- */

function createVolumetricConeMaterial(phase: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color('#e89b48') },
      uIntensity: { value: 0.24 },
      uTime: { value: 0 },
      uPhase: { value: phase },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4( position, 1.0 );
        vWorldPos = worldPos.xyz;
        vec4 mvPosition = viewMatrix * worldPos;
        vNormalView = normalize( normalMatrix * normal );
        vViewDir = normalize( -mvPosition.xyz );
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uIntensity;
      uniform float uTime;
      uniform float uPhase;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      varying vec3 vWorldPos;
      void main() {
        float ndotv = abs( dot( normalize( vNormalView ), normalize( vViewDir ) ) );
        float fresnelSoft = pow( ndotv, 1.65 );
        float verticalFade = smoothstep( 0.0, 0.28, vUv.y ) * pow( vUv.y, 1.35 );
        float groundFade = smoothstep( 0.04, 0.85, vWorldPos.y );
        float flicker = 0.96 + 0.04 * sin( uTime * 3.1 + uPhase ) * sin( uTime * 7.3 + uPhase * 1.7 );
        float alpha = fresnelSoft * verticalFade * groundFade * uIntensity * flicker;
        gl_FragColor = vec4( uColor * alpha, alpha );
      }
    `,
  });
}

/* -------------------------------------------------------------------------- */
/* World Builder                                                              */
/* -------------------------------------------------------------------------- */

export function buildWorld(
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer
): WorldBuildResult {
  const root = new THREE.Group();
  root.name = 'PostRainWorldRoot';

  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const textures: ProceduralTextureSet = createProceduralTextures(maxAniso);
  const reflector = new PlanarReflector(renderer, 512);
  const wetAsphalt = createWetAsphaltMaterial(
    textures,
    reflector.texture,
    reflector.textureMatrix
  );

  const disposables: Array<{ dispose(): void }> = [];
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposables.push(m);
    return m;
  };
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };

  /* --------------------------- Shared PBR Materials -------------------------- */
  const brickMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.brickMap,
      normalMap: textures.brickNormal,
      normalScale: new THREE.Vector2(0.85, 0.85),
      aoMap: textures.brickOrm,
      roughnessMap: textures.brickOrm,
      metalnessMap: textures.brickOrm,
      roughness: 1.0,
      metalness: 1.0,
      color: new THREE.Color('#7f746d'),
    })
  );

  const plasterMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.plasterMap,
      normalMap: textures.plasterNormal,
      normalScale: new THREE.Vector2(0.55, 0.55),
      aoMap: textures.plasterOrm,
      roughnessMap: textures.plasterOrm,
      metalnessMap: textures.plasterOrm,
      roughness: 1.0,
      metalness: 1.0,
      color: new THREE.Color('#9c9184'),
    })
  );

  const interiorPlasterMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.plasterMap,
      normalMap: textures.plasterNormal,
      normalScale: new THREE.Vector2(0.4, 0.4),
      aoMap: textures.plasterOrm,
      roughnessMap: textures.plasterOrm,
      metalnessMap: textures.plasterOrm,
      roughness: 1.0,
      metalness: 1.0,
      color: new THREE.Color('#c8baa6'),
    })
  );

  const woodMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.woodMap,
      normalMap: textures.woodNormal,
      normalScale: new THREE.Vector2(0.65, 0.65),
      aoMap: textures.woodOrm,
      roughnessMap: textures.woodOrm,
      metalnessMap: textures.woodOrm,
      roughness: 1.0,
      metalness: 1.0,
      color: new THREE.Color('#8e6c4e'),
    })
  );

  const tileMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.tileMap,
      normalMap: textures.tileNormal,
      normalScale: new THREE.Vector2(0.5, 0.5),
      roughness: 0.42,
      metalness: 0.05,
    })
  );

  const stoneMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.plasterMap,
      normalMap: textures.plasterNormal,
      normalScale: new THREE.Vector2(0.8, 0.8),
      roughness: 0.58,
      metalness: 0.04,
      color: new THREE.Color('#5a626b'),
    })
  );

  const darkIronMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#20262e'),
      roughness: 0.42,
      metalness: 0.78,
    })
  );

  const cardboardMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.cardboardMap,
      roughness: 0.86,
      metalness: 0.0,
    })
  );

  const paperMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#e6dec8'),
      roughness: 0.88,
      metalness: 0.0,
    })
  );

  const awningMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#5c272c'),
      roughness: 0.36,
      metalness: 0.04,
    })
  );

  const darkGlassMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#0a131c'),
      roughness: 0.16,
      metalness: 0.12,
      clearcoat: 0.35,
      clearcoatRoughness: 0.22,
      transparent: true,
      opacity: 0.88,
      ior: 1.5,
    })
  );

  const basinWaterMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#060d14'),
      roughness: 0.05,
      metalness: 0.06,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      ior: 1.33,
    })
  );

  const litWindowMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.litWindowMap,
      emissiveMap: textures.litWindowMap,
      color: new THREE.Color('#ffdfa8'),
      emissive: new THREE.Color('#f5b868'),
      emissiveIntensity: 2.35,
      roughness: 0.25,
      toneMapped: false,
    })
  );

  const curtainMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#f4cfa0'),
      emissive: new THREE.Color('#e69f4d'),
      emissiveIntensity: 0.72,
      roughness: 0.85,
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    })
  );

  const cafeSignMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.cafeSignMap,
      emissiveMap: textures.cafeSignMap,
      emissive: new THREE.Color('#e8a85c'),
      emissiveIntensity: 1.12,
      roughness: 0.42,
      toneMapped: false,
    })
  );

  const plaque14Mat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.plaque14Map,
      roughness: 0.35,
      metalness: 0.15,
    })
  );

  const cafeFridgeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#3a7fa8'),
      emissive: new THREE.Color('#28648a'),
      emissiveIntensity: 2.4,
      roughness: 0.25,
      toneMapped: false,
    })
  );

  const sodiumBulbMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ffcf86'),
      emissive: new THREE.Color('#e89b48'),
      emissiveIntensity: 4.5,
      roughness: 0.15,
      toneMapped: false,
    })
  );

  const radioDialMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ffbe66'),
      emissive: new THREE.Color('#e89b48'),
      emissiveIntensity: 3.0,
      roughness: 0.2,
      toneMapped: false,
    })
  );

  const brassMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#c8a258'),
      roughness: 0.26,
      metalness: 0.88,
    })
  );

  const fakeAoMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: textures.fakeAoMap,
      transparent: true,
      blending: THREE.NormalBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    })
  );

  /* -------------------------- Geometry Merge Buckets ------------------------- */
  const brickGeos: THREE.BufferGeometry[] = [];
  const plasterGeos: THREE.BufferGeometry[] = [];
  const interiorPlasterGeos: THREE.BufferGeometry[] = [];
  const woodGeos: THREE.BufferGeometry[] = [];
  const stoneGeos: THREE.BufferGeometry[] = [];
  const ironGeos: THREE.BufferGeometry[] = [];
  const tileGeos: THREE.BufferGeometry[] = [];
  const cardboardGeos: THREE.BufferGeometry[] = [];
  const colliderGeos: THREE.BufferGeometry[] = [];

  const addBox = (
    bucket: THREE.BufferGeometry[],
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    collide = true,
    rx = 0,
    ry = 0,
    rz = 0
  ) => {
    bucket.push(makeTransformedBox(w, h, d, x, y, z, rx, ry, rz));
    if (collide) {
      colliderGeos.push(makeTransformedBox(w, h, d, x, y, z, rx, ry, rz));
    }
  };

  const fakeAoTransforms: Array<{ x: number; y: number; z: number; sx: number; sz: number }> = [];
  const interactables: WorldInteractable[] = [];
  const streetLamps: StreetLampRig[] = [];

  /* ========================================================================== */
  /* N1: PLAZA WET ASPHALT, FOUNTAIN, STREETLAMPS, PERIMETER & DELIVERY SCOOTER */
  /* ========================================================================== */

  // Strictly horizontal wet asphalt plane (rotation.x = -PI/2)
  const asphaltGeo = trackGeo(new THREE.PlaneGeometry(28, 28, 1, 1));
  const asphaltMesh = new THREE.Mesh(asphaltGeo, wetAsphalt.material);
  asphaltMesh.rotation.x = -Math.PI / 2;
  asphaltMesh.position.set(0, 0, 0);
  asphaltMesh.receiveShadow = true;
  asphaltMesh.name = 'PlazaWetAsphalt';
  root.add(asphaltMesh);

  // Ground collision slab covering plaza & building ground footprint
  colliderGeos.push(makeTransformedBox(32, 0.4, 38, 0, -0.2, -3));

  // Raised sidewalks around perimeter (visual + low walkable curb)
  addBox(stoneGeos, 2.4, 0.14, 24.4, -12.8, 0.07, 0.4, false); // West sidewalk
  addBox(stoneGeos, 2.4, 0.14, 24.4, 12.8, 0.07, 0.4, false); // East sidewalk
  addBox(stoneGeos, 28.0, 0.14, 2.2, 0, 0.07, 12.9, false); // South sidewalk

  // Enclosing dark night perimeter facades (East, South, West-North, West-South, North-West, North-East)
  // East building block (X = 13.5)
  addBox(brickGeos, 2.2, 8.2, 26.0, 14.3, 4.1, 0.5, true);
  // South building block (Z = 13.8)
  addBox(brickGeos, 28.4, 7.6, 2.2, 0, 3.8, 14.3, true);
  // West-North & West-South buildings flanking Café (Z = -6.2..2.2 is Café)
  addBox(brickGeos, 2.4, 8.0, 8.0, -13.6, 4.0, -10.2, true);
  addBox(brickGeos, 2.4, 7.8, 11.4, -13.6, 3.9, 7.9, true);
  // North-West & North-East buildings flanking Building #14 (X = -5.4..6.6)
  addBox(brickGeos, 7.8, 8.4, 3.0, -9.3, 4.2, -12.0, true);
  addBox(brickGeos, 6.8, 8.2, 3.0, 10.0, 4.1, -12.0, true);

  // Stone Stopped Fountain at (0, 0, 2.0) — LatheGeometry
  const fountainPosition = new THREE.Vector3(0, 0.9, 2.0);
  const fountainProfile: THREE.Vector2[] = [
    new THREE.Vector2(0.0, 0.0),
    new THREE.Vector2(1.75, 0.0),
    new THREE.Vector2(1.72, 0.18),
    new THREE.Vector2(1.62, 0.24),
    new THREE.Vector2(1.68, 0.78),
    new THREE.Vector2(1.52, 0.82),
    new THREE.Vector2(1.42, 0.74),
    new THREE.Vector2(1.38, 0.24),
    new THREE.Vector2(0.42, 0.24),
    new THREE.Vector2(0.36, 0.92),
    new THREE.Vector2(0.72, 1.05),
    new THREE.Vector2(0.68, 1.18),
    new THREE.Vector2(0.24, 1.14),
    new THREE.Vector2(0.18, 1.72),
    new THREE.Vector2(0.0, 1.82),
  ];
  const fountainLatheRaw = new THREE.LatheGeometry(fountainProfile, 28);
  const fountainMat4 = new THREE.Matrix4().makeTranslation(0, 0, 2.0);
  stoneGeos.push(normalizeForMerge(fountainLatheRaw, fountainMat4));
  fountainLatheRaw.dispose();
  // Fountain collider (octagon cylinder)
  colliderGeos.push(makeTransformedCylinder(1.78, 1.78, 1.9, 10, 0, 0.95, 2.0));

  // Dark wet water film sitting in the stopped fountain basin
  const basinWaterGeo = trackGeo(new THREE.CircleGeometry(1.4, 24));
  const basinWaterMesh = new THREE.Mesh(basinWaterGeo, basinWaterMat);
  basinWaterMesh.rotation.x = -Math.PI / 2;
  basinWaterMesh.position.set(0, 0.42, 2.0);
  enableReflectionRecursive(basinWaterMesh);
  root.add(basinWaterMesh);

  // 4 subtle cast-iron spout nozzles around fountain upper tier + stone base plinth accents
  for (let i = 0; i < 4; i++) {
    const ang = (i * Math.PI) / 2 + Math.PI / 4;
    const cx = Math.cos(ang);
    const cz = Math.sin(ang);
    ironGeos.push(
      makeTransformedCylinder(0.025, 0.032, 0.16, 8, cx * 0.66, 1.08, 2.0 + cz * 0.66, Math.PI / 2, ang, 0)
    );
    stoneGeos.push(
      makeTransformedBox(0.32, 0.14, 0.16, cx * 1.76, 0.08, 2.0 + cz * 1.76, 0, -ang + Math.PI / 2, 0)
    );
  }
  fakeAoTransforms.push({ x: 0, y: 0.015, z: 2.0, sx: 4.1, sz: 4.1 });

  // 4 Warm Sodium Streetlamps with AdditiveBlending Fresnel cones (NO castShadow on PointLights!)
  const lampCoords: Array<{ x: number; z: number; aimX: number; aimZ: number }> = [
    { x: -6.5, z: 6.5, aimX: 1, aimZ: -1 },
    { x: 6.5, z: 6.5, aimX: -1, aimZ: -1 },
    { x: -6.5, z: -5.5, aimX: 1, aimZ: 1 },
    { x: 6.5, z: -5.5, aimX: -1, aimZ: 1 },
  ];

  const bulbGeo = trackGeo(new THREE.SphereGeometry(0.14, 12, 10));
  const coneGeo = trackGeo(new THREE.ConeGeometry(2.5, 4.9, 20, 1, true));

  lampCoords.forEach((lc, idx) => {
    const dir = new THREE.Vector2(lc.aimX, lc.aimZ).normalize();
    const headX = lc.x + dir.x * 0.65;
    const headZ = lc.z + dir.y * 0.65;
    const headY = 4.95;

    // Pole base, shaft, arm, and hood merged into ironGeos
    ironGeos.push(makeTransformedCylinder(0.16, 0.22, 0.65, 10, lc.x, 0.325, lc.z));
    ironGeos.push(makeTransformedCylinder(0.065, 0.095, 4.6, 10, lc.x, 2.9, lc.z));
    ironGeos.push(
      makeTransformedBox(
        0.08,
        0.08,
        0.8,
        lc.x + dir.x * 0.34,
        5.12,
        lc.z + dir.y * 0.34,
        0,
        Math.atan2(dir.x, dir.y),
        0
      )
    );
    ironGeos.push(makeTransformedCylinder(0.12, 0.28, 0.18, 10, headX, headY + 0.14, headZ));
    colliderGeos.push(makeTransformedCylinder(0.24, 0.24, 2.6, 8, lc.x, 1.3, lc.z));
    fakeAoTransforms.push({ x: lc.x, y: 0.015, z: lc.z, sx: 0.9, sz: 0.9 });

    const bulbMesh = new THREE.Mesh(bulbGeo, sodiumBulbMat);
    bulbMesh.position.set(headX, headY, headZ);
    enableReflectionRecursive(bulbMesh);
    root.add(bulbMesh);

    const phase = idx * 1.67 + 0.5;
    const coneMaterial = trackMat(createVolumetricConeMaterial(phase));
    const coneMesh = new THREE.Mesh(coneGeo, coneMaterial);
    coneMesh.position.set(headX, headY * 0.5, headZ);
    coneMesh.renderOrder = 2;
    root.add(coneMesh);

    const pointLight = new THREE.PointLight('#e89b48', 11.5, 16.5, 1.75);
    pointLight.position.set(headX, headY - 0.15, headZ);
    pointLight.castShadow = false; // Strictly prohibited on PointLights
    root.add(pointLight);

    streetLamps.push({
      headPosition: new THREE.Vector3(headX, headY, headZ),
      coneMaterial,
      bulbMesh,
      pointLight,
      phase,
    });
  });

  // Parked Delivery Scooter near spawn (4.2, 0, 10.2) holding C1 (Parcel + Shift Slip)
  const scooterGroup = new THREE.Group();
  scooterGroup.position.set(4.2, 0, 10.2);
  scooterGroup.rotation.y = -0.58;
  root.add(scooterGroup);

  const scooterPaintMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#2c586b'),
      roughness: 0.22,
      metalness: 0.35,
    })
  );
  const scooterRubberMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#13161b'),
      roughness: 0.84,
      metalness: 0.04,
    })
  );
  const scooterChromeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#b8c2cc'),
      roughness: 0.20,
      metalness: 0.90,
    })
  );
  const scooterLeatherMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#3d2920'),
      roughness: 0.60,
      metalness: 0.04,
    })
  );
  const scooterHeadlightMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#fff3d6'),
      emissive: new THREE.Color('#f5cb86'),
      emissiveIntensity: 1.35,
      roughness: 0.12,
      toneMapped: false,
    })
  );
  const scooterTaillightMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#8f1d1d'),
      emissive: new THREE.Color('#d62828'),
      emissiveIntensity: 1.45,
      roughness: 0.15,
      toneMapped: false,
    })
  );

  const scooterPaintGeos: THREE.BufferGeometry[] = [];
  const scooterRubberGeos: THREE.BufferGeometry[] = [];
  const scooterChromeGeos: THREE.BufferGeometry[] = [];
  const scooterLeatherGeos: THREE.BufferGeometry[] = [];
  const scooterIronGeos: THREE.BufferGeometry[] = [];

  // Wheels (front z=-0.62, rear z=+0.56) with torus tires, alloy rims, spokes & curved mudguards
  for (const wz of [-0.62, 0.56]) {
    scooterRubberGeos.push(
      makeTransformedGeo(new THREE.TorusGeometry(0.195, 0.068, 12, 24), 0, 0.26, wz, 0, Math.PI / 2, 0)
    );
    scooterChromeGeos.push(
      makeTransformedCylinder(0.132, 0.132, 0.085, 16, 0, 0.26, wz, 0, 0, Math.PI / 2)
    );
    scooterChromeGeos.push(
      makeTransformedCylinder(0.045, 0.045, 0.12, 12, 0, 0.26, wz, 0, 0, Math.PI / 2)
    );
    for (let s = 0; s < 5; s++) {
      const a = (s * Math.PI * 2) / 5;
      scooterChromeGeos.push(
        makeTransformedBox(0.09, 0.022, 0.23, 0, 0.26, wz, a, 0, 0)
      );
    }
    scooterPaintGeos.push(
      makeTransformedGeo(
        new THREE.CylinderGeometry(0.285, 0.285, 0.17, 14, 1, true, -Math.PI * 0.36, Math.PI * 0.72),
        0,
        0.27,
        wz,
        0,
        0,
        Math.PI / 2
      )
    );
  }

  // Curved step-through scooter body: front leg shield, apron, floorboard, rounded side cowls, tail spine
  scooterPaintGeos.push(
    makeTransformedGeo(new THREE.CapsuleGeometry(0.185, 0.42, 8, 14), 0, 0.62, -0.44, 0.22, 0, 0, 1.15, 1.0, 0.68)
  );
  scooterPaintGeos.push(
    makeTransformedBox(0.36, 0.08, 0.50, 0, 0.28, -0.02)
  );
  scooterRubberGeos.push(
    makeTransformedBox(0.30, 0.025, 0.42, 0, 0.325, -0.01)
  );
  scooterPaintGeos.push(
    makeTransformedGeo(new THREE.CapsuleGeometry(0.145, 0.44, 8, 14), -0.14, 0.56, 0.34, Math.PI / 2 - 0.12, 0, 0, 0.85, 1.0, 1.1)
  );
  scooterPaintGeos.push(
    makeTransformedGeo(new THREE.CapsuleGeometry(0.145, 0.44, 8, 14), 0.14, 0.56, 0.34, Math.PI / 2 - 0.12, 0, 0, 0.85, 1.0, 1.1)
  );
  scooterPaintGeos.push(
    makeTransformedGeo(new THREE.CapsuleGeometry(0.15, 0.46, 8, 14), 0, 0.62, 0.36, Math.PI / 2 - 0.1, 0, 0, 1.1, 1.0, 0.9)
  );

  // Telescopic front forks, steering stem, side kickstand & exhaust muffler
  scooterChromeGeos.push(
    makeTransformedCylinder(0.024, 0.024, 0.58, 10, -0.09, 0.48, -0.56, 0.18, 0, 0),
    makeTransformedCylinder(0.024, 0.024, 0.58, 10, 0.09, 0.48, -0.56, 0.18, 0, 0),
    makeTransformedCylinder(0.032, 0.038, 0.46, 10, 0, 0.82, -0.49, 0.16, 0, 0)
  );
  scooterIronGeos.push(
    makeTransformedCylinder(0.014, 0.012, 0.34, 8, -0.20, 0.15, 0.10, 0.12, 0, -0.42),
    makeTransformedBox(0.04, 0.015, 0.06, -0.27, 0.012, 0.12)
  );
  scooterChromeGeos.push(
    makeTransformedCylinder(0.042, 0.036, 0.48, 12, 0.19, 0.25, 0.46, Math.PI / 2 - 0.14, 0, 0)
  );
  scooterIronGeos.push(
    makeTransformedBox(0.03, 0.055, 0.32, 0.22, 0.25, 0.44, -0.14, 0, 0)
  );

  // Contoured leather rider saddle
  scooterLeatherGeos.push(
    makeTransformedGeo(new THREE.CapsuleGeometry(0.145, 0.36, 8, 14), 0, 0.77, 0.05, Math.PI / 2 - 0.06, 0, 0, 1.08, 1.0, 0.68),
    makeTransformedGeo(new THREE.CapsuleGeometry(0.13, 0.14, 8, 12), 0, 0.75, -0.16, Math.PI / 2, 0, 0, 0.92, 1.0, 0.62)
  );

  // Sculpted handlebar cowl, chrome handlebars, grips, levers & twin rearview mirrors
  scooterPaintGeos.push(
    makeTransformedGeo(new THREE.CapsuleGeometry(0.095, 0.22, 8, 12), 0, 1.04, -0.51, 0, 0, Math.PI / 2, 1.0, 1.0, 1.15)
  );
  scooterChromeGeos.push(
    makeTransformedCylinder(0.02, 0.02, 0.64, 10, 0, 1.05, -0.49, 0, 0, Math.PI / 2),
    makeTransformedCylinder(0.088, 0.088, 0.05, 16, 0, 1.04, -0.60, Math.PI / 2, 0, 0)
  );
  scooterRubberGeos.push(
    makeTransformedCylinder(0.026, 0.026, 0.13, 10, -0.29, 1.05, -0.49, 0, 0, Math.PI / 2),
    makeTransformedCylinder(0.026, 0.026, 0.13, 10, 0.29, 1.05, -0.49, 0, 0, Math.PI / 2)
  );
  // Twin rearview mirrors (stalks + dark housings + reflective faces)
  for (const side of [-1, 1]) {
    scooterChromeGeos.push(
      makeTransformedCylinder(0.008, 0.009, 0.18, 8, side * 0.24, 1.13, -0.49, 0, 0, -side * 0.42),
      makeTransformedCylinder(0.048, 0.048, 0.012, 14, side * 0.31, 1.21, -0.46, Math.PI / 2 - 0.15, side * 0.25, 0)
    );
    scooterIronGeos.push(
      makeTransformedGeo(new THREE.CapsuleGeometry(0.044, 0.03, 6, 10), side * 0.31, 1.21, -0.475, 0.15, side * 0.25, Math.PI / 2, 1.15, 0.9, 0.55)
    );
  }

  // Rear license plate + tubular chrome delivery rack + beveled delivery crate (top at y = 1.07)
  scooterIronGeos.push(
    makeTransformedBox(0.18, 0.12, 0.015, 0, 0.46, 0.77, -0.25, 0, 0)
  );
  scooterChromeGeos.push(
    makeTransformedBox(0.46, 0.025, 0.46, 0, 0.74, 0.52),
    makeTransformedCylinder(0.012, 0.012, 0.22, 8, -0.21, 0.65, 0.36, 0.25, 0, 0),
    makeTransformedCylinder(0.012, 0.012, 0.22, 8, 0.21, 0.65, 0.36, 0.25, 0, 0)
  );
  scooterIronGeos.push(
    makeTransformedBox(0.54, 0.32, 0.50, 0, 0.91, 0.52),
    makeTransformedBox(0.57, 0.035, 0.53, 0, 1.055, 0.52)
  );

  const addScooterPart = (geos: THREE.BufferGeometry[], mat: THREE.Material) => {
    const merged = trackGeo(mergeNormalized(geos));
    scooterGroup.add(new THREE.Mesh(merged, mat));
  };
  addScooterPart(scooterPaintGeos, scooterPaintMat);
  addScooterPart(scooterRubberGeos, scooterRubberMat);
  addScooterPart(scooterChromeGeos, scooterChromeMat);
  addScooterPart(scooterLeatherGeos, scooterLeatherMat);
  addScooterPart(scooterIronGeos, darkIronMat);

  const headlightLens = new THREE.Mesh(
    trackGeo(new THREE.CircleGeometry(0.075, 16)),
    scooterHeadlightMat
  );
  headlightLens.position.set(0, 1.04, -0.628);
  headlightLens.rotation.y = Math.PI;
  const taillightLens = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(0.15, 0.055, 0.03)),
    scooterTaillightMat
  );
  taillightLens.position.set(0, 0.65, 0.75);
  scooterGroup.add(headlightLens, taillightLens);

  // C1: Forgotten Parcel + Shift Slip sitting on the delivery scooter rack
  const c1ParcelGroup = new THREE.Group();
  c1ParcelGroup.position.set(0, 1.16, 0.52);
  const c1BoxGeo = trackGeo(new THREE.BoxGeometry(0.36, 0.18, 0.28));
  const c1Box = new THREE.Mesh(c1BoxGeo, cardboardMat);
  const c1SlipGeo = trackGeo(new THREE.BoxGeometry(0.16, 0.012, 0.2));
  const c1Slip = new THREE.Mesh(c1SlipGeo, paperMat);
  c1Slip.position.set(0.04, 0.096, 0.02);
  c1Slip.rotation.y = 0.22;
  c1ParcelGroup.add(c1Box, c1Slip);
  scooterGroup.add(c1ParcelGroup);
  enableReflectionRecursive(scooterGroup);

  colliderGeos.push(makeTransformedBox(0.95, 1.35, 1.85, 4.2, 0.68, 10.2, 0, -0.58, 0));
  fakeAoTransforms.push({ x: 4.2, y: 0.015, z: 10.2, sx: 1.5, sz: 2.1 });

  const c1Focus = new THREE.Vector3(3.92, 1.18, 10.62);
  interactables.push({
    id: 'c1_parcel',
    inspectableId: 'parcel',
    clueId: 'C1',
    labelKey: 'hud.interactables.bike_slip',
    actionKey: 'hud.actions.inspect',
    keyHint: 'E',
    object: c1ParcelGroup,
    focusPoint: c1Focus,
    maxDistance: 3.2,
  });

  /* ========================================================================== */
  /* N2: CLOSED CAFÉ «قهوة الرصيف» (-11.5, 0, -2.0)                              */
  /* ========================================================================== */
  const cafeHumPosition = new THREE.Vector3(-11.2, 1.5, -2.0);

  // Café outer shell & recessed storefront
  addBox(plasterGeos, 1.6, 5.4, 8.4, -12.6, 2.7, -2.0, true);
  // Storefront glass pane
  const cafeGlassGeo = trackGeo(new THREE.PlaneGeometry(5.6, 2.2));
  const cafeGlass = new THREE.Mesh(cafeGlassGeo, darkGlassMat);
  cafeGlass.rotation.y = Math.PI / 2;
  cafeGlass.position.set(-11.78, 1.85, -2.0);
  enableReflectionRecursive(cafeGlass);
  root.add(cafeGlass);

  // Wooden storefront wainscoting, 3-bay mullions, upper transom & door frame
  woodGeos.push(
    makeTransformedBox(0.12, 0.78, 5.86, -11.75, 0.39, -2.0), // Lower wood kickplate
    makeTransformedBox(0.14, 0.14, 5.88, -11.74, 2.98, -2.0) // Upper transom header
  );
  for (const mz of [-4.85, -2.95, -0.95, 0.85]) {
    woodGeos.push(makeTransformedBox(0.12, 2.24, 0.11, -11.74, 1.88, mz));
  }
  // Upper floor cornice & 2 shuttered apartment windows above café
  stoneGeos.push(
    makeTransformedBox(0.32, 0.18, 8.4, -11.72, 3.58, -2.0),
    makeTransformedBox(0.28, 0.16, 8.4, -11.72, 5.36, -2.0)
  );

  // Faint cool fridge glow visible behind café glass
  const cafeFridgeGeo = trackGeo(new THREE.BoxGeometry(0.24, 1.45, 1.1));
  const cafeFridge = new THREE.Mesh(cafeFridgeGeo, cafeFridgeMat);
  cafeFridge.position.set(-11.96, 1.75, -2.8);
  enableReflectionRecursive(cafeFridge);
  root.add(cafeFridge);

  const cafeFridgeLight = new THREE.PointLight('#28648a', 4.6, 8.5, 1.8);
  cafeFridgeLight.position.set(-10.8, 1.9, -2.4);
  cafeFridgeLight.castShadow = false;
  root.add(cafeFridgeLight);

  // Wet Café Awning + valance flap + wrought-iron support brackets
  const awningGeo = trackGeo(new THREE.BoxGeometry(2.4, 0.12, 6.8));
  const awningMesh = new THREE.Mesh(awningGeo, awningMat);
  awningMesh.position.set(-10.65, 3.05, -2.0);
  awningMesh.rotation.z = -0.18;
  enableReflectionRecursive(awningMesh);
  root.add(awningMesh);

  const awningValanceGeo = trackGeo(new THREE.BoxGeometry(0.06, 0.24, 6.8));
  const awningValance = new THREE.Mesh(awningValanceGeo, awningMat);
  awningValance.position.set(-9.49, 2.74, -2.0);
  enableReflectionRecursive(awningValance);
  root.add(awningValance);

  for (const bz of [-5.1, -3.05, -0.95, 1.1]) {
    ironGeos.push(makeTransformedBox(1.55, 0.045, 0.045, -10.95, 2.66, bz, 0, 0, 0.42));
  }

  // Soft dim illuminated vintage café signboard («قهوة الرصيف») mounted cleanly above the awning
  ironGeos.push(makeTransformedBox(0.12, 0.72, 2.86, -11.66, 3.94, -2.0));
  const cafeSignMesh = new THREE.Mesh(
    trackGeo(new THREE.PlaneGeometry(2.76, 0.64)),
    cafeSignMat
  );
  cafeSignMesh.rotation.y = Math.PI / 2;
  cafeSignMesh.position.set(-11.59, 3.94, -2.0);
  enableReflectionRecursive(cafeSignMesh);
  root.add(cafeSignMesh);

  // Two outdoor café bistro tables + overturned chairs + tucked companion chairs
  const cafeTables = [-0.7, -3.3];
  for (const tz of cafeTables) {
    // Cast-iron pedestal base + 3 splayed feet + collar + stem + wooden top + rim
    ironGeos.push(
      makeTransformedCylinder(0.07, 0.22, 0.07, 12, -9.8, 0.035, tz),
      makeTransformedCylinder(0.042, 0.05, 0.66, 10, -9.8, 0.40, tz),
      makeTransformedCylinder(0.075, 0.075, 0.06, 10, -9.8, 0.24, tz),
      makeTransformedBox(0.54, 0.04, 0.05, -9.8, 0.72, tz, 0, Math.PI / 4, 0),
      makeTransformedBox(0.54, 0.04, 0.05, -9.8, 0.72, tz, 0, -Math.PI / 4, 0),
      makeTransformedCylinder(0.49, 0.49, 0.045, 18, -9.8, 0.76, tz)
    );
    woodGeos.push(makeTransformedCylinder(0.47, 0.47, 0.055, 18, -9.8, 0.762, tz));

    // Overturned bistro chair resting upside-down on table (offset so c2Receipt at (-9.65, 0.80, -0.62) stays clear)
    const ox = -9.90;
    const oz = tz - 0.12;
    woodGeos.push(makeTransformedCylinder(0.20, 0.20, 0.035, 14, ox, 0.83, oz, 0.06, 0.35, 0));
    for (const [lx, lz] of [
      [-0.14, -0.14],
      [0.14, -0.14],
      [-0.14, 0.14],
      [0.14, 0.14],
    ]) {
      ironGeos.push(makeTransformedCylinder(0.014, 0.016, 0.42, 6, ox + lx, 1.04, oz + lz));
    }
    ironGeos.push(
      makeTransformedBox(0.32, 0.028, 0.03, ox - 0.06, 0.80, oz + 0.16, 0, 0.35, 0)
    );

    // Second upright tucked bistro chair beside each table
    const cx = -9.16;
    const cz = tz + 0.22;
    woodGeos.push(makeTransformedCylinder(0.20, 0.20, 0.035, 14, cx, 0.44, cz));
    for (const [lx, lz] of [
      [-0.14, -0.14],
      [0.14, -0.14],
      [-0.14, 0.14],
      [0.14, 0.14],
    ]) {
      ironGeos.push(makeTransformedCylinder(0.015, 0.013, 0.44, 6, cx + lx, 0.22, cz + lz));
    }
    // Curved hooped iron backrest
    ironGeos.push(
      makeTransformedCylinder(0.015, 0.015, 0.42, 6, cx + 0.16, 0.65, cz - 0.11),
      makeTransformedCylinder(0.015, 0.015, 0.42, 6, cx + 0.16, 0.65, cz + 0.11),
      makeTransformedCylinder(0.012, 0.012, 0.38, 6, cx + 0.17, 0.64, cz),
      makeTransformedBox(0.035, 0.05, 0.28, cx + 0.16, 0.86, cz)
    );

    colliderGeos.push(makeTransformedCylinder(0.68, 0.68, 1.2, 8, -9.68, 0.6, tz));
    fakeAoTransforms.push({ x: -9.8, y: 0.015, z: tz, sx: 1.35, sz: 1.35 });
    fakeAoTransforms.push({ x: cx, y: 0.015, z: cz, sx: 0.65, sz: 0.65 });
  }

  // Plaza Life & Sidewalk Details: 2 Vintage Slatted Trash Bins, Cast-Iron Bollards, Storm Drains, Plaza Bench
  // 1) Two vintage slatted cast-iron trash bins (west near café + east sidewalk)
  for (const [bx, bz] of [
    [-10.55, 2.55],
    [10.55, -3.4],
  ]) {
    ironGeos.push(
      makeTransformedCylinder(0.24, 0.27, 0.08, 12, bx, 0.04, bz),
      makeTransformedCylinder(0.22, 0.22, 0.62, 12, bx, 0.38, bz),
      makeTransformedCylinder(0.26, 0.26, 0.045, 14, bx, 0.69, bz),
      makeTransformedCylinder(0.18, 0.28, 0.11, 14, bx, 0.87, bz)
    );
    for (let s = 0; s < 8; s++) {
      const a = (s * Math.PI) / 4;
      ironGeos.push(
        makeTransformedBox(0.04, 0.62, 0.025, bx + Math.cos(a) * 0.24, 0.38, bz + Math.sin(a) * 0.24, 0, -a, 0)
      );
      if (s % 3 === 0) {
        ironGeos.push(
          makeTransformedCylinder(0.012, 0.012, 0.14, 6, bx + Math.cos(a) * 0.22, 0.76, bz + Math.sin(a) * 0.22)
        );
      }
    }
    colliderGeos.push(makeTransformedCylinder(0.32, 0.32, 0.95, 8, bx, 0.48, bz));
    fakeAoTransforms.push({ x: bx, y: 0.015, z: bz, sx: 0.85, sz: 0.85 });
  }

  // 2) Cast-iron sidewalk bollards along west & east curb edges
  for (const bz of [-6.0, 2.0, 6.2]) {
    for (const bx of [-11.35, 11.35]) {
      ironGeos.push(
        makeTransformedCylinder(0.09, 0.11, 0.12, 10, bx, 0.06, bz),
        makeTransformedCylinder(0.055, 0.075, 0.58, 10, bx, 0.41, bz),
        makeTransformedGeo(new THREE.SphereGeometry(0.072, 10, 8), bx, 0.72, bz)
      );
      colliderGeos.push(makeTransformedCylinder(0.14, 0.14, 0.82, 8, bx, 0.41, bz));
      fakeAoTransforms.push({ x: bx, y: 0.015, z: bz, sx: 0.42, sz: 0.42 });
    }
  }

  // 3) Recessed cast-iron storm-drain grates along wet asphalt gutter edges
  for (const [dx, dz] of [
    [-11.15, -2.0],
    [11.15, 2.0],
  ]) {
    ironGeos.push(makeTransformedBox(0.38, 0.016, 0.74, dx, 0.008, dz));
    for (let g = -3; g <= 3; g++) {
      ironGeos.push(makeTransformedBox(0.30, 0.022, 0.032, dx, 0.012, dz + g * 0.09));
    }
  }

  // 4) Classic wooden-slat & cast-iron plaza bench on east sidewalk facing the fountain
  const benchX = 10.65;
  const benchZ = 3.2;
  for (const lz of [-0.74, 0.74]) {
    ironGeos.push(
      makeTransformedBox(0.56, 0.42, 0.06, benchX, 0.21, benchZ + lz),
      makeTransformedBox(0.06, 0.48, 0.06, benchX + 0.24, 0.66, benchZ + lz),
      makeTransformedBox(0.46, 0.045, 0.05, benchX + 0.04, 0.58, benchZ + lz)
    );
  }
  for (const [sx, sy] of [
    [-0.17, 0.44],
    [0.0, 0.44],
    [0.17, 0.44],
  ]) {
    woodGeos.push(makeTransformedBox(0.13, 0.04, 1.66, benchX + sx, sy, benchZ));
  }
  for (const sy of [0.66, 0.82]) {
    woodGeos.push(makeTransformedBox(0.04, 0.12, 1.66, benchX + 0.22, sy, benchZ));
  }
  colliderGeos.push(makeTransformedBox(0.75, 0.9, 1.82, benchX, 0.45, benchZ));
  fakeAoTransforms.push({ x: benchX, y: 0.015, z: benchZ, sx: 1.05, sz: 2.05 });

  // C2: Taped note on café glass + receipt on table
  const c2NoteGroup = new THREE.Group();
  const c2GlassPaperGeo = trackGeo(new THREE.BoxGeometry(0.02, 0.32, 0.24));
  const c2GlassPaper = new THREE.Mesh(c2GlassPaperGeo, paperMat);
  c2GlassPaper.position.set(-11.72, 1.56, -1.7);
  c2GlassPaper.rotation.x = 0.05;
  const c2ReceiptGeo = trackGeo(new THREE.BoxGeometry(0.16, 0.012, 0.22));
  const c2Receipt = new THREE.Mesh(c2ReceiptGeo, paperMat);
  c2Receipt.position.set(-9.65, 0.80, -0.62);
  c2Receipt.rotation.y = 0.35;
  c2NoteGroup.add(c2GlassPaper, c2Receipt);
  root.add(c2NoteGroup);

  interactables.push({
    id: 'c2_cafe_note',
    inspectableId: 'C2',
    clueId: 'C2',
    labelKey: 'hud.interactables.cafe_note',
    actionKey: 'hud.actions.read',
    keyHint: 'E',
    object: c2NoteGroup,
    focusPoint: new THREE.Vector3(-11.4, 1.52, -1.7),
    maxDistance: 3.3,
  });

  /* ========================================================================== */
  /* N3: BUILDING #14 FACADE, ENTRANCE HALLWAY, MAILBOXES & WOODEN STAIRCASE    */
  /* ========================================================================== */

  // Building #14 Front Facade at Z = -10.5 (X = -5.4..6.6, Y = 0..7.6)
  // Ground floor facade left & right of doorway (doorway is X = -1.0..1.0, Y = 0..2.5)
  addBox(plasterGeos, 4.4, 3.6, 0.32, -3.2, 1.8, -10.5, true);
  addBox(plasterGeos, 5.6, 3.6, 0.32, 3.8, 1.8, -10.5, true);
  addBox(plasterGeos, 2.0, 1.1, 0.32, 0.0, 3.05, -10.5, true); // Above entrance door

  // 2nd floor facade (Y = 3.6..7.6) with REAL open Study Window (X = -3.0..-1.4, Y = 4.6..6.2)
  // and Lit Living Room Window (X = 1.4..3.2, Y = 4.6..6.2)
  addBox(plasterGeos, 2.4, 4.0, 0.32, -4.2, 5.6, -10.5, true); // Far left
  addBox(plasterGeos, 1.6, 1.0, 0.32, -2.2, 4.1, -10.5, true); // Below study window
  addBox(plasterGeos, 1.6, 1.4, 0.32, -2.2, 6.9, -10.5, true); // Above study window
  addBox(plasterGeos, 2.8, 4.0, 0.32, 0.0, 5.6, -10.5, true); // Center pillar between windows
  addBox(plasterGeos, 1.8, 1.0, 0.32, 2.3, 4.1, -10.5, true); // Below living window
  addBox(plasterGeos, 1.8, 1.4, 0.32, 2.3, 6.9, -10.5, true); // Above living window
  addBox(plasterGeos, 3.4, 4.0, 0.32, 4.9, 5.6, -10.5, true); // Far right (stairwell facade)

  // Stone cornice ledges & parapet coping on Building #14
  addBox(stoneGeos, 12.2, 0.18, 0.56, 0.6, 3.6, -10.42, false);
  addBox(stoneGeos, 12.4, 0.24, 0.64, 0.6, 7.55, -10.4, false);
  addBox(stoneGeos, 12.4, 0.28, 0.34, 0.6, 7.72, -10.42, false);
  // Roof slab over Building #14
  addBox(stoneGeos, 12.4, 0.3, 9.2, 0.6, 7.55, -14.8, false);

  // Vertical stone facade pilasters & entrance architrave + vintage "14 / ١٤" plaque + wall sconce
  for (const px of [-5.25, -1.16, 1.16, 6.45]) {
    stoneGeos.push(makeTransformedBox(0.26, 7.5, 0.18, px, 3.75, -10.35));
  }
  stoneGeos.push(
    makeTransformedBox(2.38, 0.18, 0.28, 0.0, 2.66, -10.30),
    makeTransformedBox(2.58, 0.14, 0.34, 0.0, 2.82, -10.28)
  );
  const plaque14Mesh = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(0.34, 0.34)), plaque14Mat);
  plaque14Mesh.position.set(0.0, 3.06, -10.32);
  enableReflectionRecursive(plaque14Mesh);
  root.add(plaque14Mesh);

  // Dim wrought-iron entrance wall sconce (shares litWindowMat, zero extra PointLight)
  ironGeos.push(
    makeTransformedBox(0.08, 0.14, 0.16, 1.24, 2.34, -10.26),
    makeTransformedCylinder(0.09, 0.04, 0.14, 8, 1.24, 2.42, -10.18)
  );
  const sconceBulb = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.055, 8, 8)), litWindowMat);
  sconceBulb.position.set(1.24, 2.34, -10.18);
  enableReflectionRecursive(sconceBulb);
  root.add(sconceBulb);

  // Ground-floor facade windows (X = -3.2 & X = 3.8) + 2nd-floor stairwell window (X = 4.9) frames & security grilles
  for (const gx of [-3.2, 3.8]) {
    stoneGeos.push(
      makeTransformedBox(1.52, 0.12, 0.24, gx, 1.02, -10.32),
      makeTransformedBox(1.56, 0.14, 0.26, gx, 2.68, -10.32)
    );
    woodGeos.push(
      makeTransformedBox(1.26, 0.07, 0.10, gx, 1.09, -10.34),
      makeTransformedBox(1.26, 0.07, 0.10, gx, 2.61, -10.34),
      makeTransformedBox(0.07, 1.56, 0.10, gx - 0.60, 1.85, -10.34),
      makeTransformedBox(0.07, 1.56, 0.10, gx + 0.60, 1.85, -10.34),
      makeTransformedBox(0.05, 1.50, 0.08, gx, 1.85, -10.34),
      makeTransformedBox(1.18, 0.05, 0.08, gx, 1.95, -10.34)
    );
    for (let bx = -0.42; bx <= 0.421; bx += 0.21) {
      ironGeos.push(makeTransformedCylinder(0.012, 0.012, 1.48, 6, gx + bx, 1.85, -10.27));
    }
    ironGeos.push(
      makeTransformedBox(1.18, 0.025, 0.025, gx, 1.45, -10.27),
      makeTransformedBox(1.18, 0.025, 0.025, gx, 2.25, -10.27)
    );
  }
  // Stairwell 2nd-floor window frame at X = 4.9
  stoneGeos.push(
    makeTransformedBox(1.36, 0.10, 0.22, 4.9, 4.58, -10.32),
    makeTransformedBox(1.42, 0.12, 0.24, 4.9, 6.22, -10.32)
  );
  woodGeos.push(
    makeTransformedBox(1.14, 0.06, 0.09, 4.9, 4.64, -10.34),
    makeTransformedBox(1.14, 0.06, 0.09, 4.9, 6.16, -10.34),
    makeTransformedBox(0.06, 1.52, 0.09, 4.36, 5.4, -10.34),
    makeTransformedBox(0.06, 1.52, 0.09, 5.44, 5.4, -10.34),
    makeTransformedBox(0.045, 1.46, 0.07, 4.9, 5.4, -10.34),
    makeTransformedBox(1.08, 0.045, 0.07, 4.9, 5.52, -10.34)
  );

  // Study Window exterior architectural trim + low Juliet iron rail (kept below camera sightline)
  stoneGeos.push(
    makeTransformedBox(1.92, 0.14, 0.26, -2.2, 6.26, -10.30),
    makeTransformedBox(0.20, 0.18, 0.22, -2.85, 4.46, -10.30),
    makeTransformedBox(0.20, 0.18, 0.22, -1.55, 4.46, -10.30)
  );
  woodGeos.push(
    makeTransformedBox(0.07, 1.60, 0.14, -2.98, 5.4, -10.36),
    makeTransformedBox(0.07, 1.60, 0.14, -1.42, 5.4, -10.36),
    makeTransformedBox(1.64, 0.07, 0.14, -2.2, 6.18, -10.36)
  );
  ironGeos.push(
    makeTransformedBox(1.74, 0.035, 0.04, -2.2, 4.96, -10.12),
    makeTransformedBox(1.74, 0.025, 0.03, -2.2, 4.64, -10.12)
  );
  for (let jx = -2.96; jx <= -1.44; jx += 0.19) {
    ironGeos.push(makeTransformedCylinder(0.011, 0.011, 0.34, 6, jx, 4.80, -10.12));
  }

  // ONLY glowing 2nd-floor Apt #3 Living Room window: recessed backlit interior + 3D sheer curtains + divided wood mullions + shutters + Cairo balcony
  const apt3WindowGeo = trackGeo(new THREE.PlaneGeometry(1.78, 1.58));
  const apt3WindowMesh = new THREE.Mesh(apt3WindowGeo, litWindowMat);
  apt3WindowMesh.position.set(2.3, 5.4, -10.43);
  enableReflectionRecursive(apt3WindowMesh);
  root.add(apt3WindowMesh);

  // 3D semi-transparent inner curtain panels (1 merged mesh for parallax depth behind wooden mullions)
  const curtainGeos: THREE.BufferGeometry[] = [
    makeTransformedBox(0.24, 1.50, 0.018, 1.56, 5.4, -10.39, 0, 0.24, 0),
    makeTransformedBox(0.22, 1.50, 0.018, 1.76, 5.4, -10.40, 0, -0.22, 0),
    makeTransformedBox(0.22, 1.50, 0.018, 2.84, 5.4, -10.40, 0, 0.22, 0),
    makeTransformedBox(0.24, 1.50, 0.018, 3.04, 5.4, -10.39, 0, -0.24, 0),
  ];
  const curtainMesh = new THREE.Mesh(trackGeo(mergeNormalized(curtainGeos)), curtainMat);
  curtainMesh.renderOrder = 1;
  enableReflectionRecursive(curtainMesh);
  root.add(curtainMesh);

  // Divided wooden window frame, central mullion, transom + muntins, and opened side shutters
  woodGeos.push(
    makeTransformedBox(0.075, 1.60, 0.15, 1.42, 5.4, -10.34),
    makeTransformedBox(0.075, 1.60, 0.15, 3.18, 5.4, -10.34),
    makeTransformedBox(1.84, 0.075, 0.15, 2.3, 6.18, -10.34),
    makeTransformedBox(1.84, 0.075, 0.15, 2.3, 4.62, -10.34),
    makeTransformedBox(0.065, 1.56, 0.09, 2.3, 5.4, -10.34), // Center vertical mullion
    makeTransformedBox(1.74, 0.055, 0.08, 2.3, 5.82, -10.34), // Upper transom bar
    makeTransformedBox(1.74, 0.036, 0.06, 2.3, 5.42, -10.34), // Middle muntin
    makeTransformedBox(1.74, 0.036, 0.06, 2.3, 5.02, -10.34), // Lower muntin
    // Classic opened louvered wooden shutters flanking the window
    makeTransformedBox(0.42, 1.56, 0.05, 1.18, 5.4, -10.28, 0, 0.22, 0),
    makeTransformedBox(0.42, 1.56, 0.05, 3.42, 5.4, -10.28, 0, -0.22, 0)
  );

  // Stone lintel crown, projecting balcony slab & corbels beneath Apt #3 window
  stoneGeos.push(
    makeTransformedBox(2.12, 0.14, 0.24, 2.3, 6.26, -10.30),
    makeTransformedBox(2.38, 0.16, 0.92, 2.3, 4.46, -9.90),
    makeTransformedBox(0.24, 0.28, 0.56, 1.42, 4.24, -10.02),
    makeTransformedBox(0.24, 0.28, 0.56, 3.18, 4.24, -10.02)
  );

  // Wrought-iron balcony railing (handrail, rails, corner posts & vertical balusters)
  ironGeos.push(
    makeTransformedBox(2.28, 0.045, 0.05, 2.3, 5.34, -9.48), // Front top handrail
    makeTransformedBox(2.28, 0.03, 0.035, 2.3, 4.60, -9.48), // Front bottom rail
    makeTransformedBox(2.28, 0.025, 0.03, 2.3, 5.20, -9.48), // Decorative upper bar
    makeTransformedBox(0.045, 0.045, 0.86, 1.18, 5.34, -9.90), // West top rail
    makeTransformedBox(0.045, 0.045, 0.86, 3.42, 5.34, -9.90), // East top rail
    makeTransformedBox(0.05, 0.80, 0.05, 1.18, 4.94, -9.48), // Front-west post
    makeTransformedBox(0.05, 0.80, 0.05, 3.42, 4.94, -9.48) // Front-east post
  );
  for (let bx = 1.36; bx <= 3.241; bx += 0.188) {
    ironGeos.push(makeTransformedCylinder(0.012, 0.012, 0.74, 6, bx, 4.97, -9.48));
  }
  for (const bz of [-9.68, -9.90, -10.12]) {
    ironGeos.push(
      makeTransformedCylinder(0.012, 0.012, 0.74, 6, 1.18, 4.97, bz),
      makeTransformedCylinder(0.012, 0.012, 0.74, 6, 3.42, 4.97, bz)
    );
  }

  // Subtle warm window spill on Building #14 exterior facade
  const windowSpillLight = new THREE.PointLight('#f2b86d', 6.0, 9.5, 1.8);
  windowSpillLight.position.set(2.3, 5.3, -9.6);
  windowSpillLight.castShadow = false;
  root.add(windowSpillLight);

  // Half-open wrought-iron Building #14 Entrance Gate (pivoted at X = -0.95, Z = -10.5)
  const gateGroup = new THREE.Group();
  gateGroup.position.set(-0.95, 0, -10.5);
  gateGroup.rotation.y = 0.95; // Swung inward so player walks straight through cleanly
  const gateLeafGeo = trackGeo(new THREE.BoxGeometry(1.15, 2.35, 0.06));
  const gateLeaf = new THREE.Mesh(gateLeafGeo, darkIronMat);
  gateLeaf.position.set(0.58, 1.18, 0);
  gateGroup.add(gateLeaf);
  root.add(gateGroup);

  interactables.push({
    id: 'building_door',
    inspectableId: 'building_door',
    labelKey: 'hud.interactables.building_door',
    actionKey: 'hud.actions.openDoor',
    keyHint: 'E',
    object: gateGroup,
    focusPoint: new THREE.Vector3(-0.6, 1.25, -10.8),
    maxDistance: 3.0,
  });

  // Ground Floor Tiled Hallway (X = -2.2..6.5, Z = -10.5..-18.6)
  addBox(tileGeos, 8.8, 0.08, 8.4, 2.15, 0.02, -14.7, false);
  // Hallway walls (ground floor Y = 0..3.6)
  addBox(interiorPlasterGeos, 0.24, 3.6, 6.2, -2.2, 1.8, -13.6, true); // West hallway wall
  addBox(interiorPlasterGeos, 6.8, 3.6, 0.24, 1.1, 1.8, -16.5, true); // North hallway back wall
  addBox(interiorPlasterGeos, 0.24, 7.2, 8.4, 6.45, 3.6, -14.7, true); // East stairwell outer wall
  addBox(interiorPlasterGeos, 4.8, 7.2, 0.24, 4.15, 3.6, -18.75, true); // Far North stairwell back wall
  // Interior partition separating hallway from stair bottom (leaving wide entry Z = -10.6..-13.2 open!)
  addBox(interiorPlasterGeos, 0.2, 3.5, 3.3, 4.45, 1.75, -14.85, true);

  // Hallway dim warm light (no shadow)
  const hallLight = new THREE.PointLight('#d8a05c', 4.2, 9.5, 1.8);
  hallLight.position.set(0.5, 3.0, -12.6);
  hallLight.castShadow = false;
  root.add(hallLight);

  // C3: 4 Metal Mailboxes + Notice Board + Uncle Saber's Note on West Hallway Wall
  const c3Group = new THREE.Group();
  c3Group.position.set(-2.04, 1.45, -12.6);
  const mailboxBankGeo = trackGeo(new THREE.BoxGeometry(0.18, 0.62, 1.1));
  const mailboxBank = new THREE.Mesh(mailboxBankGeo, darkIronMat);
  const saberPaperGeo = trackGeo(new THREE.BoxGeometry(0.02, 0.28, 0.22));
  const saberPaper = new THREE.Mesh(saberPaperGeo, paperMat);
  saberPaper.position.set(0.10, 0.42, 0.15);
  const postalSlipGeo = trackGeo(new THREE.BoxGeometry(0.14, 0.015, 0.18));
  const postalSlip = new THREE.Mesh(postalSlipGeo, paperMat);
  postalSlip.position.set(0.12, -0.08, -0.18);
  postalSlip.rotation.z = -0.18;
  c3Group.add(mailboxBank, saberPaper, postalSlip);
  root.add(c3Group);

  interactables.push({
    id: 'c3_gate_note',
    inspectableId: 'C3',
    clueId: 'C3',
    labelKey: 'hud.interactables.gate_note',
    actionKey: 'hud.actions.read',
    keyHint: 'E',
    object: c3Group,
    focusPoint: new THREE.Vector3(-1.95, 1.5, -12.6),
    maxDistance: 3.0,
  });

  // Smooth Walkable Wooden Staircase (X = 4.55..6.35, Z = -11.4 -> -17.6, Y = 0 -> 3.6)
  // Slope: rise = 3.6m, run = 6.2m (~30.1 deg) — super smooth for BVH capsule!
  const stairStartZ = -11.4;
  const stairEndZ = -17.6;
  const stairRise = 3.6;
  const stairRun = Math.abs(stairEndZ - stairStartZ);
  const stairLen = Math.hypot(stairRun, stairRise);
  const stairAngle = Math.atan2(stairRise, stairRun);
  const stairCenterX = 5.45;
  const stairWidth = 1.78;

  // Single smooth continuous collision ramp (flush at Y=0 and Y=3.6, zero snagging!)
  colliderGeos.push(
    makeTransformedBox(
      stairWidth,
      0.24,
      stairLen + 0.15,
      stairCenterX,
      stairRise * 0.5 - 0.11,
      (stairStartZ + stairEndZ) * 0.5,
      stairAngle,
      0,
      0
    )
  );
  // Visual sloped wooden stringers flanking the stairs
  woodGeos.push(
    makeTransformedBox(
      0.1,
      0.28,
      stairLen,
      4.58,
      stairRise * 0.5 - 0.06,
      (stairStartZ + stairEndZ) * 0.5,
      stairAngle,
      0,
      0
    )
  );
  woodGeos.push(
    makeTransformedBox(
      0.1,
      0.28,
      stairLen,
      6.32,
      stairRise * 0.5 - 0.06,
      (stairStartZ + stairEndZ) * 0.5,
      stairAngle,
      0,
      0
    )
  );
  // Wooden handrail along left (West) side of stairs
  woodGeos.push(
    makeTransformedBox(
      0.08,
      0.08,
      stairLen,
      4.62,
      stairRise * 0.5 + 0.92,
      (stairStartZ + stairEndZ) * 0.5,
      stairAngle,
      0,
      0
    )
  );

  // 2nd Floor Landing split so stairwell opening (X=4.55..6.45, Z=-11.4..-17.55) has full headroom
  // 1) West corridor landing leading to Apt #3 doorway (X = 1.8..4.55, Z = -16.0..-18.67, Y = 3.6)
  addBox(woodGeos, 2.75, 0.16, 2.67, 3.175, 3.52, -17.335, true);
  // 2) Top-of-stairs landing platform starting flush where ramp ends (X = 4.55..6.45, Z = -17.55..-18.67, Y = 3.6)
  addBox(woodGeos, 1.9, 0.16, 1.12, 5.5, 3.52, -18.11, true);
  // Landing west wall enclosing the landing
  addBox(interiorPlasterGeos, 0.24, 3.6, 2.75, 1.8, 5.4, -17.35, true);

  /* ========================================================================== */
  /* N4: LIT AJAR APT #3 LIVING ROOM (-4.5..4.5, Y = 3.6, Z = -16.0..-10.6)     */
  /* ========================================================================== */

  // Apartment & Study Wooden Floor Slab (Y = 3.6 top surface)
  addBox(woodGeos, 9.2, 0.22, 5.6, 0.0, 3.49, -13.3, true);
  // Ceiling Slab over Apt #3 & Study (Y = 6.95)
  addBox(interiorPlasterGeos, 11.4, 0.2, 8.2, 0.9, 7.05, -14.6, false);

  // Apartment Outer Walls (2nd Floor Y = 3.6..7.0)
  addBox(interiorPlasterGeos, 0.24, 3.5, 5.6, -4.55, 5.35, -13.3, true); // West wall
  addBox(interiorPlasterGeos, 0.24, 3.5, 5.6, 4.55, 5.35, -13.3, true); // East wall
  // North wall (Z = -16.0) with Ajar Apt #3 Doorway at X = 2.5..3.7!
  addBox(interiorPlasterGeos, 7.0, 3.5, 0.24, -1.0, 5.35, -16.0, true); // Left of doorway
  addBox(interiorPlasterGeos, 0.9, 3.5, 0.24, 4.15, 5.35, -16.0, true); // Right of doorway
  addBox(interiorPlasterGeos, 1.25, 1.15, 0.24, 3.1, 6.52, -16.0, true); // Header above doorway

  // Ajar Wooden Apartment #3 Door (hinged at X = 2.5, Z = -16.0, swung inward ~48° so player walks right in)
  const aptDoorGroup = new THREE.Group();
  aptDoorGroup.position.set(2.5, 3.6, -16.0);
  aptDoorGroup.rotation.y = -0.82;
  const aptDoorGeo = trackGeo(new THREE.BoxGeometry(1.14, 2.25, 0.07));
  const aptDoorMesh = new THREE.Mesh(aptDoorGeo, woodMat);
  aptDoorMesh.position.set(0.57, 1.125, 0);
  const aptHandleGeo = trackGeo(new THREE.SphereGeometry(0.045, 8, 8));
  const aptHandle = new THREE.Mesh(aptHandleGeo, brassMat);
  aptHandle.position.set(1.0, 1.05, -0.06);
  aptDoorGroup.add(aptDoorMesh, aptHandle);
  root.add(aptDoorGroup);

  interactables.push({
    id: 'apartment_door',
    inspectableId: 'apartment_door',
    labelKey: 'hud.interactables.apartment_door',
    actionKey: 'hud.actions.openDoor',
    keyHint: 'E',
    object: aptDoorGroup,
    focusPoint: new THREE.Vector3(2.9, 4.8, -15.6),
    maxDistance: 3.0,
  });

  // Warm Apartment Main Light (switched off if player chooses 'take_watch')
  const apartmentLight = new THREE.PointLight('#f2b86d', 11.5, 13.5, 1.6);
  apartmentLight.position.set(1.6, 6.35, -13.3);
  apartmentLight.castShadow = false;
  root.add(apartmentLight);

  // Dining Table at (1.7, 3.6, -13.1)
  addBox(woodGeos, 1.5, 0.07, 0.95, 1.7, 4.38, -13.1, true);
  addBox(woodGeos, 0.08, 0.76, 0.08, 1.02, 3.98, -12.7, false);
  addBox(woodGeos, 0.08, 0.76, 0.08, 2.38, 3.98, -12.7, false);
  addBox(woodGeos, 0.08, 0.76, 0.08, 1.02, 3.98, -13.5, false);
  addBox(woodGeos, 0.08, 0.76, 0.08, 2.38, 3.98, -13.5, false);
  colliderGeos.push(makeTransformedBox(1.56, 0.9, 1.02, 1.7, 4.05, -13.1));
  fakeAoTransforms.push({ x: 1.7, y: 3.615, z: -13.1, sx: 1.8, sz: 1.3 });

  // Dining chair beside table
  addBox(woodGeos, 0.44, 0.05, 0.44, 1.7, 4.05, -12.35, false);
  addBox(woodGeos, 0.44, 0.52, 0.05, 1.7, 4.32, -12.15, false);

  // Extra: Cold Glass of Tea on table (tea_cup)
  const teaCupGroup = new THREE.Group();
  teaCupGroup.position.set(1.38, 4.46, -13.05);
  const cupGeo = trackGeo(new THREE.CylinderGeometry(0.042, 0.034, 0.1, 12));
  const cupMesh = new THREE.Mesh(cupGeo, darkGlassMat);
  const teaLiquidGeo = trackGeo(new THREE.CylinderGeometry(0.036, 0.032, 0.05, 12));
  const teaLiquidMat = trackMat(
    new THREE.MeshStandardMaterial({ color: '#4a1e0e', roughness: 0.15, metalness: 0.0 })
  );
  const teaLiquid = new THREE.Mesh(teaLiquidGeo, teaLiquidMat);
  teaLiquid.position.y = -0.012;
  teaCupGroup.add(cupMesh, teaLiquid);
  root.add(teaCupGroup);

  interactables.push({
    id: 'extra_tea_cup',
    inspectableId: 'tea_cup',
    extraId: 'tea_cup',
    labelKey: 'hud.interactables.tea_cup',
    actionKey: 'hud.actions.inspect',
    keyHint: 'E',
    object: teaCupGroup,
    focusPoint: new THREE.Vector3(1.38, 4.48, -13.05),
    maxDistance: 2.8,
  });

  // C4: Open Pocket Notebook + Reading Glasses on table
  const c4NotebookGroup = new THREE.Group();
  c4NotebookGroup.position.set(1.96, 4.43, -13.12);
  c4NotebookGroup.rotation.y = -0.24;
  const nbCoverGeo = trackGeo(new THREE.BoxGeometry(0.32, 0.018, 0.22));
  const nbCover = new THREE.Mesh(nbCoverGeo, darkIronMat);
  const nbPagesGeo = trackGeo(new THREE.BoxGeometry(0.3, 0.015, 0.2));
  const nbPages = new THREE.Mesh(nbPagesGeo, paperMat);
  nbPages.position.y = 0.012;
  c4NotebookGroup.add(nbCover, nbPages);
  root.add(c4NotebookGroup);

  interactables.push({
    id: 'c4_notebook',
    inspectableId: 'C4',
    clueId: 'C4',
    labelKey: 'hud.interactables.apartment_notebook',
    actionKey: 'hud.actions.read',
    keyHint: 'E',
    object: c4NotebookGroup,
    focusPoint: new THREE.Vector3(1.96, 4.46, -13.12),
    maxDistance: 2.8,
  });

  // Extra: Stacked Labeled Moving Boxes in Living Room (moving_boxes)
  const movingBoxesGroup = new THREE.Group();
  movingBoxesGroup.position.set(-2.2, 3.6, -15.25);
  const mb1 = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.68, 0.54, 0.56)), cardboardMat);
  mb1.position.set(0, 0.27, 0);
  const mb2 = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.62, 0.48, 0.52)), cardboardMat);
  mb2.position.set(0.72, 0.24, 0.06);
  mb2.rotation.y = 0.14;
  const mb3 = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.56, 0.44, 0.48)), cardboardMat);
  mb3.position.set(0.12, 0.76, -0.02);
  mb3.rotation.y = -0.18;
  movingBoxesGroup.add(mb1, mb2, mb3);
  root.add(movingBoxesGroup);
  colliderGeos.push(makeTransformedBox(1.5, 1.1, 0.75, -1.85, 4.15, -15.22));
  fakeAoTransforms.push({ x: -1.85, y: 3.615, z: -15.22, sx: 1.7, sz: 0.95 });

  // Additional static background cardboard boxes on East wall
  addBox(cardboardGeos, 0.58, 0.48, 0.52, 3.95, 3.84, -12.1, true, 0, 0.1, 0);
  addBox(cardboardGeos, 0.52, 0.42, 0.46, 3.92, 4.29, -12.15, false, 0, -0.15, 0);

  interactables.push({
    id: 'extra_moving_boxes',
    inspectableId: 'moving_boxes',
    extraId: 'moving_boxes',
    labelKey: 'hud.interactables.moving_boxes',
    actionKey: 'hud.actions.inspect',
    keyHint: 'E',
    object: movingBoxesGroup,
    focusPoint: new THREE.Vector3(-1.95, 4.2, -15.2),
    maxDistance: 3.0,
  });

  // Sideboard & C5: Retro Wooden Radio with glowing amber dial
  addBox(woodGeos, 1.45, 0.86, 0.48, 0.35, 4.03, -15.52, true);
  fakeAoTransforms.push({ x: 0.35, y: 3.615, z: -15.52, sx: 1.65, sz: 0.7 });

  const radioPosition = new THREE.Vector3(0.35, 4.62, -15.48);
  const radioGroup = new THREE.Group();
  radioGroup.position.copy(radioPosition);
  const radioBody = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.46, 0.28, 0.24)), woodMat);
  const radioDial = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.28, 0.08, 0.02)), radioDialMat);
  radioDial.position.set(-0.04, 0.04, 0.125);
  const radioKnob1 = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.028, 0.028, 0.03, 10)), brassMat);
  radioKnob1.rotation.x = Math.PI / 2;
  radioKnob1.position.set(0.15, 0.04, 0.13);
  const radioKnob2 = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.028, 0.028, 0.03, 10)), brassMat);
  radioKnob2.rotation.x = Math.PI / 2;
  radioKnob2.position.set(0.15, -0.05, 0.13);
  radioGroup.add(radioBody, radioDial, radioKnob1, radioKnob2);
  root.add(radioGroup);

  interactables.push({
    id: 'c5_radio',
    inspectableId: 'radio',
    clueId: 'C5',
    labelKey: 'hud.interactables.radio',
    actionKey: 'hud.actions.tune',
    keyHint: 'R',
    object: radioGroup,
    focusPoint: radioPosition.clone(),
    maxDistance: 3.0,
  });

  /* ========================================================================== */
  /* N5: LOCKED INNER STUDY ROOM (-4.5..-0.4, Y = 3.6, Z = -13.2..-10.6)        */
  /* ========================================================================== */

  // Partition walls separating N4 (Living) and N5 (Study)
  // East study partition wall at X = -0.4, Z = -13.2..-10.6
  addBox(interiorPlasterGeos, 0.2, 3.5, 2.7, -0.4, 5.35, -11.9, true);
  // North study partition wall at Z = -13.2 with Doorway opening at X = -2.4..-1.3, Y = 3.6..5.85
  addBox(interiorPlasterGeos, 2.15, 3.5, 0.2, -3.48, 5.35, -13.2, true); // West of study door
  addBox(interiorPlasterGeos, 0.9, 3.5, 0.2, -0.85, 5.35, -13.2, true); // East of study door
  addBox(interiorPlasterGeos, 1.15, 1.25, 0.2, -1.85, 6.48, -13.2, true); // Above study door

  // Swinging Study Door Pivot (NOT in static colliderGeometry; blocked by studyDoorClosedCollider!)
  const studyDoorPivot = new THREE.Group();
  studyDoorPivot.name = 'StudyDoorPivot';
  studyDoorPivot.position.set(-2.4, 3.6, -13.2);
  const studyDoorMesh = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.08, 2.24, 0.07)), woodMat);
  studyDoorMesh.position.set(0.54, 1.12, 0);
  const studyDoorKnob = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.045, 8, 8)), brassMat);
  studyDoorKnob.position.set(0.95, 1.05, -0.06);
  studyDoorPivot.add(studyDoorMesh, studyDoorKnob);
  root.add(studyDoorPivot);

  const studyDoorClosedCollider = new THREE.Box3(
    new THREE.Vector3(-2.45, 3.6, -13.38),
    new THREE.Vector3(-1.25, 5.9, -13.02)
  );

  // C6: 4-Digit Mechanical Keypad beside Study Door
  const keypadGroup = new THREE.Group();
  keypadGroup.position.set(-1.12, 5.02, -13.32);
  const keypadPlate = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.16, 0.24, 0.04)), darkIronMat);
  const keypadLedMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#e89b48',
      emissive: '#e89b48',
      emissiveIntensity: 2.2,
      toneMapped: false,
    })
  );
  const keypadLed = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.08, 0.03, 0.02)), keypadLedMat);
  keypadLed.position.set(0, 0.07, -0.02);
  keypadGroup.add(keypadPlate, keypadLed);
  root.add(keypadGroup);

  interactables.push({
    id: 'c6_study_keypad',
    inspectableId: 'study_keypad',
    clueId: 'C6',
    labelKey: 'hud.interactables.study_keypad',
    actionKey: 'hud.actions.unlock',
    keyHint: 'E',
    object: keypadGroup,
    focusPoint: new THREE.Vector3(-1.12, 5.02, -13.35),
    maxDistance: 2.8,
  });

  // Inside Study Room: Lone taped box "حاجة كريم" (karim_box)
  const karimBoxGroup = new THREE.Group();
  karimBoxGroup.position.set(-3.65, 3.6, -12.35);
  karimBoxGroup.rotation.y = 0.22;
  const karimBoxMesh = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.62, 0.48, 0.52)), cardboardMat);
  karimBoxMesh.position.y = 0.24;
  const karimLabel = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.26, 0.1, 0.01)), paperMat);
  karimLabel.position.set(0, 0.28, 0.265);
  karimBoxGroup.add(karimBoxMesh, karimLabel);
  root.add(karimBoxGroup);
  colliderGeos.push(makeTransformedBox(0.7, 0.56, 0.6, -3.65, 3.88, -12.35));
  fakeAoTransforms.push({ x: -3.65, y: 3.615, z: -12.35, sx: 0.85, sz: 0.78 });

  interactables.push({
    id: 'extra_karim_box',
    inspectableId: 'karim_box',
    extraId: 'karim_box',
    labelKey: 'hud.interactables.karim_box',
    actionKey: 'hud.actions.inspect',
    keyHint: 'E',
    object: karimBoxGroup,
    focusPoint: new THREE.Vector3(-3.65, 3.92, -12.35),
    maxDistance: 2.8,
  });

  // Wooden Desk in front of the Half-Open Study Window (-2.2, 3.6, -11.25)
  addBox(woodGeos, 1.55, 0.07, 0.72, -2.2, 4.36, -11.25, true);
  addBox(woodGeos, 0.08, 0.74, 0.66, -2.9, 3.97, -11.25, false);
  addBox(woodGeos, 0.08, 0.74, 0.66, -1.5, 3.97, -11.25, false);
  colliderGeos.push(makeTransformedBox(1.6, 0.85, 0.78, -2.2, 4.02, -11.25));
  fakeAoTransforms.push({ x: -2.2, y: 3.615, z: -11.25, sx: 1.85, sz: 0.95 });

  // Extra: Eviction / Handover Notice on Desk
  const evictionMesh = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.24, 0.012, 0.32)), paperMat);
  evictionMesh.position.set(-2.62, 4.405, -11.22);
  evictionMesh.rotation.y = 0.16;
  root.add(evictionMesh);

  interactables.push({
    id: 'extra_eviction_notice',
    inspectableId: 'eviction_notice',
    extraId: 'eviction_notice',
    labelKey: 'hud.interactables.eviction_notice',
    actionKey: 'hud.actions.read',
    keyHint: 'E',
    object: evictionMesh,
    focusPoint: new THREE.Vector3(-2.62, 4.44, -11.22),
    maxDistance: 2.8,
  });

  // C7: Parcel on Desk (unopened state vs opened state with wristwatch + 2-line note)
  const parcelZoneRoot = new THREE.Group();
  parcelZoneRoot.position.set(-1.95, 4.40, -11.25);
  root.add(parcelZoneRoot);

  const parcelDeskMesh = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.36, 0.16, 0.28)), cardboardMat);
  parcelDeskMesh.position.set(0, 0.08, 0);
  parcelDeskMesh.rotation.y = -0.14;
  parcelZoneRoot.add(parcelDeskMesh);

  const parcelOpenedGroup = new THREE.Group();
  parcelOpenedGroup.visible = false;
  const openBase = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.38, 0.06, 0.3)), cardboardMat);
  openBase.position.set(0, 0.03, 0);
  const openFlapL = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.18, 0.015, 0.3)), cardboardMat);
  openFlapL.position.set(-0.24, 0.05, 0);
  openFlapL.rotation.z = 0.32;
  const openFlapR = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.18, 0.015, 0.3)), cardboardMat);
  openFlapR.position.set(0.24, 0.05, 0);
  openFlapR.rotation.z = -0.32;
  const twoLineNote = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.18, 0.008, 0.12)), paperMat);
  twoLineNote.position.set(0.06, 0.066, 0.04);
  twoLineNote.rotation.y = 0.18;

  // Repaired Wristwatch (hidden if player picks 'take_watch')
  const watchMesh = new THREE.Group();
  watchMesh.position.set(-0.06, 0.072, -0.02);
  const watchCase = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.036, 0.036, 0.014, 16)), brassMat);
  const watchFace = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.03, 0.03, 0.016, 16)), paperMat);
  const watchStrap = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.026, 0.008, 0.16)), darkIronMat);
  watchMesh.add(watchCase, watchFace, watchStrap);

  parcelOpenedGroup.add(openBase, openFlapL, openFlapR, twoLineNote, watchMesh);
  parcelZoneRoot.add(parcelOpenedGroup);

  interactables.push({
    id: 'c7_desk_parcel',
    inspectableId: 'parcel',
    clueId: 'C7',
    labelKey: 'hud.interactables.desk_parcel',
    actionKey: 'hud.actions.openParcel',
    keyHint: 'E',
    object: parcelZoneRoot,
    focusPoint: new THREE.Vector3(-1.95, 4.48, -11.25),
    maxDistance: 2.8,
  });

  // Half-Open Study Window overlooking the Plaza, Fountain & Delivery Scooter
  const studyWindowPosition = new THREE.Vector3(-2.2, 5.15, -10.55);
  const studyWindowFrame = new THREE.Group();
  studyWindowFrame.position.set(-2.2, 5.4, -10.52);
  // Left shutter slightly ajar, right shutter open for unobstructed view down to plaza
  const sashGeo = trackGeo(new THREE.BoxGeometry(0.76, 1.56, 0.05));
  const leftSash = new THREE.Mesh(sashGeo, woodMat);
  leftSash.position.set(-0.62, 0, -0.18);
  leftSash.rotation.y = -0.52;
  const sillGeo = trackGeo(new THREE.BoxGeometry(1.75, 0.08, 0.38));
  const sillMesh = new THREE.Mesh(sillGeo, stoneMat);
  sillMesh.position.set(0, -0.8, 0);
  // Subtle invisible/thin trigger bar across sill for raycasting study_window
  studyWindowFrame.add(leftSash, sillMesh);
  root.add(studyWindowFrame);

  interactables.push({
    id: 'study_window',
    inspectableId: 'study_window',
    labelKey: 'hud.interactables.study_window',
    actionKey: 'hud.actions.lookWindow',
    keyHint: 'E',
    object: studyWindowFrame,
    focusPoint: studyWindowPosition.clone(),
    maxDistance: 3.0,
  });

  /* ========================================================================== */
  /* INSTANCED REPEATED ARCHITECTURE (Curbs, Facade Windows, Stair Treads, AO)  */
  /* ========================================================================== */

  const dummy = new THREE.Object3D();

  // 1. Instanced Wooden Stair Treads (18 treads along staircase)
  const treadCount = 18;
  const treadGeo = trackGeo(new THREE.BoxGeometry(stairWidth - 0.14, 0.05, 0.36));
  const treadInst = new THREE.InstancedMesh(treadGeo, woodMat, treadCount);
  for (let i = 0; i < treadCount; i++) {
    const t = (i + 0.5) / treadCount;
    dummy.position.set(stairCenterX, t * stairRise, stairStartZ - t * stairRun);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    treadInst.setMatrixAt(i, dummy.matrix);
  }
  treadInst.instanceMatrix.needsUpdate = true;
  root.add(treadInst);

  // 2. Instanced Stair Balusters (12 posts)
  const balusterCount = 12;
  const balusterGeo = trackGeo(new THREE.BoxGeometry(0.05, 0.92, 0.05));
  const balusterInst = new THREE.InstancedMesh(balusterGeo, woodMat, balusterCount);
  for (let i = 0; i < balusterCount; i++) {
    const t = (i + 0.5) / balusterCount;
    dummy.position.set(4.62, t * stairRise + 0.46, stairStartZ - t * stairRun);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    balusterInst.setMatrixAt(i, dummy.matrix);
  }
  balusterInst.instanceMatrix.needsUpdate = true;
  root.add(balusterInst);

  // 3. Instanced Curb Stones along West, East, and South plaza edges
  const curbMatrices: THREE.Matrix4[] = [];
  for (let z = -10; z <= 11; z += 1.5) {
    dummy.position.set(-11.55, 0.08, z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(0.22, 0.16, 1.42);
    dummy.updateMatrix();
    curbMatrices.push(dummy.matrix.clone());

    dummy.position.set(11.55, 0.08, z);
    dummy.updateMatrix();
    curbMatrices.push(dummy.matrix.clone());
  }
  for (let x = -11; x <= 11; x += 1.5) {
    dummy.position.set(x, 0.08, 11.75);
    dummy.rotation.set(0, Math.PI / 2, 0);
    dummy.scale.set(0.22, 0.16, 1.42);
    dummy.updateMatrix();
    curbMatrices.push(dummy.matrix.clone());
  }
  const curbGeo = trackGeo(new THREE.BoxGeometry(1, 1, 1));
  const curbInst = new THREE.InstancedMesh(curbGeo, stoneMat, curbMatrices.length);
  curbMatrices.forEach((m, i) => curbInst.setMatrixAt(i, m));
  curbInst.instanceMatrix.needsUpdate = true;
  enableReflectionRecursive(curbInst);
  root.add(curbInst);

  // 4. Instanced Dark Night Windows on surrounding facades & Building #14 secondary bays + stone/wood frames
  const winMatrices: THREE.Matrix4[] = [];
  const pushFramedWindow = (
    wx: number,
    wy: number,
    wz: number,
    rotY: number,
    w = 1.2,
    h = 1.55,
    addTrim = true
  ) => {
    dummy.position.set(wx, wy, wz);
    dummy.rotation.set(0, rotY, 0);
    dummy.scale.set(w, h, 0.10);
    dummy.updateMatrix();
    winMatrices.push(dummy.matrix.clone());

    if (addTrim) {
      stoneGeos.push(
        makeTransformedBox(w + 0.26, 0.11, 0.20, wx, wy - h * 0.5 - 0.06, wz, 0, rotY, 0),
        makeTransformedBox(w + 0.30, 0.12, 0.22, wx, wy + h * 0.5 + 0.06, wz, 0, rotY, 0)
      );
      woodGeos.push(
        makeTransformedBox(0.06, h, 0.14, wx - Math.cos(rotY) * (w * 0.48), wy, wz + Math.sin(rotY) * (w * 0.48), 0, rotY, 0),
        makeTransformedBox(0.06, h, 0.14, wx + Math.cos(rotY) * (w * 0.48), wy, wz - Math.sin(rotY) * (w * 0.48), 0, rotY, 0),
        makeTransformedBox(w, 0.06, 0.14, wx, wy + h * 0.48, wz, 0, rotY, 0),
        makeTransformedBox(w, 0.06, 0.14, wx, wy - h * 0.48, wz, 0, rotY, 0),
        makeTransformedBox(0.045, h - 0.08, 0.12, wx, wy, wz, 0, rotY, 0),
        makeTransformedBox(w - 0.08, 0.045, 0.12, wx, wy + 0.14, wz, 0, rotY, 0)
      );
    }
  };

  for (const y of [2.4, 5.4]) {
    // East facade windows
    for (let z = -8; z <= 10; z += 4.2) {
      pushFramedWindow(13.15, y, z, -Math.PI / 2);
    }
    // South facade windows
    for (let x = -9; x <= 9; x += 4.5) {
      pushFramedWindow(x, y, 13.15, 0);
    }
    // North-West & North-East flanking buildings
    for (const nx of [-8.6, -11.2, 8.8, 11.4]) {
      pushFramedWindow(nx, y, -10.48, 0);
    }
    // West-North & West-South flanking buildings
    for (const wz of [-8.2, 5.2, 9.2]) {
      pushFramedWindow(-12.38, y, wz, Math.PI / 2);
    }
  }
  // Building #14 ground-floor & stairwell glass (trim already added above)
  pushFramedWindow(-3.2, 1.85, -10.35, 0, 1.2, 1.5, false);
  pushFramedWindow(3.8, 1.85, -10.35, 0, 1.2, 1.5, false);
  pushFramedWindow(4.9, 5.4, -10.35, 0, 1.08, 1.48, false);
  // Café upper-floor windows (spaced wide around the signboard)
  pushFramedWindow(-11.78, 4.55, -4.3, Math.PI / 2, 1.15, 1.4, true);
  pushFramedWindow(-11.78, 4.55, 0.3, Math.PI / 2, 1.15, 1.4, true);

  // Horizontal stone cornices & simple balconies on surrounding perimeter buildings
  stoneGeos.push(
    makeTransformedBox(0.32, 0.18, 25.6, 13.12, 3.65, 0.5), // East mid cornice
    makeTransformedBox(0.36, 0.22, 25.8, 13.10, 7.6, 0.5), // East roof cornice
    makeTransformedBox(28.0, 0.18, 0.32, 0, 3.65, 13.12), // South mid cornice
    makeTransformedBox(28.2, 0.22, 0.36, 0, 7.6, 13.10), // South roof cornice
    makeTransformedBox(7.8, 0.18, 0.32, -9.3, 3.65, -10.42), // NW mid cornice
    makeTransformedBox(6.8, 0.18, 0.32, 10.0, 3.65, -10.42) // NE mid cornice
  );

  // Simple wrought-iron balconies on East & North flanking facades
  for (const ez of [-3.8, 4.6]) {
    stoneGeos.push(makeTransformedBox(0.75, 0.14, 1.85, 12.82, 4.46, ez));
    ironGeos.push(
      makeTransformedBox(0.04, 0.04, 1.82, 12.48, 5.26, ez),
      makeTransformedBox(0.72, 0.04, 0.04, 12.82, 5.26, ez - 0.90),
      makeTransformedBox(0.72, 0.04, 0.04, 12.82, 5.26, ez + 0.90)
    );
    for (let bz = ez - 0.82; bz <= ez + 0.821; bz += 0.205) {
      ironGeos.push(makeTransformedCylinder(0.012, 0.012, 0.74, 6, 12.48, 4.88, bz));
    }
  }
  for (const nx of [-8.6, 8.8]) {
    stoneGeos.push(makeTransformedBox(1.85, 0.14, 0.75, nx, 4.46, -10.15));
    ironGeos.push(
      makeTransformedBox(1.82, 0.04, 0.04, nx, 5.26, -9.80),
      makeTransformedBox(0.04, 0.04, 0.72, nx - 0.90, 5.26, -10.15),
      makeTransformedBox(0.04, 0.04, 0.72, nx + 0.90, 5.26, -10.15)
    );
    for (let bx = nx - 0.82; bx <= nx + 0.821; bx += 0.205) {
      ironGeos.push(makeTransformedCylinder(0.012, 0.012, 0.74, 6, bx, 4.88, -9.80));
    }
  }

  const winFrameGeo = trackGeo(new THREE.BoxGeometry(1, 1, 1));
  const winInst = new THREE.InstancedMesh(winFrameGeo, darkGlassMat, winMatrices.length);
  winMatrices.forEach((m, i) => winInst.setMatrixAt(i, m));
  winInst.instanceMatrix.needsUpdate = true;
  enableReflectionRecursive(winInst);
  root.add(winInst);

  // 5. Instanced Fake AO Contact Decals (1 single draw call!)
  const aoPlaneGeo = trackGeo(new THREE.PlaneGeometry(1, 1));
  aoPlaneGeo.rotateX(-Math.PI / 2);
  const aoInst = new THREE.InstancedMesh(aoPlaneGeo, fakeAoMat, fakeAoTransforms.length);
  fakeAoTransforms.forEach((t, i) => {
    dummy.position.set(t.x, t.y, t.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(t.sx, 1, t.sz);
    dummy.updateMatrix();
    aoInst.setMatrixAt(i, dummy.matrix);
  });
  aoInst.instanceMatrix.needsUpdate = true;
  root.add(aoInst);

  /* ========================================================================== */
  /* MERGE STATIC BUCKETS BY MATERIAL (Low Draw Call Budget)                    */
  /* ========================================================================== */

  const addMerged = (
    name: string,
    geos: THREE.BufferGeometry[],
    mat: THREE.Material,
    reflect: boolean,
    castShadow = false,
    receiveShadow = true
  ) => {
    if (geos.length === 0) return;
    const merged = trackGeo(mergeNormalized(geos));
    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = name;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    if (reflect) {
      enableReflectionRecursive(mesh);
    }
    root.add(mesh);
  };

  addMerged('StaticBrickFacades', brickGeos, brickMat, true, true, true);
  addMerged('StaticPlasterExterior', plasterGeos, plasterMat, true, true, true);
  addMerged('StaticInteriorPlaster', interiorPlasterGeos, interiorPlasterMat, false, false, true);
  addMerged('StaticWood', woodGeos, woodMat, true, false, true);
  addMerged('StaticStone', stoneGeos, stoneMat, true, true, true);
  addMerged('StaticDarkIron', ironGeos, darkIronMat, true, false, true);
  addMerged('StaticHallwayTiles', tileGeos, tileMat, false, false, true);
  addMerged('StaticCardboard', cardboardGeos, cardboardMat, false, false, true);

  // Merge watertight collider geometry (excluding dynamic studyDoorPivot)
  const colliderGeometry = trackGeo(mergeColliderGeometries(colliderGeos));

  scene.add(root);

  /* ========================================================================== */
  /* Spatial Queries & Per-Frame Update (0 allocations)                         */
  /* ========================================================================== */

  const spawnPosition = new THREE.Vector3(2.8, 0, 10.6);
  const spawnYaw = 0.14;
  let currentStudyDoorAngle = 0;

  function getZoneAt(pos: THREE.Vector3): PlayerZone {
    if (pos.y >= 3.1) {
      if (pos.x >= -4.6 && pos.x <= -0.35 && pos.z >= -13.25 && pos.z <= -10.5) {
        return 'study';
      }
      if (pos.x >= -4.6 && pos.x <= 4.65 && pos.z >= -16.15 && pos.z <= -10.5) {
        return 'apartment';
      }
      return 'hallway';
    }
    if (pos.z < -10.45 && pos.x >= -2.35 && pos.x <= 6.55) {
      return 'hallway';
    }
    return 'exterior';
  }

  function getSurfaceAt(pos: THREE.Vector3): SurfaceType {
    if (pos.y >= 3.1) {
      if (pos.x >= -4.6 && pos.x <= 4.65 && pos.z >= -16.15 && pos.z <= -10.5) {
        return 'apartment_floor';
      }
      return 'wood_stairs';
    }
    if (pos.y > 0.16 && pos.x >= 4.35 && pos.x <= 6.55) {
      return 'wood_stairs';
    }
    if (pos.z < -10.45 && pos.x >= -2.35 && pos.x <= 6.55) {
      return 'stone_hall';
    }
    return getPuddleDepthAt(pos.x, pos.z) > 0.35 ? 'puddle' : 'wet_asphalt';
  }

  function update(
    elapsedTime: number,
    dt: number,
    state: {
      studyDoorUnlocked: boolean;
      parcelOpened: boolean;
      epilogueChoice: EpilogueChoice;
      tensionLevel: number;
    }
  ): void {
    wetAsphalt.update(elapsedTime);

    // Subtle organic sodium lamp shimmer (no allocations)
    for (let i = 0; i < streetLamps.length; i++) {
      const lamp = streetLamps[i];
      lamp.coneMaterial.uniforms.uTime.value = elapsedTime;
      const shimmer = 0.96 + 0.04 * Math.sin(elapsedTime * 2.7 + lamp.phase);
      lamp.pointLight.intensity = 11.5 * shimmer;
    }

    // Smoothly swing study door open when unlocked
    const targetAngle = state.studyDoorUnlocked ? -1.62 : 0;
    const blend = 1 - Math.exp(-5.5 * dt);
    currentStudyDoorAngle += (targetAngle - currentStudyDoorAngle) * blend;
    studyDoorPivot.rotation.y = currentStudyDoorAngle;

    // Keypad LED shifts from amber to soft green once unlocked
    if (state.studyDoorUnlocked) {
      keypadLedMat.emissive.setHex(0x4ade80);
      keypadLedMat.color.setHex(0x4ade80);
    }

    // Toggle unopened vs opened parcel on study desk
    parcelDeskMesh.visible = !state.parcelOpened;
    parcelOpenedGroup.visible = state.parcelOpened;
    watchMesh.visible = state.parcelOpened && state.epilogueChoice !== 'take_watch';

    // Epilogue choice: 'take_watch' switches off the apartment light
    const targetAptIntensity =
      state.epilogueChoice === 'take_watch'
        ? 0.0
        : 11.5 - state.tensionLevel * 1.4;
    apartmentLight.intensity += (targetAptIntensity - apartmentLight.intensity) * blend;
    litWindowMat.emissiveIntensity =
      state.epilogueChoice === 'take_watch' ? 0.06 : 2.35;
    curtainMat.emissiveIntensity =
      state.epilogueChoice === 'take_watch' ? 0.04 : 0.72;
    windowSpillLight.intensity =
      state.epilogueChoice === 'take_watch' ? 0.0 : 6.0;
  }

  function dispose(): void {
    scene.remove(root);
    reflector.dispose();
    wetAsphalt.material.dispose();
    textures.dispose();
    for (const d of disposables) {
      d.dispose();
    }
  }

  return {
    root,
    colliderGeometry,
    interactables,
    streetLamps,
    wetAsphalt,
    reflector,
    spawnPosition,
    spawnYaw,
    studyDoorPivot,
    studyDoorClosedCollider,
    parcelDeskMesh,
    parcelOpenedGroup,
    watchMesh,
    apartmentLight,
    radioPosition,
    fountainPosition,
    cafeHumPosition,
    studyWindowPosition,
    getZoneAt,
    getSurfaceAt,
    update,
    dispose,
  };
}
