import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * Optional external GLB asset hook.
 * Checks `/models/${name}.glb` cleanly and returns null if absent without throwing
 * or cluttering the console, allowing hero procedural props to be upgraded later.
 */
export class AssetRegistry {
  private readonly loader: GLTFLoader;
  private readonly cache = new Map<string, THREE.Group | null>();
  private readonly pending = new Map<string, Promise<THREE.Group | null>>();
  private disposed = false;

  constructor(renderer: THREE.WebGLRenderer) {
    // Keep renderer reference available for future KTX2 / Meshopt setup if added later
    void renderer;
    this.loader = new GLTFLoader();
  }

  async tryLoadOptionalModel(name: string): Promise<THREE.Group | null> {
    if (this.disposed) return null;
    if (this.cache.has(name)) {
      const cached = this.cache.get(name);
      return cached ? cached.clone(true) : null;
    }
    const existing = this.pending.get(name);
    if (existing) {
      const result = await existing;
      return result ? result.clone(true) : null;
    }

    const url = `/models/${encodeURIComponent(name)}.glb`;
    const loadPromise = (async (): Promise<THREE.Group | null> => {
      try {
        const head = await fetch(url, { method: 'HEAD' });
        if (!head.ok) {
          this.cache.set(name, null);
          return null;
        }
        const contentType = head.headers.get('content-type') ?? '';
        // Vite dev server returns index.html (text/html) for missing files
        if (contentType.includes('text/html')) {
          this.cache.set(name, null);
          return null;
        }

        const gltf = await this.loader.loadAsync(url);
        if (this.disposed) {
          this.disposeGroup(gltf.scene);
          return null;
        }
        this.cache.set(name, gltf.scene);
        return gltf.scene;
      } catch {
        this.cache.set(name, null);
        return null;
      } finally {
        this.pending.delete(name);
      }
    })();

    this.pending.set(name, loadPromise);
    const loaded = await loadPromise;
    return loaded ? loaded.clone(true) : null;
  }

  private disposeGroup(group: THREE.Object3D): void {
    group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry?.dispose();
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of mats) {
          mat?.dispose();
        }
      }
    });
  }

  dispose(): void {
    this.disposed = true;
    for (const group of this.cache.values()) {
      if (group) {
        this.disposeGroup(group);
      }
    }
    this.cache.clear();
    this.pending.clear();
  }
}
