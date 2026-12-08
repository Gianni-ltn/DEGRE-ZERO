export interface HudData {
  speedKmh: number;
  gear: number;
  rpm: number;
  redline: number;
  idleRpm: number;
  lapTime: number;
  bestLap: number | null;
  lap: number;
  totalLaps: number;
  trackName: string;
  carName: string;
  cameraMode: string;
  absActive: boolean;
  tcActive: boolean;
  wheelspin: number;
  autopilotActive: boolean;
  position: number;
  totalRacers: number;
  tireTempsC: [number, number, number, number]; // FL, FR, RL, RR
}

/** Pure-DOM HUD (crisper text than canvas at any resolution) plus a small
 * canvas-drawn minimap for the live track/car position. */
export class HUD {
  private root: HTMLDivElement;
  private speedEl: HTMLDivElement;
  private gearEl: HTMLDivElement;
  private rpmFillEl: HTMLDivElement;
  private lapEl: HTMLDivElement;
  private nameEl: HTMLDivElement;
  private camEl: HTMLDivElement;
  private absEl: HTMLDivElement;
  private tcEl: HTMLDivElement;
  private autopilotEl: HTMLDivElement;
  private positionEl: HTMLDivElement;
  private tireEls: HTMLSpanElement[];
  private minimapCanvas: HTMLCanvasElement;
  private minimapCtx: CanvasRenderingContext2D;
  private minimapPoints: { x: number; y: number }[] = [];
  private minimapBounds = { minX: 0, maxX: 1, minZ: 0, maxZ: 1 };
  private otherCarMarkers: { x: number; z: number }[] = [];

  constructor(container: HTMLElement) {
    this.root = document.createElement("div");
    this.root.className = "hud";
    this.root.innerHTML = `
      <div class="hud-top">
        <div class="hud-track"></div>
        <div class="hud-badges">
          <span class="hud-position"></span>
          <span class="hud-autopilot">PILOTE AUTO</span>
          <span class="hud-cam"></span>
        </div>
      </div>
      <canvas class="hud-minimap" width="220" height="220"></canvas>
      <div class="hud-bottom">
        <div class="hud-lap"></div>
        <div class="hud-dash">
          <div class="hud-rpm-bar"><div class="hud-rpm-fill"></div></div>
          <div class="hud-readout">
            <span class="hud-gear">N</span>
            <span class="hud-speed">0<small>km/h</small></span>
          </div>
          <div class="hud-aids">
            <span class="hud-abs">ABS</span>
            <span class="hud-tc">TC</span>
          </div>
          <div class="hud-tires">
            <span class="hud-tire hud-tire-fl"></span>
            <span class="hud-tire hud-tire-fr"></span>
            <span class="hud-tire hud-tire-rl"></span>
            <span class="hud-tire hud-tire-rr"></span>
          </div>
        </div>
      </div>
      <div class="hud-hints">WASD/Flèches: conduire · Espace: frein à main · C: caméra · P: pilote auto · Retour arrière: rembobiner · R: réinitialiser · Échap: menu</div>
    `;
    container.appendChild(this.root);

    this.speedEl = this.root.querySelector(".hud-speed") as HTMLDivElement;
    this.gearEl = this.root.querySelector(".hud-gear") as HTMLDivElement;
    this.rpmFillEl = this.root.querySelector(".hud-rpm-fill") as HTMLDivElement;
    this.lapEl = this.root.querySelector(".hud-lap") as HTMLDivElement;
    this.nameEl = this.root.querySelector(".hud-track") as HTMLDivElement;
    this.camEl = this.root.querySelector(".hud-cam") as HTMLDivElement;
    this.absEl = this.root.querySelector(".hud-abs") as HTMLDivElement;
    this.tcEl = this.root.querySelector(".hud-tc") as HTMLDivElement;
    this.autopilotEl = this.root.querySelector(".hud-autopilot") as HTMLDivElement;
    this.positionEl = this.root.querySelector(".hud-position") as HTMLDivElement;
    this.tireEls = [".hud-tire-fl", ".hud-tire-fr", ".hud-tire-rl", ".hud-tire-rr"].map(
      (sel) => this.root.querySelector(sel) as HTMLSpanElement
    );
    this.minimapCanvas = this.root.querySelector(".hud-minimap") as HTMLCanvasElement;
    this.minimapCtx = this.minimapCanvas.getContext("2d")!;
  }

  setTrackInfo(carName: string, trackName: string) {
    this.nameEl.textContent = `${carName} — ${trackName}`;
  }

