import * as THREE from "three";
import { Sky } from "three/examples/jsm/objects/Sky.js";
import {
  EffectComposer,
  RenderPass,
  EffectPass,
  BloomEffect,
  SMAAEffect,
  SMAAPreset,
  VignetteEffect,
  ToneMappingEffect,
  ToneMappingMode,
  SSAOEffect,
  BrightnessContrastEffect,
  HueSaturationEffect,
  ChromaticAberrationEffect,
  GodRaysEffect,
  BlendFunction,
  KernelSize,
} from "postprocessing";

export type Quality = "low" | "medium" | "high" | "ultra";

export interface SunState {
  elevation: number; // degrees
  azimuth: number; // degrees
}

/**
 * Owns the renderer, scene, camera, dynamic sky/sun and post-processing chain.
 * Centralizing this keeps every other system agnostic of WebGL details.
 */
export class Graphics {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  readonly sky: Sky;
  readonly composer: EffectComposer;
  private bloom: BloomEffect;
  private ssao: SSAOEffect;
  private godRays: GodRaysEffect;
  private sunMesh: THREE.Mesh;
  private stars!: THREE.Points;
  private starsMat!: THREE.PointsMaterial;
  quality: Quality = "high";

  private sunState: SunState = { elevation: 38, azimuth: 145 };
  private sunTarget = new THREE.Vector3();

