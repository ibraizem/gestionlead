import { randomBytes, scryptSync } from 'node:crypto';
import { mkdirSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import Database from 'better-sqlite3';

const databasePath = resolve(process.cwd(), process.env.DATABASE_PATH ?? '../../.data/gestionlead-v2.sqlite');
mkdirSync(dirname(databasePath), { recursive: true });

function passwordHash(password: string): string {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt.toString('hex')}$${derived}`;
}

const db = new Database(databasePath);

try {
  const usersTable = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'",
  ).get();
  if (!usersTable) {
    throw new Error(`Base TypeORM non initialisée: ${databasePath}`);
  }

  const passwordHashValue = passwordHash('ChangeMe1!');
  const now = Date.now();

  const accounts = [
    { id: 'demo-admin', email: 'admin@demo.local', name: 'Administrateur démo', role: 'admin' },
    { id: 'demo-manager', email: 'manager@demo.local', name: 'Manager démo', role: 'manager' },
    { id: 'demo-agent-1', email: 'agent1@demo.local', name: 'Alice Agent', role: 'agent' },
    { id: 'demo-agent-2', email: 'agent2@demo.local', name: 'Benoît Agent', role: 'agent' },
    { id: 'demo-agent-3', email: 'agent3@demo.local', name: 'Claire Agent', role: 'agent' },
  ] as const;

  const upsert = db.prepare(`
    INSERT INTO users (id, email, name, role, password_hash, must_change_password, active, created_at)
    VALUES (?, ?, ?, ?, ?, 0, 1, ?)
    ON CONFLICT(id) DO UPDATE SET
      email = excluded.email,
      name = excluded.name,
      role = excluded.role,
      password_hash = excluded.password_hash,
      must_change_password = 0,
      active = 1
  `);

  const transaction = db.transaction(() => {
    for (const account of accounts) {
      upsert.run(account.id, account.email, account.name, account.role, passwordHashValue, now);
    }
  });
  transaction();

  console.log(`Seed TypeORM prêt dans ${databasePath}`);
  console.log('Connexion: admin@demo.local / manager@demo.local / agent1@demo.local ... Mot de passe: ChangeMe1!');
} finally {
  db.close();
}
