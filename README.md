# VigiCore

Site de vidéosurveillance pour caméras IP (ONVIF) :
vue en direct (avec son), enregistrement continu, lecture chronologique, gestion des flux par caméra.

## Prérequis

- Un serveur **Linux** avec **Docker** et **Docker Compose** (ou **Arcane**)
- Des caméras IP compatibles **ONVIF** sur le même réseau local que le serveur

## Installation avec Docker (Arcane)

1. Dans Arcane, créez un projet et collez le contenu de `docker-compose.yml` (ou clonez ce dépôt et pointez Arcane vers le dossier).
2. Lancez le projet. La première construction des images peut prendre plusieurs minutes.
3. Ouvrez le site dans un navigateur : **http://IP_DU_SERVEUR:8080**

Au premier accès, l'assistant de configuration demande de créer le compte administrateur.

Sans Arcane, la même chose se fait avec `docker compose up -d --build` depuis le dossier du projet.

Les données sont conservées dans le dossier `data/` à côté du `docker-compose.yml`. Elles survivent aux mises à jour.

## Mise à jour

```bash
git pull
docker compose up -d --build
```

Dans Arcane, relancez le projet avec l'option de reconstruction des images.

## Réseau

Les conteneurs utilisent le réseau de l'hôte (`network_mode: host`) pour joindre les caméras du réseau local. Le site répond sur le port **8080** et l'API reste interne au serveur. Si le port 8080 est déjà utilisé, modifiez-le dans `web/nginx.conf` et dans `docker-compose.yml`.

## Reconnaissance (personnes, véhicules)

- Modèle YOLO11s inclus dans le projet, exécuté en local (aucun service externe, aucun Python).
- Activable par caméra dans la fenêtre de détail d'une caméra (onglet « Détection »), avec une fréquence d'analyse (250 ms à 10 s, 1 s par défaut).
- Une seule connexion RTSP par caméra est partagée entre le direct, l'enregistrement et la détection (beaucoup de caméras limitent les sessions simultanées). La détection reçoit des images réduites à 4 images/s depuis ce même flux.
- Fonctionne sur CPU, mais chaque caméra analysée consomme du processeur : limitez le nombre de caméras analysées et l'intervalle si le serveur peine. Le flux secondaire est recommandé.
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

Tout est stocké dans le dossier `data/` du projet :

- `vigicore.db` : caméras, comptes, réglages
- `recordings/<id>/` : enregistrements vidéo par caméra
- `logs/` : journaux des flux et des enregistrements
- `jwt-secret.txt` : secret de connexion (ne pas partager)

Supprimer une caméra supprime aussi ses enregistrements.

Pour tout effacer et repartir de zéro : arrêtez le projet, supprimez le dossier `data/`, puis relancez-le.

## Sauvegarde et partage

Ne jamais publier le dossier `data/` : il contient les mots de passe des caméras et des comptes.
