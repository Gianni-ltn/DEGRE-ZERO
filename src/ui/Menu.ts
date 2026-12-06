import { VEHICLES } from "../vehicles/VehicleConfig";
import { type TrackStyle } from "../tracks/TrackGenerator";
import { type Quality } from "../engine/Graphics";

export type TimeOfDay = "day" | "dusk" | "night";

export interface RaceSetup {
  vehicleId: string;
  trackStyle: TrackStyle;
  quality: Quality;
  laps: number;
  opponentCount: number;
  assistAbs: boolean;
  assistTc: boolean;
  timeOfDay: TimeOfDay;
}

export const TIME_OF_DAY: { id: TimeOfDay; label: string; elevation: number; azimuth: number }[] = [
  { id: "day", label: "Jour", elevation: 38, azimuth: 145 },
  { id: "dusk", label: "Crépuscule", elevation: 8, azimuth: 205 },
  { id: "night", label: "Nuit", elevation: -8, azimuth: 250 },
];

const TRACK_STYLES: { id: TrackStyle; label: string; desc: string }[] = [
  { id: "circuit", label: "Circuit Permanent", desc: "Grand tracé sinueux avec dénivelé, façon Grand Prix." },
  { id: "street", label: "Circuit Urbain", desc: "Rues serrées bordées d'immeubles, murs proches." },
  { id: "oval", label: "Ovale Banké", desc: "Super-oval à virages relevés, vitesse pure façon stock-car." },
  { id: "rally", label: "Spéciale Rallye", desc: "Piste en terre/gravier, forêt dense, relief marqué." },
];

const QUALITIES: { id: Quality; label: string }[] = [
  { id: "low", label: "Basse" },
  { id: "medium", label: "Moyenne" },
  { id: "high", label: "Haute" },
  { id: "ultra", label: "Ultra" },
];

const OPPONENT_COUNTS = [0, 2, 4, 6];

export class Menu {
  private root: HTMLDivElement;
  private vehicleId = VEHICLES[0].id;
  private trackStyle: TrackStyle = "circuit";
  private quality: Quality = "high";
  private laps = 3;
  private opponentCount = 4;
  private assistAbs = true;
  private assistTc = true;
  private timeOfDay: TimeOfDay = "day";
  private onStart: (setup: RaceSetup) => void;
  private onOpenControls: () => void;

  constructor(container: HTMLElement, onStart: (setup: RaceSetup) => void, onOpenControls: () => void) {
    this.onStart = onStart;
    this.onOpenControls = onOpenControls;
    this.root = document.createElement("div");
    this.root.className = "menu";
    container.appendChild(this.root);
    this.render();
  }

