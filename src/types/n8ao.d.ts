declare module 'n8ao' {
  import type * as THREE from 'three';
  import type { Pass } from 'postprocessing';

  export type N8AOQualityMode =
    | 'Performance'
    | 'Low'
    | 'Medium'
    | 'High'
    | 'Ultra';

  export interface N8AOConfiguration {
    aoSamples: number;
    denoiseSamples: number;
    denoiseRadius: number;
    aoRadius: number;
    distanceFalloff: number;
    screenSpaceRadius: boolean;
    halfRes: boolean;
    intensity: number;
    color: THREE.Color;
    gammaCorrection: boolean;
    renderMode: number;
    aoTones: number;
    transparencyAware: boolean;
    accumulate: boolean;
    viewDistance: number;
  }

  export const DepthType: {
    readonly DEPTH_TEXTURE: number;
    readonly NORMAL_DEPTH: number;
  };

  export class N8AOPostPass extends Pass {
    constructor(
      scene: THREE.Scene,
      camera: THREE.Camera,
      width?: number,
      height?: number,
    );
    readonly configuration: N8AOConfiguration;
    setQualityMode(mode: N8AOQualityMode): void;
    setDisplayMode(mode: string): void;
    setSize(width: number, height: number): void;
    dispose(): void;
  }

  export class N8AOPass extends N8AOPostPass {}
}
