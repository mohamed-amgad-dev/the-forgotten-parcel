import * as THREE from 'three';

export interface ParcelInspectorOptions {
  tapePeeled?: boolean;
  parcelOpened?: boolean;
  onPeelTape?: () => void;
}

export class ParcelInspector3D {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly parcelGroup: THREE.Group;

  private readonly tapePivot: THREE.Group;
  private readonly tapeMesh: THREE.Mesh;
  private readonly tapeMaterial: THREE.MeshPhysicalMaterial;

  private readonly leftFlapPivot: THREE.Group;
  private readonly rightFlapPivot: THREE.Group;
  private readonly twineGroup: THREE.Group;
  private readonly interiorGroup: THREE.Group;

  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];

  private readonly onPeelTape?: () => void;
  private readonly resizeObserver: ResizeObserver | null = null;

  private tapePeeled: boolean;
  private parcelOpened: boolean;
  private peelProgress: number;
  private openProgress: number;

  // Orbit / inertia state
  private targetYaw = -0.35;
  private targetPitch = 0.52;
  private currentYaw = -0.35;
  private currentPitch = 0.52;
  private targetDistance = 0.72;
  private currentDistance = 0.72;

  private isDragging = false;
  private pointerDownX = 0;
  private pointerDownY = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private pointerMovedDist = 0;

  private rafId: number | null = null;
  private lastFrameTime = performance.now();
  private disposed = false;

  constructor(canvas: HTMLCanvasElement, options: ParcelInspectorOptions = {}) {
    this.canvas = canvas;
    this.tapePeeled = Boolean(options.tapePeeled);
    this.parcelOpened = Boolean(options.parcelOpened);
    this.peelProgress = this.tapePeeled ? 1 : 0;
    this.openProgress = this.parcelOpened ? 1 : 0;
    this.onPeelTape = options.onPeelTape;

    const width = Math.max(canvas.clientWidth || 480, 1);
    const height = Math.max(canvas.clientHeight || 360, 1);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'default',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height, false);

    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(40, width / height, 0.05, 10);
    this.camera.position.set(0, 0.42, 0.62);
    this.camera.lookAt(0, 0, 0);

    // Warm desk-lamp + cool post-rain rim lighting
    const hemi = new THREE.HemisphereLight('#3b4e66', '#16110c', 0.95);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight('#ffd7a1', 2.1);
    keyLight.position.set(1.2, 1.9, 1.1);
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight('#6495c4', 0.85);
    rimLight.position.set(-1.5, 0.9, -1.2);
    this.scene.add(rimLight);

    const fillLight = new THREE.PointLight('#f5ba74', 0.7, 3.0);
    fillLight.position.set(-0.4, 0.5, 0.8);
    this.scene.add(fillLight);

    this.parcelGroup = new THREE.Group();
    this.scene.add(this.parcelGroup);

    // Cardboard PBR textures
    const cardboardTex = this.createCardboardTexture();
    const labelTex = this.createShippingLabelTexture();
    const watchDialTex = this.createWatchDialTexture();
    const noteTex = this.createHandwrittenNoteTexture();
    const receiptTex = this.createReceiptTexture();

    const cardboardMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        map: cardboardTex,
        roughness: 0.88,
        metalness: 0.02,
      }),
    );

    const innerCardboardMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: '#6b4f35',
        roughness: 0.94,
        metalness: 0.0,
      }),
    );

    const boxW = 0.36;
    const boxH = 0.135;
    const boxD = 0.26;
    const wallT = 0.008;

    // Hollow box shell (bottom + 4 walls) so opening reveals interior contents
    const bottomMesh = new THREE.Mesh(
      this.trackGeometry(new THREE.BoxGeometry(boxW, wallT, boxD)),
      cardboardMat,
    );
    bottomMesh.position.y = -boxH / 2 + wallT / 2;
    this.parcelGroup.add(bottomMesh);

    const frontWall = new THREE.Mesh(
      this.trackGeometry(new THREE.BoxGeometry(boxW, boxH, wallT)),
      cardboardMat,
    );
    frontWall.position.z = boxD / 2 - wallT / 2;
    this.parcelGroup.add(frontWall);

    const backWall = new THREE.Mesh(
      this.trackGeometry(new THREE.BoxGeometry(boxW, boxH, wallT)),
      cardboardMat,
    );
    backWall.position.z = -boxD / 2 + wallT / 2;
    this.parcelGroup.add(backWall);

    const leftWall = new THREE.Mesh(
      this.trackGeometry(new THREE.BoxGeometry(wallT, boxH, boxD - wallT * 2)),
      cardboardMat,
    );
    leftWall.position.x = -boxW / 2 + wallT / 2;
    this.parcelGroup.add(leftWall);

    const rightWall = new THREE.Mesh(
      this.trackGeometry(new THREE.BoxGeometry(wallT, boxH, boxD - wallT * 2)),
      cardboardMat,
    );
    rightWall.position.x = boxW / 2 - wallT / 2;
    this.parcelGroup.add(rightWall);

    // Inner dark liner floor
    const linerMesh = new THREE.Mesh(
      this.trackGeometry(
        new THREE.PlaneGeometry(boxW - wallT * 2.2, boxD - wallT * 2.2),
      ),
      innerCardboardMat,
    );
    linerMesh.rotation.x = -Math.PI / 2;
    linerMesh.position.y = -boxH / 2 + wallT + 0.002;
    this.parcelGroup.add(linerMesh);

    // Hinged top flaps
    const flapW = boxW / 2 - 0.002;
    this.leftFlapPivot = new THREE.Group();
    this.leftFlapPivot.position.set(-boxW / 2, boxH / 2, 0);
    const leftFlap = new THREE.Mesh(
      this.trackGeometry(new THREE.BoxGeometry(flapW, wallT, boxD)),
      cardboardMat,
    );
    leftFlap.position.x = flapW / 2;
    this.leftFlapPivot.add(leftFlap);
    this.parcelGroup.add(this.leftFlapPivot);

    this.rightFlapPivot = new THREE.Group();
    this.rightFlapPivot.position.set(boxW / 2, boxH / 2, 0);
    const rightFlap = new THREE.Mesh(
      this.trackGeometry(new THREE.BoxGeometry(flapW, wallT, boxD)),
      cardboardMat,
    );
    rightFlap.position.x = -flapW / 2;
    this.rightFlapPivot.add(rightFlap);
    this.parcelGroup.add(this.rightFlapPivot);

    // Rain-stained shipping label mounted on top right flap (slightly spanning center)
    const labelMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        map: labelTex,
        roughness: 0.72,
        metalness: 0.0,
      }),
    );
    const labelMesh = new THREE.Mesh(
      this.trackGeometry(new THREE.PlaneGeometry(0.165, 0.145)),
      labelMat,
    );
    labelMesh.rotation.x = -Math.PI / 2;
    labelMesh.position.set(-flapW * 0.5, wallT / 2 + 0.001, 0.01);
    this.rightFlapPivot.add(labelMesh);

    // Peelable wet packing tape corner covering the red return-to-sender stamp
    this.tapePivot = new THREE.Group();
    this.tapePivot.position.set(-flapW * 0.5 - 0.015, wallT / 2 + 0.0028, -0.024);
    this.rightFlapPivot.add(this.tapePivot);

    this.tapeMaterial = this.trackMaterial(
      new THREE.MeshPhysicalMaterial({
        color: '#d8c59e',
        roughness: 0.22,
        metalness: 0.0,
        transparent: true,
        opacity: 0.88,
        clearcoat: 0.65,
        clearcoatRoughness: 0.2,
        side: THREE.DoubleSide,
      }),
    );

    this.tapeMesh = new THREE.Mesh(
      this.trackGeometry(new THREE.PlaneGeometry(0.115, 0.056)),
      this.tapeMaterial,
    );
    this.tapeMesh.rotation.x = -Math.PI / 2;
    this.tapeMesh.position.set(0.045, 0.001, 0);
    this.tapeMesh.name = 'peelable_tape';
    this.tapePivot.add(this.tapeMesh);

    // Subtle curled edge tab on the loose corner to invite interaction
    const tabMesh = new THREE.Mesh(
      this.trackGeometry(new THREE.PlaneGeometry(0.022, 0.056)),
      this.tapeMaterial,
    );
    tabMesh.rotation.x = -Math.PI / 2;
    tabMesh.rotation.y = 0.28;
    tabMesh.position.set(0.112, 0.004, 0);
    tabMesh.name = 'peelable_tape_tab';
    this.tapePivot.add(tabMesh);

    // Twine strings + center knot
    this.twineGroup = new THREE.Group();
    const twineMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: '#b89f78',
        roughness: 0.92,
        metalness: 0.0,
      }),
    );
    const twineX = new THREE.Mesh(
      this.trackGeometry(new THREE.BoxGeometry(boxW + 0.009, boxH + 0.01, 0.0055)),
      twineMat,
    );
    const twineZ = new THREE.Mesh(
      this.trackGeometry(new THREE.BoxGeometry(0.0055, boxH + 0.01, boxD + 0.009)),
      twineMat,
    );
    const knot = new THREE.Mesh(
      this.trackGeometry(new THREE.SphereGeometry(0.012, 10, 10)),
      twineMat,
    );
    knot.scale.set(1.2, 0.7, 1.2);
    knot.position.set(0, boxH / 2 + 0.009, 0);
    this.twineGroup.add(twineX, twineZ, knot);
    this.parcelGroup.add(this.twineGroup);

    // Interior contents revealed when parcelOpened === true
    this.interiorGroup = new THREE.Group();
    this.parcelGroup.add(this.interiorGroup);

    // Kraft packing cushion
    const cushionMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: '#8f7250',
        roughness: 0.95,
      }),
    );
    const cushion = new THREE.Mesh(
      this.trackGeometry(new THREE.BoxGeometry(boxW - 0.03, 0.022, boxD - 0.03)),
      cushionMat,
    );
    cushion.position.y = -boxH / 2 + 0.022;
    this.interiorGroup.add(cushion);

    // Repaired vintage wristwatch (brass bezel + cream dial + leather strap)
    const watchGroup = new THREE.Group();
    watchGroup.position.set(-0.065, -boxH / 2 + 0.044, 0.01);
    watchGroup.rotation.y = 0.22;

    const brassMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: '#c9a159',
        roughness: 0.32,
        metalness: 0.82,
      }),
    );
    const leatherMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: '#3f2618',
        roughness: 0.78,
        metalness: 0.05,
      }),
    );
    const dialMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        map: watchDialTex,
        roughness: 0.2,
        metalness: 0.05,
      }),
    );

    const watchCase = new THREE.Mesh(
      this.trackGeometry(new THREE.CylinderGeometry(0.028, 0.028, 0.011, 24)),
      brassMat,
    );
    const watchDial = new THREE.Mesh(
      this.trackGeometry(new THREE.CircleGeometry(0.023, 24)),
      dialMat,
    );
    watchDial.rotation.x = -Math.PI / 2;
    watchDial.position.y = 0.0062;

    const strapTop = new THREE.Mesh(
      this.trackGeometry(new THREE.BoxGeometry(0.02, 0.004, 0.065)),
      leatherMat,
    );
    strapTop.position.set(0, -0.002, -0.055);
    const strapBottom = new THREE.Mesh(
      this.trackGeometry(new THREE.BoxGeometry(0.02, 0.004, 0.065)),
      leatherMat,
    );
    strapBottom.position.set(0, -0.002, 0.055);

    watchGroup.add(watchCase, watchDial, strapTop, strapBottom);
    this.interiorGroup.add(watchGroup);

    // Watchmaker receipt (Uncle Fawzi - 85 EGP)
    const receiptMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        map: receiptTex,
        roughness: 0.82,
      }),
    );
    const receiptMesh = new THREE.Mesh(
      this.trackGeometry(new THREE.PlaneGeometry(0.088, 0.115)),
      receiptMat,
    );
    receiptMesh.rotation.x = -Math.PI / 2;
    receiptMesh.rotation.z = -0.14;
    receiptMesh.position.set(0.078, -boxH / 2 + 0.036, -0.028);
    this.interiorGroup.add(receiptMesh);

    // Torn 2-line handwritten note
    const noteMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        map: noteTex,
        roughness: 0.85,
      }),
    );
    const noteMesh = new THREE.Mesh(
      this.trackGeometry(new THREE.PlaneGeometry(0.115, 0.072)),
      noteMat,
    );
    noteMesh.rotation.x = -Math.PI / 2;
    noteMesh.rotation.z = 0.18;
    noteMesh.position.set(0.055, -boxH / 2 + 0.038, 0.048);
    this.interiorGroup.add(noteMesh);

    // Apply initial animation pose
    this.applyAnimatedTransforms();

    // Pointer interaction listeners
    this.canvas.addEventListener('pointerdown', this.handlePointerDown);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    this.canvas.addEventListener('wheel', this.handleWheel, { passive: false });

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.handleResize());
      this.resizeObserver.observe(this.canvas);
    }

    this.lastFrameTime = performance.now();
    this.loop();
  }

  private trackGeometry<T extends THREE.BufferGeometry>(geo: T): T {
    this.geometries.push(geo);
    return geo;
  }

  private trackMaterial<T extends THREE.Material>(mat: T): T {
    this.materials.push(mat);
    return mat;
  }

  private trackTexture<T extends THREE.Texture>(tex: T): T {
    this.textures.push(tex);
    return tex;
  }

  private createCardboardTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 512;
    const ctx = c.getContext('2d')!;

    ctx.fillStyle = '#8b6a47';
    ctx.fillRect(0, 0, 512, 512);

    // Subtle corrugation lines
    ctx.fillStyle = 'rgba(54, 36, 18, 0.09)';
    for (let y = 0; y < 512; y += 6) {
      ctx.fillRect(0, y, 512, 2);
    }

    // Damp post-rain water stains along edges
    const grad = ctx.createRadialGradient(420, 95, 20, 420, 95, 190);
    grad.addColorStop(0, 'rgba(34, 22, 12, 0.34)');
    grad.addColorStop(1, 'rgba(34, 22, 12, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 512);

    const grad2 = ctx.createRadialGradient(85, 420, 15, 85, 420, 150);
    grad2.addColorStop(0, 'rgba(38, 25, 14, 0.28)');
    grad2.addColorStop(1, 'rgba(38, 25, 14, 0)');
    ctx.fillStyle = grad2;
    ctx.fillRect(0, 0, 512, 512);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return this.trackTexture(tex);
  }

  private createShippingLabelTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 448;
    const ctx = c.getContext('2d')!;

    // Aged rain-stained paper
    ctx.fillStyle = '#e8dec8';
    ctx.fillRect(0, 0, 512, 448);

    // Water stain blotch
    const stain = ctx.createRadialGradient(380, 110, 10, 380, 110, 140);
    stain.addColorStop(0, 'rgba(128, 104, 72, 0.32)');
    stain.addColorStop(1, 'rgba(128, 104, 72, 0)');
    ctx.fillStyle = stain;
    ctx.fillRect(0, 0, 512, 448);

    // Outer border
    ctx.strokeStyle = '#3c342b';
    ctx.lineWidth = 4;
    ctx.strokeRect(18, 18, 476, 412);

    // Divider lines
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(18, 155);
    ctx.lineTo(494, 155);
    ctx.moveTo(18, 325);
    ctx.lineTo(494, 325);
    ctx.stroke();

    // Top-right return-to-sender red stamp (underneath the wet tape!)
    ctx.save();
    ctx.translate(345, 88);
    ctx.rotate(-0.08);
    ctx.strokeStyle = 'rgba(168, 38, 34, 0.82)';
    ctx.lineWidth = 4;
    ctx.strokeRect(-125, -46, 250, 92);
    ctx.fillStyle = 'rgba(168, 38, 34, 0.86)';
    ctx.font = 'bold 26px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('مرتجع — RETURN', 0, -8);
    ctx.font = 'bold 21px sans-serif';
    ctx.fillText('المستلم: ك. م. سالم', 0, 26);
    ctx.restore();

    // Top-left sender badge
    ctx.fillStyle = '#473c31';
    ctx.font = 'bold 20px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('FROM / الراسل', 36, 56);
    ctx.font = '18px monospace';
    ctx.fillText('14/11/2019', 36, 92);

    // Main visible address block
    ctx.fillStyle = '#1f1a15';
    ctx.font = 'bold 34px sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText('14 ميدان الهدى - شقة 3', 472, 222);
    ctx.font = '24px sans-serif';
    ctx.fillStyle = '#3b3228';
    ctx.fillText('الدور الثاني — القاهرة', 472, 268);

    // Tracking number barcode row
    ctx.fillStyle = '#221d18';
    ctx.font = 'bold 28px monospace';
    ctx.textAlign = 'left';
    ctx.fillText('EG-419-08', 36, 382);

    // Barcode stripes
    for (let i = 0; i < 36; i++) {
      const w = i % 3 === 0 ? 5 : 2;
      ctx.fillRect(250 + i * 6.2, 346, w, 56);
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return this.trackTexture(tex);
  }

  private createWatchDialTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d')!;

    ctx.fillStyle = '#f2ead8';
    ctx.fillRect(0, 0, 256, 256);

    ctx.translate(128, 128);
    ctx.strokeStyle = '#2c251d';
    for (let i = 0; i < 12; i++) {
      const ang = (i / 12) * Math.PI * 2;
      ctx.lineWidth = i % 3 === 0 ? 5 : 2.5;
      ctx.beginPath();
      ctx.moveTo(Math.cos(ang) * 92, Math.sin(ang) * 92);
      ctx.lineTo(Math.cos(ang) * 112, Math.sin(ang) * 112);
      ctx.stroke();
    }

    // Hour & minute hands (11:35)
    ctx.lineCap = 'round';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-18, -54);
    ctx.stroke();

    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-42, 68);
    ctx.stroke();

    ctx.fillStyle = '#9c6e2f';
    ctx.beginPath();
    ctx.arc(0, 0, 6, 0, Math.PI * 2);
    ctx.fill();

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return this.trackTexture(tex);
  }

  private createReceiptTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 320;
    const ctx = c.getContext('2d')!;

    ctx.fillStyle = '#efe8d5';
    ctx.fillRect(0, 0, 256, 320);

    ctx.fillStyle = '#332c24';
    ctx.font = 'bold 22px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('عم فوزي الساعاتي', 128, 52);

    ctx.strokeStyle = '#706354';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(24, 72);
    ctx.lineTo(232, 72);
    ctx.stroke();

    ctx.font = '20px sans-serif';
    ctx.fillText('إصلاح ساعة يد', 128, 128);
    ctx.font = 'bold 28px monospace';
    ctx.fillText('85 EGP', 128, 182);

    ctx.strokeStyle = '#2e6b4e';
    ctx.lineWidth = 3;
    ctx.strokeRect(58, 224, 140, 48);
    ctx.fillStyle = '#2e6b4e';
    ctx.font = 'bold 22px sans-serif';
    ctx.fillText('خالص — PAID', 128, 256);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return this.trackTexture(tex);
  }

  private createHandwrittenNoteTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 200;
    const ctx = c.getContext('2d')!;

    ctx.fillStyle = '#f5eedc';
    ctx.fillRect(0, 0, 320, 200);

    // Notebook lines
    ctx.strokeStyle = 'rgba(72, 108, 152, 0.28)';
    ctx.lineWidth = 1.5;
    for (let y = 42; y < 185; y += 28) {
      ctx.beginPath();
      ctx.moveTo(14, y);
      ctx.lineTo(306, y);
      ctx.stroke();
    }

    // Restrained handwritten ink lines
    ctx.fillStyle = '#1e2c42';
    ctx.font = '18px sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText('اتصلحت عند عم فوزي وبقت مظبوطة.', 296, 66);
    ctx.fillText('سيبها عندك وابعتلي رسالة فاضية', 296, 122);
    ctx.fillText('أعرف إنها وصلت.', 296, 150);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return this.trackTexture(tex);
  }

  public setTapePeeled(peeled: boolean): void {
    this.tapePeeled = peeled;
  }

  public setParcelOpened(opened: boolean): void {
    this.parcelOpened = opened;
    if (opened) {
      this.tapePeeled = true;
      this.targetPitch = 0.72;
      this.targetYaw = -0.18;
      this.targetDistance = 0.66;
    }
  }

  public resetView(): void {
    this.targetYaw = -0.35;
    this.targetPitch = this.parcelOpened ? 0.72 : 0.52;
    this.targetDistance = this.parcelOpened ? 0.66 : 0.72;
  }

  private handleResize(): void {
    if (this.disposed) return;
    const width = Math.max(this.canvas.clientWidth || 480, 1);
    const height = Math.max(this.canvas.clientHeight || 360, 1);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  private readonly handlePointerDown = (e: PointerEvent): void => {
    this.isDragging = true;
    this.pointerDownX = e.clientX;
    this.pointerDownY = e.clientY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.pointerMovedDist = 0;
  };

  private readonly handlePointerMove = (e: PointerEvent): void => {
    if (!this.isDragging) return;
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.pointerMovedDist += Math.hypot(dx, dy);

    this.targetYaw += dx * 0.0085;
    this.targetPitch = Math.max(
      -0.85,
      Math.min(1.38, this.targetPitch + dy * 0.0085),
    );
  };

  private readonly handlePointerUp = (e: PointerEvent): void => {
    if (!this.isDragging) return;
    this.isDragging = false;

    // Treat short click as a peel-tape raycast attempt
    const totalShift = Math.hypot(
      e.clientX - this.pointerDownX,
      e.clientY - this.pointerDownY,
    );
    if (totalShift < 6 && this.pointerMovedDist < 8 && !this.tapePeeled) {
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        this.pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        this.pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        this.raycaster.setFromCamera(this.pointerNdc, this.camera);
        const hits = this.raycaster.intersectObjects(
          this.tapePivot.children,
          false,
        );
        if (hits.length > 0) {
          this.tapePeeled = true;
          this.onPeelTape?.();
        }
      }
    }
  };

  private readonly handleWheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.targetDistance = Math.max(
      0.44,
      Math.min(1.12, this.targetDistance + e.deltaY * 0.00055),
    );
  };

  private applyAnimatedTransforms(): void {
    // Peel tape back cleanly around its left hinge
    this.tapePivot.rotation.z = this.peelProgress * 2.25;
    this.tapePivot.position.y = 0.0068 + this.peelProgress * 0.014;
    this.tapeMaterial.opacity = 0.88 * (1 - this.peelProgress * 0.85);
    this.tapePivot.visible = this.peelProgress < 0.99;

    // Open box flaps smoothly
    const openAngle = this.openProgress * 2.05; // ~117 deg
    this.leftFlapPivot.rotation.z = openAngle;
    this.rightFlapPivot.rotation.z = -openAngle;
    this.twineGroup.visible = this.openProgress < 0.12;
    this.interiorGroup.visible = this.openProgress > 0.05;
  }

  private readonly loop = (): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);

    const now = performance.now();
    const dt = Math.min((now - this.lastFrameTime) / 1000, 0.05);
    this.lastFrameTime = now;

    const damp = 1 - Math.exp(-10 * dt);
    this.currentYaw += (this.targetYaw - this.currentYaw) * damp;
    this.currentPitch += (this.targetPitch - this.currentPitch) * damp;
    this.currentDistance += (this.targetDistance - this.currentDistance) * damp;

    const peelTarget = this.tapePeeled ? 1 : 0;
    const openTarget = this.parcelOpened ? 1 : 0;
    const animDamp = 1 - Math.exp(-6.5 * dt);
    this.peelProgress += (peelTarget - this.peelProgress) * animDamp;
    this.openProgress += (openTarget - this.openProgress) * animDamp;

    this.applyAnimatedTransforms();

    // Gentle idle breathing
    const idleFloat = Math.sin(now * 0.0014) * 0.004;
    this.parcelGroup.position.y = idleFloat;
    this.parcelGroup.rotation.y = this.currentYaw;
    this.parcelGroup.rotation.x = this.currentPitch * 0.45;

    this.camera.position.set(
      0,
      Math.sin(this.currentPitch) * this.currentDistance,
      Math.cos(this.currentPitch) * this.currentDistance,
    );
    this.camera.lookAt(0, 0, 0);

    this.renderer.render(this.scene, this.camera);
  };

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.resizeObserver?.disconnect();
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    this.canvas.removeEventListener('wheel', this.handleWheel);

    for (const geo of this.geometries) geo.dispose();
    for (const mat of this.materials) mat.dispose();
    for (const tex of this.textures) tex.dispose();

    this.renderer.dispose();
  }
}
