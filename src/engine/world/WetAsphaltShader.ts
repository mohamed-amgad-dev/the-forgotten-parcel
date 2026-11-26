import * as THREE from 'three';
import type { ProceduralTextureSet } from './ProceduralTextures';

export interface WetAsphaltUniforms {
  uTime: { value: number };
  uWetness: { value: number };
  uPuddleMask: { value: THREE.Texture };
  uDripCenters: { value: THREE.Vector4[] };
}

interface InternalReflectorUniforms {
  uReflectorMap: { value: THREE.Texture };
  uReflectorMatrix: { value: THREE.Matrix4 };
  uHasReflector: { value: number };
  uReflectorStrength: { value: number };
}

function createFallbackBlackTexture(): THREE.DataTexture {
  const data = new Uint8Array([0, 0, 0, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Post-rain wet asphalt material implementing Sébastien Lagarde's physically-based wet surface
 * equations via onBeforeCompile:
 *  - Unified puddle/cavity mask driving dielectric porosity darkening, roughness, normal flattening,
 *    water F0 (ior 1.33 -> F0 ~ 0.02), sparse post-rain drip ripples, and projected planar reflections.
 */
export function createWetAsphaltMaterial(
  textures: ProceduralTextureSet,
  reflectorMap?: THREE.Texture | null,
  reflectorMatrix?: THREE.Matrix4 | null
): {
  material: THREE.MeshPhysicalMaterial;
  uniforms: WetAsphaltUniforms;
  setReflector(map: THREE.Texture | null, matrix: THREE.Matrix4 | null, strength?: number): void;
  update(elapsedTime: number): void;
} {
  const fallbackTex = createFallbackBlackTexture();
  const identityMat = new THREE.Matrix4();

  // 8 sparse post-rain drip centers: (worldX, worldZ, phaseOffsetSeconds, cycleDurationSeconds)
  // Positioned near fountain rim, café awning gutter, and Building #14 eaves.
  const dripCenters: THREE.Vector4[] = [
    new THREE.Vector4(1.35, 2.6, 0.2, 2.7),
    new THREE.Vector4(-1.45, 1.5, 1.4, 3.1),
    new THREE.Vector4(-0.2, 3.3, 2.1, 2.9),
    new THREE.Vector4(-8.6, -1.2, 0.7, 3.4),
    new THREE.Vector4(-9.0, -3.1, 2.5, 3.8),
    new THREE.Vector4(-1.1, -6.5, 1.1, 3.3),
    new THREE.Vector4(0.9, -6.1, 2.9, 3.6),
    new THREE.Vector4(-6.2, 6.0, 0.4, 4.1),
  ];

  const uniforms: WetAsphaltUniforms = {
    uTime: { value: 0 },
    uWetness: { value: 0.92 },
    uPuddleMask: { value: textures.puddleMask },
    uDripCenters: { value: dripCenters },
  };

  const internalUniforms: InternalReflectorUniforms = {
    uReflectorMap: { value: reflectorMap ?? fallbackTex },
    uReflectorMatrix: { value: reflectorMatrix ?? identityMat },
    uHasReflector: { value: reflectorMap && reflectorMatrix ? 1.0 : 0.0 },
    uReflectorStrength: { value: 0.94 },
  };

  const material = new THREE.MeshPhysicalMaterial({
    map: textures.asphaltMap,
    normalMap: textures.asphaltNormal,
    normalScale: new THREE.Vector2(0.85, 0.85),
    aoMap: textures.asphaltOrm,
    aoMapIntensity: 0.85,
    roughnessMap: textures.asphaltOrm,
    metalnessMap: textures.asphaltOrm,
    roughness: 1.0,
    metalness: 1.0,
    ior: 1.33,
    reflectivity: 0.5,
  });

  material.customProgramCacheKey = () => 'post_rain_wet_asphalt_v2';

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uWetness = uniforms.uWetness;
    shader.uniforms.uPuddleMask = uniforms.uPuddleMask;
    shader.uniforms.uDripCenters = uniforms.uDripCenters;
    shader.uniforms.uReflectorMap = internalUniforms.uReflectorMap;
    shader.uniforms.uReflectorMatrix = internalUniforms.uReflectorMatrix;
    shader.uniforms.uHasReflector = internalUniforms.uHasReflector;
    shader.uniforms.uReflectorStrength = internalUniforms.uReflectorStrength;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform mat4 uReflectorMatrix;
        varying vec3 vWetWorldPos;
        varying vec4 vReflectorUv;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vec4 wetWorldPos4 = modelMatrix * vec4( transformed, 1.0 );
        vWetWorldPos = wetWorldPos4.xyz;
        vReflectorUv = uReflectorMatrix * wetWorldPos4;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform float uWetness;
        uniform sampler2D uPuddleMask;
        uniform vec4 uDripCenters[8];
        uniform sampler2D uReflectorMap;
        uniform float uHasReflector;
        uniform float uReflectorStrength;
        varying vec3 vWetWorldPos;
        varying vec4 vReflectorUv;`
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
        // Unified Lagarde wetness & puddle accumulation mask with aggregate shoreline feathering
        vec2 wetMaskUv = clamp( ( vWetWorldPos.xz + 14.0 ) / 28.0, 0.0, 1.0 );
        vec2 puddleSample = texture2D( uPuddleMask, wetMaskUv ).rg;
        #ifdef USE_ROUGHNESSMAP
          float asphaltHeight = texelRoughness.r;
        #else
          float asphaltHeight = 0.75;
        #endif
        float shorelineMask = smoothstep( 0.04, 0.48, puddleSample.r );
        float aggregateFill = ( 1.0 - asphaltHeight ) * 0.24 + ( puddleSample.g - 0.5 ) * 0.14;
        float wetPuddleRaw = puddleSample.r * uWetness + aggregateFill * shorelineMask;
        float wetPuddleDepth = smoothstep( 0.22, 0.68, wetPuddleRaw );
        float wetRim = smoothstep( 0.06, 0.34, wetPuddleRaw ) * ( 1.0 - wetPuddleDepth );
        float wetSurfaceFilm = clamp( uWetness * ( 0.42 + 0.48 * puddleSample.g + 0.25 * wetRim ), 0.0, 1.0 );

        // Dielectric porosity darkening (excludes metals via 1.0 - metalnessFactor)
        float wetPorosity = clamp( ( roughnessFactor - 0.45 ) / 0.45, 0.0, 1.0 ) * ( 1.0 - metalnessFactor );
        vec3 wetDarkened = mix(
          diffuseColor.rgb,
          diffuseColor.rgb * diffuseColor.rgb * 0.68 + diffuseColor.rgb * 0.14,
          wetPorosity * wetSurfaceFilm
        );
        diffuseColor.rgb = mix( wetDarkened, wetDarkened * 0.62, wetPuddleDepth * 0.72 );

        // Smooth roughness transition: damp asphalt (~0.28) -> wet rim (~0.14) -> mirror-calm puddle (0.032)
        float dampRoughness = mix( roughnessFactor, 0.28, wetSurfaceFilm * 0.78 );
        dampRoughness = mix( dampRoughness, 0.14, wetRim );
        roughnessFactor = mix( dampRoughness, 0.032, wetPuddleDepth );`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        // Flatten micro-normals smoothly toward the horizontal plane normal inside puddles
        normal = normalize( mix( normal, nonPerturbedNormal, wetPuddleDepth * 0.95 ) );

        // Sparse post-rain expanding drip ripples confined to puddles
        if ( wetPuddleDepth > 0.22 ) {
          vec2 rippleGradXZ = vec2( 0.0 );
          for ( int i = 0; i < 8; i++ ) {
            vec4 drip = uDripCenters[i];
            float cycle = mod( uTime + drip.z, drip.w );
            float life = cycle / 1.45;
            if ( life < 1.0 ) {
              vec2 d = vWetWorldPos.xz - drip.xy;
              float dist = length( d );
              if ( dist > 0.01 && dist < 1.15 ) {
                float radius = life * 0.85;
                float ringDelta = dist - radius;
                float env = exp( -ringDelta * ringDelta * 75.0 ) * ( 1.0 - life ) * ( 1.0 - life );
                float wave = sin( ringDelta * 36.0 ) * env;
                rippleGradXZ += ( d / dist ) * wave * 0.14;
              }
            }
          }
          vec3 rippleWorldNormal = normalize( vec3( rippleGradXZ.x, 1.0, rippleGradXZ.y ) );
          vec3 rippleViewNormal = normalize( ( viewMatrix * vec4( rippleWorldNormal, 0.0 ) ).xyz );
          normal = normalize( mix( normal, rippleViewNormal, wetPuddleDepth * 0.75 ) );
        }`
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
        if ( uHasReflector > 0.5 ) {
          vec2 reflUv = vReflectorUv.xy / max( vReflectorUv.w, 0.0001 );
          vec2 normalPerturb = ( geometryNormal.xy - nonPerturbedNormal.xy ) * mix( 0.045, 0.015, wetPuddleDepth );
          vec2 sampleUv = clamp( reflUv + normalPerturb, 0.002, 0.998 );

          // Soft 5-tap blur wider on damp asphalt, crisp inside puddles
          float blurStep = mix( 0.0052, 0.0013, wetPuddleDepth );
          vec3 reflCol = texture2D( uReflectorMap, sampleUv ).rgb * 0.40;
          reflCol += texture2D( uReflectorMap, clamp( sampleUv + vec2( blurStep, 0.0 ), 0.002, 0.998 ) ).rgb * 0.15;
          reflCol += texture2D( uReflectorMap, clamp( sampleUv - vec2( blurStep, 0.0 ), 0.002, 0.998 ) ).rgb * 0.15;
          reflCol += texture2D( uReflectorMap, clamp( sampleUv + vec2( 0.0, blurStep ), 0.002, 0.998 ) ).rgb * 0.15;
          reflCol += texture2D( uReflectorMap, clamp( sampleUv - vec2( 0.0, blurStep ), 0.002, 0.998 ) ).rgb * 0.15;

          // Water Fresnel (IOR 1.33 -> F0 = 0.02)
          float NdotV = clamp( dot( normalize( geometryNormal ), normalize( geometryViewDir ) ), 0.0, 1.0 );
          float fresnel = 0.02 + 0.98 * pow( 1.0 - NdotV, 4.2 );
          float radialFade = 1.0 - smoothstep( 11.4, 13.9, max( abs( vWetWorldPos.x ), abs( vWetWorldPos.z ) ) );

          // Replace flat PMREM sky-card IBL specular with true planar reflections across puddles & wet film
          float iblReplace = clamp( wetPuddleDepth * 0.96 + wetRim * 0.55 + wetSurfaceFilm * 0.28, 0.0, 0.98 ) * radialFade;
          float reflGain = mix( 0.26, 1.0, wetPuddleDepth ) * ( 0.24 + 0.76 * fresnel ) * uReflectorStrength;
          vec3 planarSpec = reflCol * reflGain;

          reflectedLight.indirectSpecular = mix( reflectedLight.indirectSpecular, planarSpec, iblReplace );

          // Energy-conserving diffuse darkening in puddles so dark mirrors unify with wet asphalt
          float diffuseAtten = 1.0 - wetPuddleDepth * ( 0.22 + 0.52 * fresnel ) * radialFade;
          reflectedLight.directDiffuse *= diffuseAtten;
          reflectedLight.indirectDiffuse *= diffuseAtten;
        }`
      );
  };

  const originalDispose = material.dispose.bind(material);
  material.dispose = () => {
    fallbackTex.dispose();
    originalDispose();
  };

  return {
    material,
    uniforms,
    setReflector(map: THREE.Texture | null, matrix: THREE.Matrix4 | null, strength = 0.94) {
      if (map && matrix) {
        internalUniforms.uReflectorMap.value = map;
        internalUniforms.uReflectorMatrix.value = matrix;
        internalUniforms.uHasReflector.value = 1.0;
        internalUniforms.uReflectorStrength.value = strength;
      } else {
        internalUniforms.uReflectorMap.value = fallbackTex;
        internalUniforms.uReflectorMatrix.value = identityMat;
        internalUniforms.uHasReflector.value = 0.0;
        internalUniforms.uReflectorStrength.value = 0.0;
      }
    },
    update(elapsedTime: number) {
      uniforms.uTime.value = elapsedTime;
    },
  };
}
