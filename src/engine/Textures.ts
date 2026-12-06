import * as THREE from "three";

function makeCanvas(size: number) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  return { canvas, ctx: canvas.getContext("2d")! };
}

function fillNoise(
  ctx: CanvasRenderingContext2D,
  size: number,
  base: [number, number, number],
  variance: number,
  grain = 1
) {
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const n = (Math.random() - 0.5) * variance;
    const cluster = Math.random() < 0.02 ? (Math.random() - 0.5) * variance * 3 : 0;
    img.data[i * 4] = Math.max(0, Math.min(255, base[0] + n + cluster));
    img.data[i * 4 + 1] = Math.max(0, Math.min(255, base[1] + n + cluster));
    img.data[i * 4 + 2] = Math.max(0, Math.min(255, base[2] + n + cluster));
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  if (grain > 1) {
    ctx.globalAlpha = 0.15;
    for (let i = 0; i < size * 8; i++) {
      const x = Math.random() * size;
      const y = Math.random() * size;
      const r = Math.random() * grain;
      ctx.fillStyle = Math.random() > 0.5 ? "#000" : "#fff";
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
}

/** Cheap grayscale "height" canvas turned into a normal map via a Sobel-ish
 * finite-difference pass, so surfaces get real micro-bump shading without
 * needing authored texture assets. */
function heightToNormalMap(size: number, heightFn: (x: number, y: number) => number, strength = 1.5) {
  const { canvas, ctx } = makeCanvas(size);
  const img = ctx.createImageData(size, size);
  const h = (x: number, y: number) => heightFn(((x % size) + size) % size, ((y % size) + size) % size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const hl = h(x - 1, y);
      const hr = h(x + 1, y);
      const hd = h(x, y - 1);
      const hu = h(x, y + 1);
      const nx = (hl - hr) * strength;
      const ny = (hd - hu) * strength;
      const nz = 1.0;
      const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
      const i = (y * size + x) * 4;
      img.data[i] = ((nx / len) * 0.5 + 0.5) * 255;
      img.data[i + 1] = ((ny / len) * 0.5 + 0.5) * 255;
      img.data[i + 2] = ((nz / len) * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function configureTiling(tex: THREE.Texture, repeat: number) {
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.anisotropy = 16;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export interface SurfaceTextureSet {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
}

const cache = new Map<string, SurfaceTextureSet>();

function buildAsphalt(): SurfaceTextureSet {
  const size = 512;
  const { canvas, ctx } = makeCanvas(size);
  fillNoise(ctx, size, [46, 47, 51], 14, 1.4);
  // Faint lane-wear streaks.
  ctx.globalAlpha = 0.06;
  ctx.strokeStyle = "#000";
  for (let i = 0; i < 6; i++) {
    ctx.lineWidth = 6 + Math.random() * 10;
    ctx.beginPath();
    const x = size * (0.2 + Math.random() * 0.6);
    ctx.moveTo(x, 0);
    ctx.lineTo(x + (Math.random() - 0.5) * 40, size);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  const roughCanvas = makeCanvas(size);
  fillNoise(roughCanvas.ctx, size, [190, 190, 190], 35, 1.2);

  const heightSrc = ctx.getImageData(0, 0, size, size);
  const normalCanvas = heightToNormalMap(size, (x, y) => heightSrc.data[(y * size + x) * 4] / 255, 2.2);

  const map = configureTiling(new THREE.CanvasTexture(canvas), 1);
  const roughnessMap = configureTiling(new THREE.CanvasTexture(roughCanvas.canvas), 1);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  const normalMap = configureTiling(new THREE.CanvasTexture(normalCanvas), 1);
  normalMap.colorSpace = THREE.NoColorSpace;

  return { map, normalMap, roughnessMap };
}

function buildGravel(): SurfaceTextureSet {
  const size = 512;
  const { canvas, ctx } = makeCanvas(size);
  fillNoise(ctx, size, [126, 108, 78], 30, 2.2);

  const roughCanvas = makeCanvas(size);
  fillNoise(roughCanvas.ctx, size, [225, 225, 225], 25, 1);

  const heightSrc = ctx.getImageData(0, 0, size, size);
  const normalCanvas = heightToNormalMap(size, (x, y) => heightSrc.data[(y * size + x) * 4] / 255, 3.2);

  const map = configureTiling(new THREE.CanvasTexture(canvas), 1);
  const roughnessMap = configureTiling(new THREE.CanvasTexture(roughCanvas.canvas), 1);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  const normalMap = configureTiling(new THREE.CanvasTexture(normalCanvas), 1);
  normalMap.colorSpace = THREE.NoColorSpace;

  return { map, normalMap, roughnessMap };
}

function buildGrass(): SurfaceTextureSet {
  const size = 512;
  const { canvas, ctx } = makeCanvas(size);
  fillNoise(ctx, size, [42, 84, 46], 22, 1.6);
  ctx.globalAlpha = 0.08;
  for (let i = 0; i < size * 3; i++) {
    ctx.strokeStyle = Math.random() > 0.5 ? "#1c3d20" : "#5c8c52";
    ctx.lineWidth = 1;
    const x = Math.random() * size;
    const y = Math.random() * size;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (Math.random() - 0.5) * 6, y - 4 - Math.random() * 6);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  const roughCanvas = makeCanvas(size);
  fillNoise(roughCanvas.ctx, size, [235, 235, 235], 15, 1);

  const heightSrc = ctx.getImageData(0, 0, size, size);
  const normalCanvas = heightToNormalMap(size, (x, y) => heightSrc.data[(y * size + x) * 4] / 255, 1.8);

  const map = configureTiling(new THREE.CanvasTexture(canvas), 1);
  const roughnessMap = configureTiling(new THREE.CanvasTexture(roughCanvas.canvas), 1);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  const normalMap = configureTiling(new THREE.CanvasTexture(normalCanvas), 1);
  normalMap.colorSpace = THREE.NoColorSpace;

  return { map, normalMap, roughnessMap };
}

export function getSurfaceTextures(kind: "asphalt" | "gravel" | "grass"): SurfaceTextureSet {
  const cached = cache.get(kind);
  if (cached) return cached;
  const built = kind === "asphalt" ? buildAsphalt() : kind === "gravel" ? buildGravel() : buildGrass();
  cache.set(kind, built);
  return built;
}

let facadeTexture: THREE.CanvasTexture | null = null;

/** A generic tiling office/apartment facade: a grid of window panes (lit
 * and dark, with a little per-window tint variation) over a plain concrete
 * base - background buildings only needed one shared texture, not a model
 * each, to stop reading as flat-painted boxes. Cached since every building
 * instance shares the one material/texture. */
export function getFacadeTexture(): THREE.CanvasTexture {
  if (facadeTexture) return facadeTexture;
  const size = 256;
  const { canvas, ctx } = makeCanvas(size);
  fillNoise(ctx, size, [150, 148, 142], 10, 1);

  const cols = 6;
  const rows = 10;
  const cellW = size / cols;
  const cellH = size / rows;
  const winW = cellW * 0.62;
  const winH = cellH * 0.6;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const lit = Math.random() < 0.22;
      const x = c * cellW + (cellW - winW) / 2;
      const y = r * cellH + (cellH - winH) / 2;
      if (lit) {
        const warm = 200 + Math.random() * 40;
        ctx.fillStyle = `rgb(${warm}, ${warm * 0.85}, ${warm * 0.55})`;
      } else {
        const g = 55 + Math.random() * 35;
        ctx.fillStyle = `rgb(${g * 0.7}, ${g * 0.85}, ${g})`;
      }
      ctx.fillRect(x, y, winW, winH);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 3);
  tex.colorSpace = THREE.SRGBColorSpace;
  facadeTexture = tex;
  return tex;
}