  constructor(container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: "high-performance",
      stencil: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.NoToneMapping; // handled by postprocessing ToneMappingEffect
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(
      62,
      window.innerWidth / window.innerHeight,
      0.1,
      4000
    );

    // -- Lighting --------------------------------------------------------
    this.hemi = new THREE.HemisphereLight(0x9fc4ff, 0x2c2a24, 0.55);
    this.scene.add(this.hemi);

    this.sun = new THREE.DirectionalLight(0xfff2d9, 3.2);
    this.sun.castShadow = true;
    const shadowRes = 2048;
    this.sun.shadow.mapSize.set(shadowRes, shadowRes);
    this.sun.shadow.camera.left = -80;
    this.sun.shadow.camera.right = 80;
    this.sun.shadow.camera.top = 80;
    this.sun.shadow.camera.bottom = -80;
    this.sun.shadow.camera.near = 10;
    this.sun.shadow.camera.far = 400;
    this.sun.shadow.bias = -0.0003;
    this.sun.shadow.normalBias = 0.02;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    // -- Sky ---------------------------------------------------------------
    this.sky = new Sky();
    this.sky.scale.setScalar(3500);
    const skyUniforms = this.sky.material.uniforms;
    skyUniforms["turbidity"].value = 3.2;
    skyUniforms["rayleigh"].value = 1.6;
    skyUniforms["mieCoefficient"].value = 0.006;
    skyUniforms["mieDirectionalG"].value = 0.82;
    this.scene.add(this.sky);

    // -- Stars (night only) -------------------------------------------------
    // A sphere of points sitting inside the sky dome's radius so they're
    // not occluded by it; opacity is driven by sun elevation in setSun() so
    // they're invisible in daylight and fade in as the sun sets.
    const starCount = 900;
    const starPositions = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(Math.random() * 0.9); // keep away from the horizon band
      const r = 3000;
      starPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPositions[i * 3 + 1] = r * Math.cos(phi);
      starPositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute("position", new THREE.BufferAttribute(starPositions, 3));
    this.starsMat = new THREE.PointsMaterial({
      color: 0xffffff,
      size: 6,
      sizeAttenuation: false,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.stars = new THREE.Points(starGeo, this.starsMat);
    this.stars.renderOrder = -1;
    this.scene.add(this.stars);

    this.setSun(this.sunState.elevation, this.sunState.azimuth);

    // A small emissive disc standing in for the sun, used as the light
    // source for the volumetric god-rays effect (screen-space light
    // shafts) - never rendered as a visible sphere itself, just sampled.
    this.sunMesh = new THREE.Mesh(
      new THREE.SphereGeometry(14, 12, 12),
      new THREE.MeshBasicMaterial({ color: 0xfff6e0, transparent: true, opacity: 1, depthWrite: false })
    );
    this.sunMesh.position.copy(this.sun.position);
    this.scene.add(this.sunMesh);

    this.scene.fog = new THREE.Fog(0xbfd4e8, 220, 1600);

    // -- Environment lighting ---------------------------------------------
    // Car paint/chrome/glass need something to reflect or they read as flat
    // plastic. The physical Sky shader outputs raw, effectively unbounded
    // HDR radiance (it's designed to be viewed through a tonemapper, not
    // baked directly as IBL) - using it straight as scene.environment blows
    // every material out to white. Instead bake a small dedicated gradient
    // sky dome at sane, bounded magnitudes purely for reflections.
    const envScene = new THREE.Scene();
    const envSphere = new THREE.Mesh(
      new THREE.SphereGeometry(1, 16, 16),
      new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })
    );
    const posAttr = envSphere.geometry.getAttribute("position");
    const colors = new Float32Array(posAttr.count * 3);
    const top = new THREE.Color(0x9fc7ff);
    const horizon = new THREE.Color(0xe7ecf2);
    const ground = new THREE.Color(0x3a3f38);
    for (let i = 0; i < posAttr.count; i++) {
      const y = posAttr.getY(i);
      const c = y >= 0 ? horizon.clone().lerp(top, y) : horizon.clone().lerp(ground, -y);
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    envSphere.geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    envScene.add(envSphere);

    const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    const envRT = pmremGenerator.fromScene(envScene, 0.04);
    this.scene.environment = envRT.texture;
    pmremGenerator.dispose();
    envSphere.geometry.dispose();
    (envSphere.material as THREE.Material).dispose();

    // -- Post-processing -----------------------------------------------
    this.composer = new EffectComposer(this.renderer, {
      frameBufferType: THREE.HalfFloatType,
    });
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new BloomEffect({
      intensity: 0.6,
      luminanceThreshold: 0.8,
      luminanceSmoothing: 0.3,
      mipmapBlur: true,
    });
    this.ssao = new SSAOEffect(this.camera, undefined, {
      blendFunction: BlendFunction.MULTIPLY,
      samples: 16,
      rings: 7,
      luminanceInfluence: 0.4,
      radius: 0.09,
      intensity: 1.6,
      bias: 0.03,
      fade: 0.02,
      resolutionScale: 1,
    });
    const chroma = new ChromaticAberrationEffect({
      offset: new THREE.Vector2(0.0004, 0.0004),
      radialModulation: false,
      modulationOffset: 0,
    });
    const hueSat = new HueSaturationEffect({ saturation: 0.14 });
    const brightContrast = new BrightnessContrastEffect({ brightness: 0.0, contrast: 0.07 });
    const tonemap = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });
    const vignette = new VignetteEffect({ darkness: 0.32, offset: 0.4 });
    const smaa = new SMAAEffect({ preset: SMAAPreset.HIGH });
    this.godRays = new GodRaysEffect(this.camera, this.sunMesh, {
      blendFunction: BlendFunction.SCREEN,
      samples: 45,
      density: 0.9,
      decay: 0.9,
      weight: 0.5,
      exposure: 0.32,
      clampMax: 0.85,
      resolutionScale: 0.5,
      kernelSize: KernelSize.SMALL,
      blur: true,
    });
    this.composer.addPass(new EffectPass(this.camera, this.ssao));
    // God rays sample the un-tonemapped scene, so it runs before the color
    // grading/tonemap pass, and (like chroma) cannot share a pass with the
    // merged effects below.
    this.composer.addPass(new EffectPass(this.camera, this.godRays));
    this.composer.addPass(
      new EffectPass(this.camera, this.bloom, hueSat, brightContrast, vignette, tonemap)
    );
    // Chromatic aberration is a convolution-style effect and cannot share a
    // pass with the others above, so it gets its own pass.
    this.composer.addPass(new EffectPass(this.camera, chroma));
    this.composer.addPass(new EffectPass(this.camera, smaa));

