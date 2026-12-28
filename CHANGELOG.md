# Journal des modifications

## 1.1.1 – 28/12/2026

### Corrections
- PTZ : les caméras strictes refusaient les commandes de mouvement (erreur HTTP 400).

## 1.1.0 – 27/12/2026

### Ajouts
- Contrôle PTZ des caméras compatibles : orientation, zoom, vitesse et positions enregistrées (bouton « PTZ » sur la caméra).

### Corrections
- Vue live : la disposition des caméras s'adapte à la taille de l'écran (1080p, 2K).
- Vue live : le retard ne s'accumule plus quand le site reste ouvert ou en arrière-plan.

### Mise à jour
Vos données (dossier `data/`) sont conservées.

## 1.0.0 – 26/12/2026

### Ajouts
- Application installable sur téléphone (PWA) et affichage adapté au mobile.
- Limite d'espace disque pour les enregistrements (menu Stockage).
- Protection de la connexion : nombre d'essais limité.
- Détections de mouvement affichées sur la frise, même en enregistrement continu.
- Seuil de mouvement réglable au dixième de pourcent.
- Son des enregistrements avec réglage du volume.
- Logo VigiCore.

### Améliorations
- Vue live plus rapide à l'affichage, avec moins de retard et de saccades (H.264 et H.265).
- Recherche ONVIF des caméras plus rapide.

### Mise à jour
Vos données (dossier `data/`) sont conservées. La base est complétée automatiquement au démarrage.
