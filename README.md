# DEGRÉ ZÉRO — Motorsport Unlimited

Le jeu vidéo de sport automobile le plus réaliste au monde — jouable dans le navigateur ou en application de bureau installable. Aucun pilote, écurie, circuit ou véhicule sous licence n'est représenté : tout est fictif (noms, livrées, tracés).

## Disciplines

- **Monoplace** (Zenith FR-1) — proche F1, aéro massive, boîte séquentielle
- **GT Endurance** (Apex Vantera GT3) — propulsion, freins puissants
- **Rallye** (Ridgeline WRX-C) — intégrale, terre/gravier
- **Prototype Endurance** (Solstice LMh-9) — type LMP, très haute vitesse de pointe
- **Stock-car Ovale** (Highbanks 88 Thunderstock) — gros couple, ovale banké

## Circuits générés proceduralement

Circuit permanent, circuit urbain, ovale banké, spéciale rallye — chaque lancement régénère un tracé différent (spline procédurale, dénivelé, décor).

## Physique

Modèle maison (pas de moteur physique "boîte noire") : suspension par lancer de rayon (raycast) à 4 roues indépendantes, modèle de pneu combiné longitudinal/latéral avec cercle de friction et sensibilité à la charge, moteur/boîte/différentiel simulés, aérodynamique (traînée + appui avant/arrière), transfert de masse qui émerge naturellement de la dynamique du corps rigide.

## Course

- Jusqu'à 6 adversaires IA (pilotage par poursuite pure + vitesse de virage ciblée), avec collisions voiture-voiture
- Classement de position en temps réel (P1/P2/...) et écran de résultats final
- Assistances réglables (ABS, antipatinage) avant de prendre le départ
- Fonction **rembobinage** (touche Retour arrière) pour annuler une sortie de piste, comme dans Forza/GRID

## Commandes

Clavier, manette et volant sont tous supportés simultanément — le jeu bascule automatiquement sur le dernier appareil actif. Depuis le menu principal ou la pause : **CLAVIER / MANETTE / VOLANT** ouvre l'assistant de calibration (fonctionne avec n'importe quel volant/manette générique — l'axe/bouton est détecté automatiquement pendant la calibration).

> Limite du web : le navigateur ne peut fournir que des vibrations basiques (rumble), pas un vrai retour de force/couple sur le volant — c'est une limitation de la plateforme web, pas du jeu.

- `W/↑` accélérer · `S/↓` freiner · `A/D` ou `←/→` diriger · `Espace` frein à main · `C` caméra · `P` pilote automatique · `Retour arrière` rembobiner · `R` réinitialiser · `Échap` pause

## Lancer le projet

```bash
npm install
npm run dev        # serveur de développement
npm run build       # build web de production (dist/)
npm run preview     # sert le build de production
```

## Application de bureau installable

Deux options, sans dépendre d'un store :

1. **PWA** (zéro installation de dépendance) : ouvrez le build dans Chrome/Edge et cliquez sur "Installer l'application" dans la barre d'adresse — fenêtre autonome, icône, fonctionnement hors-ligne.
2. **Tauri** (binaire natif réel, `.deb`/`.AppImage`/`.exe`/`.dmg` selon la plateforme de build) :

```bash
npm run tauri build
```

Les binaires produits sont dans `src-tauri/target/release/bundle/`. C'est ce binaire qu'il faut ensuite soumettre via un compte Steamworks pour une distribution sur Steam — cette étape est administrative (compte partenaire, frais, fiche magasin) et doit être faite par le détenteur du projet.