  setMinimapTrack(points: { x: number; z: number }[]) {
    let minX = Infinity,
      maxX = -Infinity,
      minZ = Infinity,
      maxZ = -Infinity;
    for (const p of points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    }
    this.minimapBounds = { minX, maxX, minZ, maxZ };
    this.minimapPoints = points.map((p) => ({ x: p.x, y: p.z }));
  }

  setOtherCars(markers: { x: number; z: number }[]) {
    this.otherCarMarkers = markers;
  }

  private fmtTime(t: number) {
    if (!isFinite(t) || t < 0) return "--:--.---";
    const m = Math.floor(t / 60);
    const s = t - m * 60;
    return `${m}:${s.toFixed(3).padStart(6, "0")}`;
  }

  update(data: HudData, carPos: { x: number; z: number }, headingRad: number) {
    this.speedEl.innerHTML = `${Math.round(data.speedKmh)}<small>km/h</small>`;
    this.gearEl.textContent = data.gear === 0 ? "R" : String(data.gear);
    const rpmPct = Math.max(
      0,
      Math.min(1, (data.rpm - data.idleRpm) / (data.redline - data.idleRpm))
    );
    this.rpmFillEl.style.width = `${rpmPct * 100}%`;
    this.rpmFillEl.style.background =
      rpmPct > 0.92 ? "#ff3b3b" : rpmPct > 0.75 ? "#ffb020" : "#33d17a";

    this.lapEl.innerHTML = `Tour ${data.lap}/${data.totalLaps}<br/><span class="hud-time">${this.fmtTime(
      data.lapTime
    )}</span><br/><span class="hud-best">Meilleur: ${
      data.bestLap != null ? this.fmtTime(data.bestLap) : "--:--.---"
    }</span>`;

    this.nameEl.textContent = `${data.carName} — ${data.trackName}`;
    this.camEl.textContent = data.cameraMode.toUpperCase();
    this.absEl.classList.toggle("active", data.absActive);
    this.tcEl.classList.toggle("active", data.tcActive || data.wheelspin > 0.4);
    this.autopilotEl.classList.toggle("active", data.autopilotActive);

    for (let i = 0; i < 4; i++) {
      const t = data.tireTempsC[i];
      // Blue (cold) -> green (optimal window) -> red (overheated), matching
      // the grip trapezoid in VehicleDynamics' tireTempGripFactor().
      const color = t < 82 ? "#4aa3ff" : t > 108 ? "#ff3b3b" : "#33d17a";
      this.tireEls[i].style.background = color;
    }

    if (data.totalRacers > 1) {
      this.positionEl.textContent = `P${data.position}/${data.totalRacers}`;
      this.positionEl.style.display = "inline-block";
    } else {
      this.positionEl.style.display = "none";
    }

    this.drawMinimap(carPos, headingRad);
  }

  private drawMinimap(carPos: { x: number; z: number }, headingRad: number) {
    const ctx = this.minimapCtx;
    const w = this.minimapCanvas.width;
    const h = this.minimapCanvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "rgba(10,12,18,0.55)";
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, w / 2 - 2, 0, Math.PI * 2);
    ctx.fill();

    if (this.minimapPoints.length === 0) return;
    const { minX, maxX, minZ, maxZ } = this.minimapBounds;
    const pad = 20;
    const spanX = Math.max(1, maxX - minX);
    const spanZ = Math.max(1, maxZ - minZ);
    const scale = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanZ);
    const toScreen = (x: number, z: number) => ({
      sx: (x - minX) * scale + (w - spanX * scale) / 2,
      sy: (z - minZ) * scale + (h - spanZ * scale) / 2,
    });

    ctx.strokeStyle = "#ffd23f";
    ctx.lineWidth = 3;
    ctx.beginPath();
    this.minimapPoints.forEach((p, i) => {
      const { sx, sy } = toScreen(p.x, p.y);
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.closePath();
    ctx.stroke();

    for (const other of this.otherCarMarkers) {
      const { sx, sy } = toScreen(other.x, other.z);
      ctx.fillStyle = "#ff6a3f";
      ctx.beginPath();
      ctx.arc(sx, sy, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }

    const { sx, sy } = toScreen(carPos.x, carPos.z);
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(headingRad);
    ctx.fillStyle = "#3fd1ff";
    ctx.beginPath();
    ctx.moveTo(0, -6);
    ctx.lineTo(4, 5);
    ctx.lineTo(-4, 5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  setVisible(v: boolean) {
    this.root.style.display = v ? "block" : "none";
  }

  destroy() {
    this.root.remove();
  }
}
