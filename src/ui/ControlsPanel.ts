import { InputManager } from "../engine/Input";
import { DEFAULT_XINPUT_PROFILE } from "../engine/InputProfile";

const STEP_LABELS: Record<string, string> = {
  steer: "Direction (tournez le volant ou le stick à fond)",
  throttle: "Accélérateur (appuyez à fond)",
  brake: "Frein (appuyez à fond)",
  handbrake: "Frein à main (appuyez sur le bouton)",
};

/** Standalone settings overlay for input calibration: keyboard reference,
 * live gamepad/wheel detection, a generic calibration wizard (works for any
 * pad or wheel since it just watches for the axis/button that moves), and
 * deadzone/sensitivity/vibration options. Reusable from the main menu and
 * the in-race pause menu. */
export class ControlsPanel {
  private root: HTMLDivElement;
  private pollHandle: number | null = null;
  private input: InputManager;
  private onClose: () => void;

  constructor(container: HTMLElement, input: InputManager, onClose: () => void) {
    this.input = input;
    this.onClose = onClose;
    this.root = document.createElement("div");
    this.root.className = "controls-panel";
    container.appendChild(this.root);
    this.render();
    this.startLivePoll();
  }

  private startLivePoll() {
    const tick = () => {
      this.updateLiveBars();
      this.pollHandle = requestAnimationFrame(tick);
    };
    this.pollHandle = requestAnimationFrame(tick);
  }

  private stopLivePoll() {
    if (this.pollHandle != null) cancelAnimationFrame(this.pollHandle);
    this.pollHandle = null;
  }

  private updateLiveBars() {
    const gp = this.input.getConnectedGamepad();
    const statusEl = this.root.querySelector(".cp-gp-status");
    if (statusEl) statusEl.textContent = gp ? `Détecté : ${gp.id}` : "Aucune manette/volant détecté";

    if (this.input.calibrating && gp) {
      const bar = this.root.querySelector(".cp-cal-bar-fill") as HTMLDivElement | null;
      if (bar) {
        // Show the strongest currently-deviating axis so the user gets feedback while sweeping.
        let maxDev = 0;
        for (const v of gp.axes) maxDev = Math.max(maxDev, Math.abs(v));
        for (const b of gp.buttons) maxDev = Math.max(maxDev, Math.abs(b.value));
        bar.style.width = `${Math.min(100, maxDev * 100)}%`;
      }
    }
  }

