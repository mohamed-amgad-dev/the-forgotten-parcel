import * as THREE from 'three';

export const REFLECTION_LAYER = 1;

/**
 * Strictly horizontal planar reflector for the post-rain plaza asphalt (planeY = 0).
 * Renders only objects enabled on REFLECTION_LAYER (layer 1: buildings, glowing window,
 * streetlamps, café facade, fountain) into a 512px HalfFloat render target.
 * Performs zero work when disabled (e.g. automatically turned off once player enters Building #14).
 */
export class PlanarReflector {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly renderTarget: THREE.WebGLRenderTarget;
  private readonly virtualCamera = new THREE.PerspectiveCamera();
  private enabled = true;
  private resolution: number;

  readonly texture: THREE.Texture;
  readonly textureMatrix = new THREE.Matrix4();

  // Pre-allocated math temporaries (0 allocations per frame)
  private readonly reflectorPlane = new THREE.Plane();
  private readonly normal = new THREE.Vector3(0, 1, 0);
  private readonly reflectorWorldPosition = new THREE.Vector3();
  private readonly cameraWorldPosition = new THREE.Vector3();
  private readonly rotationMatrix = new THREE.Matrix4();
  private readonly lookAtPosition = new THREE.Vector3();
  private readonly view = new THREE.Vector3();
  private readonly target = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly clipPlane = new THREE.Vector4();
  private readonly q = new THREE.Vector4();
  private readonly biasMatrix = new THREE.Matrix4().set(
    0.5, 0.0, 0.0, 0.5,
    0.0, 0.5, 0.0, 0.5,
    0.0, 0.0, 0.5, 0.5,
    0.0, 0.0, 0.0, 1.0
  );

  constructor(renderer: THREE.WebGLRenderer, resolution = 512) {
    this.renderer = renderer;
    this.resolution = Math.max(64, Math.floor(resolution));
    this.renderTarget = new THREE.WebGLRenderTarget(this.resolution, this.resolution, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.texture = this.renderTarget.texture;
    this.texture.generateMipmaps = false;
    this.virtualCamera.layers.set(REFLECTION_LAYER);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setResolution(res: number): void {
    const clamped = Math.max(64, Math.floor(res));
    if (clamped === this.resolution) return;
    this.resolution = clamped;
    this.renderTarget.setSize(clamped, clamped);
  }

  render(scene: THREE.Scene, camera: THREE.Camera, planeY = 0): void {
    if (!this.enabled) return;

    this.reflectorWorldPosition.set(0, planeY, 0);
    this.cameraWorldPosition.setFromMatrixPosition(camera.matrixWorld);

    // Skip if camera is below the horizontal reflection plane
    if (this.cameraWorldPosition.y <= planeY + 0.01) return;

    this.normal.set(0, 1, 0);
    this.view.subVectors(this.reflectorWorldPosition, this.cameraWorldPosition);
    if (this.view.dot(this.normal) > 0) return;

    this.view.reflect(this.normal).negate();
    this.view.add(this.reflectorWorldPosition);

    this.rotationMatrix.extractRotation(camera.matrixWorld);
    this.lookAtPosition.set(0, 0, -1).applyMatrix4(this.rotationMatrix).add(this.cameraWorldPosition);

    this.target.subVectors(this.reflectorWorldPosition, this.lookAtPosition);
    this.target.reflect(this.normal).negate().add(this.reflectorWorldPosition);

    this.virtualCamera.position.copy(this.view);
    this.up.set(0, 1, 0).applyMatrix4(this.rotationMatrix).reflect(this.normal);
    this.virtualCamera.up.copy(this.up);
    this.virtualCamera.lookAt(this.target);

    if (camera instanceof THREE.PerspectiveCamera) {
      this.virtualCamera.fov = camera.fov;
      this.virtualCamera.aspect = camera.aspect;
      this.virtualCamera.near = camera.near;
      this.virtualCamera.far = camera.far;
    }

    this.virtualCamera.updateMatrixWorld();
    this.virtualCamera.updateProjectionMatrix();

    // Build texture projection matrix: world -> reflected clip -> [0, 1] UV
    this.textureMatrix.copy(this.biasMatrix);
    this.textureMatrix.multiply(this.virtualCamera.projectionMatrix);
    this.textureMatrix.multiply(this.virtualCamera.matrixWorldInverse);

    // Oblique near-plane clipping (Eric Lengyel) so geometry below planeY never leaks into puddles
    this.reflectorPlane.setFromNormalAndCoplanarPoint(this.normal, this.reflectorWorldPosition);
    this.reflectorPlane.applyMatrix4(this.virtualCamera.matrixWorldInverse);

    this.clipPlane.set(
      this.reflectorPlane.normal.x,
      this.reflectorPlane.normal.y,
      this.reflectorPlane.normal.z,
      this.reflectorPlane.constant + 0.015
    );

    const proj = this.virtualCamera.projectionMatrix;
    this.q.x = (Math.sign(this.clipPlane.x) + proj.elements[8]) / proj.elements[0];
    this.q.y = (Math.sign(this.clipPlane.y) + proj.elements[9]) / proj.elements[5];
    this.q.z = -1.0;
    this.q.w = (1.0 + proj.elements[10]) / proj.elements[14];

    this.clipPlane.multiplyScalar(2.0 / this.clipPlane.dot(this.q));
    proj.elements[2] = this.clipPlane.x;
    proj.elements[6] = this.clipPlane.y;
    proj.elements[10] = this.clipPlane.z + 1.0;
    proj.elements[14] = this.clipPlane.w;

    // Render layer 1 only into the offscreen target
    const prevTarget = this.renderer.getRenderTarget();
    const prevXrEnabled = this.renderer.xr.enabled;
    const prevShadowAutoUpdate = this.renderer.shadowMap.autoUpdate;

    this.renderer.xr.enabled = false;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.setRenderTarget(this.renderTarget);
    this.renderer.clear();
    this.renderer.render(scene, this.virtualCamera);

    this.renderer.setRenderTarget(prevTarget);
    this.renderer.xr.enabled = prevXrEnabled;
    this.renderer.shadowMap.autoUpdate = prevShadowAutoUpdate;
  }

  dispose(): void {
    this.renderTarget.dispose();
  }
}
