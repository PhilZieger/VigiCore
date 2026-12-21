# VigiCore

Site de vidéosurveillance pour caméras IP (ONVIF) :
vue en direct (avec son), enregistrement continu, lecture chronologique, gestion des flux par caméra.

## Prérequis

- **Node.js 22** ou plus récent
- **FFmpeg** installé et accessible dans le PATH (ou chemin défini avec `FFMPEG_PATH`)
- Windows : Visual Studio Build Tools peut être nécessaire pour `better-sqlite3` et `argon2` si aucun binaire n'est disponible

## Lancement rapide (Windows)

Double-cliquer sur `start-vigicore.bat`. Il installe les dépendances au premier lancement, démarre l'API (port 4000) et le site (port 5173), puis ouvre le navigateur.

Au premier accès, l'assistant de configuration demande de créer le compte administrateur.

## Lancement manuel

```bash
cd server && npm install && npm run dev
cd web && npm install && npm run dev
```

Le site est ensuite disponible sur http://localhost:5173.

## Configuration

Variables d'environnement facultatives (modèle dans `server/.env.example`, à définir dans le système ou avant le lancement de l'API) :

| Variable | Défaut | Rôle |
|---|---|---|
| `PORT` | `4000` | Port de l'API |
| `HOST` | `0.0.0.0` | Adresse d'écoute |
| `VIGICORE_DATA_DIR` | `server/data` | Dossier des données (base, enregistrements, journaux) |
| `JWT_SECRET` | généré | Secret de connexion. Si absent, un secret aléatoire est créé dans `data/jwt-secret.txt` |
| `CORS_ORIGIN` | `http://localhost:5173` | Origine autorisée pour le site |
| `FFMPEG_PATH` | `ffmpeg` | Chemin vers l'exécutable FFmpeg |

## Reconnaissance (personnes, véhicules)

- Modèle YOLO11s au format ONNX, exécuté en local par `onnxruntime-node` (aucun Python requis).
- Le modèle doit être placé dans `server/data/models/yolo11s.onnx` (~38 Mo). Il n'est pas téléchargé automatiquement : exportez-le une fois avec `pip install ultralytics` puis `yolo export model=yolo11s.pt format=onnx`, et copiez le fichier `yolo11s.onnx` généré dans ce dossier.
- Activable par caméra dans la fenêtre de détail d'une caméra (onglet « Détection »), avec une fréquence d'analyse (250 ms à 10 s, 1 s par défaut).
- Une seule connexion RTSP par caméra est partagée entre le direct, l'enregistrement et la détection (beaucoup de caméras limitent les sessions simultanées). La détection reçoit des images réduites à 4 images/s depuis ce même flux.
- Fonctionne sur CPU, mais chaque caméra analysée consomme du processeur : limitez le nombre de caméras analysées et l'intervalle si la machine peine. Le flux secondaire est recommandé.
- Classes détectées : personne, vélo, voiture, moto, bus, camion.

## Utilisateurs et rôles

Trois rôles : **Administrateur** (tout, dont la gestion des comptes), **Opérateur** (caméras, notifications), **Lecteur** (consultation uniquement).

Le menu **Utilisateurs** (administrateur) permet de créer, changer le rôle, réinitialiser le mot de passe et supprimer un compte. Garde-fous : impossible de se supprimer ou de changer son propre rôle, et impossible de supprimer ou rétrograder le dernier administrateur. Chaque utilisateur peut changer son mot de passe dans la section **Mon compte**. Un changement de rôle ou une suppression prend effet immédiatement.

## Notifications (Discord)

1. Dans Discord, ouvrez le salon voulu → Modifier le salon → Intégrations → Webhooks → Nouveau webhook → Copier l'URL.
2. Dans VigiCore, menu Administration → Notifications : collez l'URL puis « Ajouter Discord ». Utilisez « Tester » pour vérifier.
3. Pour chaque caméra, cochez « Alertes » (la reconnaissance doit être activée). Une alerte avec une capture de l'image est envoyée à chaque nouvelle détection, avec un délai de 60 secondes par caméra et par type d'objet pour éviter le spam.

L'URL du webhook est un secret : elle est masquée dans l'interface et l'API.

## Données

Tout est stocké dans `server/data/` :

- `vigicore.db` : caméras, comptes, réglages
- `recordings/<id>/` : enregistrements vidéo par caméra
- `logs/` : journaux des flux et des enregistrements
- `jwt-secret.txt` : secret de connexion (ne pas partager)

Supprimer une caméra supprime aussi ses enregistrements.

Pour tout effacer et repartir de zéro, fermer les fenêtres VigiCore puis lancer `reset-vigicore.bat` et taper `OUI`.

## Sauvegarde et partage

Ne jamais publier le dossier `server/data/` ni `jwt-secret.txt` : il contient les mots de passe des caméras et des comptes.