  private render() {
    const p = this.input.profile;
    this.root.innerHTML = `
      <div class="cp-backdrop"></div>
      <div class="cp-content">
        <h2>Commandes</h2>
        <section class="cp-section">
          <h3>Clavier</h3>
          <ul class="cp-keys">
            <li><b>W / ↑</b> Accélérer</li>
            <li><b>S / ↓</b> Freiner</li>
            <li><b>A / D · ← / →</b> Diriger</li>
            <li><b>Espace</b> Frein à main</li>
            <li><b>C</b> Changer de caméra</li>
            <li><b>P</b> Pilote automatique</li>
            <li><b>Retour arrière</b> Rembobiner</li>
            <li><b>R</b> Réinitialiser la voiture</li>
            <li><b>Échap</b> Pause</li>
          </ul>
        </section>
        <section class="cp-section">
          <h3>Manette / Volant</h3>
          <p class="cp-gp-status">Aucune manette/volant détecté</p>
          <p class="cp-hint">
            Branchez une manette ou un volant (Xbox, PlayStation, Logitech G29/G920,
            Thrustmaster, Fanatec...) puis calibrez chaque commande ci-dessous.
            Le navigateur ne peut fournir que des vibrations basiques (pas de vrai
            retour de force / couple sur le volant — c'est une limite du web, pas du jeu).
          </p>
          <div class="cp-cal-rows">
            ${["steer", "throttle", "brake", "handbrake"]
              .map(
                (step) => `
              <div class="cp-cal-row" data-step="${step}">
                <span class="cp-cal-label">${
                  step === "steer" ? "Direction" : step === "throttle" ? "Accélérateur" : step === "brake" ? "Frein" : "Frein à main"
                }</span>
                <span class="cp-cal-current">${describeRef((p as any)[step])}</span>
                <button class="cp-cal-btn" data-calibrate="${step}">Calibrer</button>
              </div>`
              )
              .join("")}
          </div>
          <div class="cp-cal-wizard" style="display:none">
            <p class="cp-cal-instruction"></p>
            <div class="cp-cal-bar"><div class="cp-cal-bar-fill"></div></div>
            <div class="cp-cal-actions">
              <button class="cp-cal-confirm">Valider</button>
              <button class="cp-cal-cancel">Annuler</button>
            </div>
          </div>
          <div class="cp-sliders">
            <label>Zone morte direction: <span class="cp-deadzone-val">${Math.round(p.deadzone * 100)}%</span></label>
            <input type="range" class="cp-deadzone" min="0" max="30" value="${Math.round(p.deadzone * 100)}" />
            <label>Sensibilité direction: <span class="cp-curve-val">${p.steerCurve.toFixed(2)}</span></label>
            <input type="range" class="cp-curve" min="50" max="200" value="${Math.round(p.steerCurve * 100)}" />
            <label class="cp-checkbox"><input type="checkbox" class="cp-rumble" ${p.rumbleEnabled ? "checked" : ""}/> Vibrations (patinage, vibreurs, chocs)</label>
          </div>
          <button class="cp-reset">Réinitialiser les réglages manette</button>
        </section>
        <button class="cp-close">FERMER</button>
      </div>
    `;

    this.root.querySelectorAll<HTMLButtonElement>("[data-calibrate]").forEach((btn) => {
      btn.addEventListener("click", () => this.beginCalibration(btn.dataset.calibrate as any));
    });
    this.root.querySelector(".cp-cal-confirm")!.addEventListener("click", () => this.confirmCalibration());
    this.root.querySelector(".cp-cal-cancel")!.addEventListener("click", () => this.cancelCalibration());
    this.root.querySelector(".cp-reset")!.addEventListener("click", () => {
      this.input.resetProfile(DEFAULT_XINPUT_PROFILE);
      this.render();
    });
    this.root.querySelector(".cp-close")!.addEventListener("click", () => {
      this.stopLivePoll();
      this.onClose();
    });

    const deadzoneInput = this.root.querySelector(".cp-deadzone") as HTMLInputElement;
    deadzoneInput.addEventListener("input", () => {
      this.input.profile.deadzone = Number(deadzoneInput.value) / 100;
      (this.root.querySelector(".cp-deadzone-val") as HTMLElement).textContent = `${deadzoneInput.value}%`;
      this.input.saveProfile();
    });
    const curveInput = this.root.querySelector(".cp-curve") as HTMLInputElement;
    curveInput.addEventListener("input", () => {
      this.input.profile.steerCurve = Number(curveInput.value) / 100;
      (this.root.querySelector(".cp-curve-val") as HTMLElement).textContent = (Number(curveInput.value) / 100).toFixed(2);
      this.input.saveProfile();
    });
    const rumbleInput = this.root.querySelector(".cp-rumble") as HTMLInputElement;
    rumbleInput.addEventListener("change", () => {
      this.input.profile.rumbleEnabled = rumbleInput.checked;
      this.input.saveProfile();
    });
  }

  private beginCalibration(step: "steer" | "throttle" | "brake" | "handbrake") {
    this.input.startCalibration(step);
    const wizard = this.root.querySelector(".cp-cal-wizard") as HTMLElement;
    wizard.style.display = "block";
    (this.root.querySelector(".cp-cal-instruction") as HTMLElement).textContent = STEP_LABELS[step];
  }

  private confirmCalibration() {
    const ok = this.input.finishCalibrationStep();
    const wizard = this.root.querySelector(".cp-cal-wizard") as HTMLElement;
    wizard.style.display = "none";
    if (!ok) {
      alert("Aucun mouvement clair détecté, réessayez en bougeant franchement la commande.");
    }
    this.render();
  }

  private cancelCalibration() {
    this.input.cancelCalibration();
    const wizard = this.root.querySelector(".cp-cal-wizard") as HTMLElement;
    wizard.style.display = "none";
  }

  destroy() {
    this.stopLivePoll();
    this.root.remove();
  }
}

function describeRef(ref: { kind: string; index: number } | null) {
  if (!ref) return "non assigné";
  return ref.kind === "axis" ? `Axe ${ref.index}` : `Bouton ${ref.index}`;
}