  private render() {
    this.root.innerHTML = `
      <div class="menu-bg"></div>
      <div class="menu-content">
        <div class="menu-title">
          <span class="menu-title-main">DEGRÉ ZÉRO</span>
          <span class="menu-title-sub">MOTORSPORT UNLIMITED</span>
        </div>
        <div class="menu-panels">
          <div class="menu-panel">
            <h3>Discipline / Véhicule</h3>
            <div class="menu-grid vehicles"></div>
          </div>
          <div class="menu-panel">
            <h3>Circuit</h3>
            <div class="menu-grid tracks"></div>
          </div>
          <div class="menu-panel menu-panel-side">
            <h3>Options</h3>
            <label>Graphismes</label>
            <div class="menu-row quality"></div>
            <label>Nombre de tours</label>
            <div class="menu-row laps">
              <button data-laps="-1">-</button>
              <span class="laps-value">${this.laps}</span>
              <button data-laps="1">+</button>
            </div>
            <label>Adversaires IA</label>
            <div class="menu-row opponents"></div>
            <label>Heure</label>
            <div class="menu-row time-of-day"></div>
            <label>Assistances</label>
            <div class="menu-row assists">
              <button class="chip assist-abs ${this.assistAbs ? "selected" : ""}">ABS</button>
              <button class="chip assist-tc ${this.assistTc ? "selected" : ""}">Antipatinage</button>
            </div>
            <button class="menu-start">DÉMARRER LA COURSE</button>
            <button class="menu-controls">CLAVIER / MANETTE / VOLANT</button>
            <p class="menu-note">Jeu de course fictif original — aucun pilote, écurie, circuit ou véhicule sous licence n'est représenté.</p>
          </div>
        </div>
      </div>
    `;

    const vehGrid = this.root.querySelector(".vehicles")!;
    for (const v of VEHICLES) {
      const card = document.createElement("button");
      card.className = "card" + (v.id === this.vehicleId ? " selected" : "");
      card.innerHTML = `
        <div class="card-swatch" style="background:${v.livery.primary}"></div>
        <div class="card-name">${v.name}</div>
        <div class="card-meta">${this.disciplineLabel(v.discipline)} · ${v.topSpeedHint} km/h · ${v.drivetrain}</div>
      `;
      card.addEventListener("click", () => {
        this.vehicleId = v.id;
        this.render();
      });
      vehGrid.appendChild(card);
    }

    const trackGrid = this.root.querySelector(".tracks")!;
    for (const t of TRACK_STYLES) {
      const card = document.createElement("button");
      card.className = "card" + (t.id === this.trackStyle ? " selected" : "");
      card.innerHTML = `<div class="card-name">${t.label}</div><div class="card-meta">${t.desc}</div>`;
      card.addEventListener("click", () => {
        this.trackStyle = t.id;
        this.render();
      });
      trackGrid.appendChild(card);
    }

    const qualRow = this.root.querySelector(".quality")!;
    for (const q of QUALITIES) {
      const btn = document.createElement("button");
      btn.className = "chip" + (q.id === this.quality ? " selected" : "");
      btn.textContent = q.label;
      btn.addEventListener("click", () => {
        this.quality = q.id;
        this.render();
      });
      qualRow.appendChild(btn);
    }

    const oppRow = this.root.querySelector(".opponents")!;
    for (const n of OPPONENT_COUNTS) {
      const btn = document.createElement("button");
      btn.className = "chip" + (n === this.opponentCount ? " selected" : "");
      btn.textContent = n === 0 ? "Solo" : String(n);
      btn.addEventListener("click", () => {
        this.opponentCount = n;
        this.render();
      });
      oppRow.appendChild(btn);
    }

    const todRow = this.root.querySelector(".time-of-day")!;
    for (const t of TIME_OF_DAY) {
      const btn = document.createElement("button");
      btn.className = "chip" + (t.id === this.timeOfDay ? " selected" : "");
      btn.textContent = t.label;
      btn.addEventListener("click", () => {
        this.timeOfDay = t.id;
        this.render();
      });
      todRow.appendChild(btn);
    }

    this.root.querySelectorAll<HTMLButtonElement>("[data-laps]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const delta = parseInt(btn.dataset.laps || "0", 10);
        this.laps = Math.max(1, Math.min(20, this.laps + delta));
        this.render();
      });
    });

    this.root.querySelector(".assist-abs")!.addEventListener("click", () => {
      this.assistAbs = !this.assistAbs;
      this.render();
    });
    this.root.querySelector(".assist-tc")!.addEventListener("click", () => {
      this.assistTc = !this.assistTc;
      this.render();
    });

    this.root.querySelector(".menu-start")!.addEventListener("click", () => {
      this.onStart({
        vehicleId: this.vehicleId,
        trackStyle: this.trackStyle,
        quality: this.quality,
        laps: this.laps,
        opponentCount: this.opponentCount,
        assistAbs: this.assistAbs,
        assistTc: this.assistTc,
        timeOfDay: this.timeOfDay,
      });
    });

    this.root.querySelector(".menu-controls")!.addEventListener("click", () => {
      this.onOpenControls();
    });
  }

  private disciplineLabel(d: string) {
    switch (d) {
      case "openwheel":
        return "Monoplace";
      case "gt":
        return "GT Endurance";
      case "rally":
        return "Rallye";
      case "prototype":
        return "Prototype";
      case "stockcar":
        return "Stock-car Ovale";
      default:
        return d;
    }
  }

  show() {
    this.root.style.display = "block";
    this.render();
  }
  hide() {
    this.root.style.display = "none";
  }
  destroy() {
    this.root.remove();
  }
}
