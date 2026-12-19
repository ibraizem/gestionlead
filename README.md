# GestionLead

MVP de gestion des leads. Le dépôt évolue vers un monorepo **React + Vite**, **NestJS exécuté avec Bun**, et **SQLite** pour le développement local. PostgreSQL est la cible avant le déploiement d’équipe.

## Prérequis

- Bun 1.5+
- Node.js 24+ pour les outils de build/tests Nest et les scripts historiques

## Démarrer le socle React/API

```sh
bun install
bun run dev
```

- Web : http://localhost:5173
- API : http://localhost:3000/api/health

La base de la nouvelle application est `.data/gestionlead-v2.sqlite`. **L’ancienne base `.data/gestionlead.sqlite` est conservée et n’est pas modifiée** : son transfert fera l’objet d’une étape de migration dédiée.

Au premier lancement, l’écran de configuration permet de créer le compte administrateur et de choisir son mot de passe. L’administrateur crée ensuite les responsables et agents; chaque nouveau compte reçoit un mot de passe temporaire affiché une seule fois et doit le remplacer à sa première connexion.

Commandes de validation :

```sh
bun run build
bun run test
```

Le serveur historique reste disponible temporairement avec `bun run legacy:start`; ses tests se lancent avec `bun run legacy:test`.

## Architecture en cours

- `apps/web` : interface React et proxy Vite vers `/api`.
- `apps/api` : API NestJS, accès aux données via TypeORM et migrations explicites.
- `apps/api/src/database` : schéma initial SQLite; `synchronize` est désactivé.

Les parcours actuellement disponibles :

- **Administrateur** : créer les comptes et attribuer un rôle. Les mots de passe temporaires ne sont pas conservés en clair.
- **Responsable** : importer un fichier CSV UTF-8 (colonnes `Nom` et `Téléphone` obligatoires; `E-mail`, `Agent` et `Date` facultatives), consulter les leads, les attribuer ou répartir les leads non attribués, et suivre les appels/relances.
- **Agent** : voir uniquement ses leads, ouvrir le numéro de téléphone, démarrer et consigner un appel, choisir un statut, planifier une relance, ajouter un commentaire et consulter l’historique.
- **Accès** : sessions en cookie `HttpOnly`, contrôle CSRF sur les modifications, limitation des tentatives de connexion et vérification des rôles dans l’API.

L’import accepte jusqu’à 1 000 leads par requête; les doublons de numéro sont ignorés. Chaque attribution, appel et commentaire est enregistré avec son auteur dans l’historique et le journal d’audit. Les statuts de départ sont fournis par la migration.

La première migration crée les tables des comptes, sessions, leads, statuts, appels, notes, historique d’attribution, paramètres et audit. Les tests API couvrent la configuration initiale, les rôles, l’isolation des leads agent, l’import, la répartition et le journal d’appels.

## Migration PostgreSQL

Ne pas simplement changer l’URL de connexion. Avant usage d’équipe, prévoir une migration PostgreSQL propre au dialecte cible, un script de transfert des données, des contrôles de volumes et d’historiques, puis une procédure de bascule et de retour arrière. La base SQLite locale sert au développement et à la validation du MVP.