    window.addEventListener("resize", () => this.onResize());
  }

  getSunElevation(): number {
    return this.sunState.elevation;
  }

  setSun(elevationDeg: number, azimuthDeg: number) {
    this.sunState = { elevation: elevationDeg, azimuth: azimuthDeg };
    this.starsMat.opacity = THREE.MathUtils.clamp((2 - elevationDeg) / 12, 0, 0.85);
    const phi = THREE.MathUtils.degToRad(90 - elevationDeg);
    const theta = THREE.MathUtils.degToRad(azimuthDeg);
    const dir = new THREE.Vector3().setFromSphericalCoords(1, phi, theta);
    this.sky.material.uniforms["sunPosition"].value.copy(dir);
    this.sun.position.copy(dir).multiplyScalar(220);
    this.sun.target.position.copy(this.sunTarget);
    this.sun.target.updateMatrixWorld();

    const dayFactor = THREE.MathUtils.clamp(
      Math.sin(THREE.MathUtils.degToRad(elevationDeg)) + 0.15,
      0.05,
      1
    );
    this.sun.intensity = 1.9 + dayFactor * 3.4;
    this.hemi.intensity = 0.38 + dayFactor * 0.6;
  }

  followShadow(position: THREE.Vector3) {
    this.sunTarget.copy(position);
    this.sun.target.position.copy(position);
    const dir = this.sun.position.clone().normalize();
    this.sun.position.copy(position).addScaledVector(dir, 220);
    this.sun.target.updateMatrixWorld();
    this.sunMesh.position.copy(this.sun.position);
  }

  applyQuality(q: Quality) {
    this.quality = q;
    const dpr = window.devicePixelRatio || 1;
    switch (q) {
      case "low":
        this.renderer.setPixelRatio(Math.min(dpr, 1));
        this.renderer.shadowMap.enabled = false;
        this.bloom.intensity = 0;
        this.ssao.blendMode.setBlendFunction(BlendFunction.SKIP);
        this.godRays.blendMode.setBlendFunction(BlendFunction.SKIP);
        break;
      case "medium":
        this.renderer.setPixelRatio(Math.min(dpr, 1.25));
        this.renderer.shadowMap.enabled = true;
        this.sun.shadow.mapSize.set(1024, 1024);
        this.bloom.intensity = 0.35;
        this.ssao.blendMode.setBlendFunction(BlendFunction.MULTIPLY);
        this.ssao.resolution.scale = 0.65;
        this.godRays.blendMode.setBlendFunction(BlendFunction.SCREEN);
        break;
      case "high":
        this.renderer.setPixelRatio(Math.min(dpr, 2));
        this.renderer.shadowMap.enabled = true;
        this.sun.shadow.mapSize.set(2048, 2048);
        this.bloom.intensity = 0.6;
        this.ssao.blendMode.setBlendFunction(BlendFunction.MULTIPLY);
        this.ssao.resolution.scale = 1;
        this.godRays.blendMode.setBlendFunction(BlendFunction.SCREEN);
        break;
      case "ultra":
        this.renderer.setPixelRatio(Math.min(dpr, 2));
        this.renderer.shadowMap.enabled = true;
        this.sun.shadow.mapSize.set(4096, 4096);
        this.bloom.intensity = 0.7;
        this.ssao.blendMode.setBlendFunction(BlendFunction.MULTIPLY);
        this.ssao.resolution.scale = 1;
        this.godRays.blendMode.setBlendFunction(BlendFunction.SCREEN);
        break;
    }
    this.sun.shadow.map?.dispose();
    (this.sun.shadow as any).map = null;
  }

  onResize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
  }

  render() {
    this.composer.render();
  }
}
