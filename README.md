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

## Étape 1 — Schéma Prisma

Le schéma de développement SQLite est dans `apps/api/prisma/schema.prisma`. Il couvre les utilisateurs, campagnes, leads, rattachements aux campagnes, statuts configurables, appels, qualifications, rappels, états agents, DNCM et audit. Le schéma PostgreSQL cible et sa migration dédiée sont conservés dans `apps/api/prisma/postgresql/`.

Prisma a été choisi pour ses migrations reproductibles, les types TypeScript générés et le support de SQLite et PostgreSQL/JSONB. Le schéma SQLite utilise des chaînes validées côté API à la place des enums natifs PostgreSQL et un champ JSON pour les numéros normalisés. La base historique `.data/gestionlead-v2.sqlite` reste intacte; le schéma CRM utilise un nouveau fichier `.data/gestionlead-crm.sqlite`.

```sh
cp apps/api/.env.example apps/api/.env
bun run db:generate
bun run db:migrate
bun run db:seed
```

Le seed crée 1 campagne active, 1 administrateur, 1 manager, 3 agents et 200 leads de démonstration. Il est relançable et ne supprime pas les données existantes. Pour générer/utiliser les migrations PostgreSQL, configurer `DATABASE_URL` puis utiliser `bun run db:pg:generate`, `bun run db:pg:migrate` ou `bun run db:pg:deploy`.

## Étape 2 — Modules NestJS et providers téléphonie

`DatabaseModule` expose `PrismaService`; `TelephonyModule` fournit l’abstraction injectable `TelephonyProvider` et choisit le provider avec `TELEPHONY_PROVIDER` (`mock`, `uri` ou `pbx`).

- `mock` simule sonnerie, décroché, répondeur, non-réponse et erreurs avec des délais/probabilités configurables par variables `MOCK_*`.
- `uri` renvoie un URI `tel:` ou `sip:` selon `URI_SCHEME`; les événements fiables sont remplacés par des méthodes de confirmation manuelle. Pour microSIP, configurer `SIP_DOMAIN`, `SIP_PORT`, `SIP_TRANSPORT` et éventuellement `SIP_DIAL_PREFIX`.
- `pbx` est volontairement non opérationnel : ses méthodes renvoient une erreur explicite jusqu’à réception de la documentation PBX. Aucun appel réseau PBX n’est effectué.

Les providers et leurs tests sont dans `apps/api/src/telephony/`; le module et le service Prisma sont dans `apps/api/src/database/`. La configuration de référence est `apps/api/.env.example`.

Pour lancer et tester :

```sh
bun run dev
bun run test
bun run build
```

Le backend NestJS utilise le port 3000 par défaut. Les événements téléphonie sont typés, publiés sur le flux `events` du provider et consignés dans les appels.

## Étape 3 — Espace agent en mode preview

Les agents disposent d’un espace en trois colonnes : file triée avec rappels dus en tête, fiche lead et qualification, puis script et historique. La fiche inclut les données personnalisées, appels, commentaires, édition, copie du numéro et liens SMS/e-mail. Les rappels peuvent être planifiés pour l’agent ou l’équipe. Les mutations utilisent la session et le jeton CSRF existants.

Le bouton **Appeler** démarre un appel preview côté API via le provider sélectionné. `uri` renvoie un lien ouvrable dans le softphone; `mock` simule les événements. Le mute audio ne peut pas être piloté par un lien URI et reste à gérer dans microSIP; le provider URI ne prétend pas pouvoir raccrocher à distance.

Fichiers principaux : `apps/web/src/agent/AgentWorkspace.tsx` et `agent-workspace.store.ts`; composants UI Tailwind inspirés de shadcn dans `apps/web/src/components/ui/`; migration et routes de rappels/édition/appels dans `apps/api/src/database/agent-preview.migration.ts` et `apps/api/src/leads/`.

Lancement et tests : `bun run dev`, `bun run build`, `bun run test`; le lint frontend se lance avec `bun --cwd apps/web run lint`. Les raccourcis clavier sont `1–9` pour choisir un statut, `Entrée` pour valider et avancer, et `Espace` pour rappeler que le mute doit se faire dans microSIP en mode URI.

## Étape 4 — États agents et temps réel (socle)

La base TypeORM/SQLite utilisée par l’API reçoit maintenant `agent_state_logs` et les champs `team`/`sip_extension`. Les transitions sont validées et journalisées côté serveur; `GET /api/agents/me/state` et `POST /api/agents/me/state` servent l’espace agent, tandis que `GET /api/agents/states` est réservé aux responsables. Un agent doit passer Disponible avant de pouvoir lancer un appel. Les appels pilotés par un provider suivent les états DIALING, RINGING, IN_CALL et WRAP_UP; la disponibilité revient 30 secondes après la qualification ou l’interruption.

Socket.IO authentifie les connexions avec le cookie de session, isole les événements d’appel par agent et diffuse aussi les changements d’état aux responsables. L’espace agent invalide ses données lors d’un événement téléphonie et synchronise les changements d’état reçus en direct.

**La numérotation progressive n’est pas encore activée.** Le modèle Campaign de Prisma documenté à l’étape 1 n’est pas dans la base TypeORM active de l’API. Le prochain travail doit intégrer campagnes et rattachements dans cette même base, puis ajouter réservation atomique, contrôles DNCM/plages horaires, règles de relance et tests de concurrence avant d’autoriser l’appel automatique. Aucun appel vers le PBX n’est ajouté; le provider `pbx` reste un squelette.
