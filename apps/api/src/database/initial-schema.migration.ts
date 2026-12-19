import type { MigrationInterface, QueryRunner } from 'typeorm';

export class InitialSchema1766150000000 implements MigrationInterface {
  name = 'InitialSchema1766150000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    const statements = [
      `CREATE TABLE users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('admin', 'manager', 'agent')),
        password_hash TEXT NOT NULL,
        must_change_password INTEGER NOT NULL DEFAULT 1 CHECK (must_change_password IN (0, 1)),
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        created_at INTEGER NOT NULL
      )`,
      `CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        csrf_token TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL
      )`,
      `CREATE INDEX sessions_expiry ON sessions(expires_at)`,
      `CREATE TABLE statuses (
        code TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        color TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('final', 'retry')),
        connected INTEGER NOT NULL CHECK (connected IN (0, 1)),
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        position INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )`,
      `INSERT INTO settings (key, value) VALUES ('phone_scheme', 'tel')`,
      `CREATE TABLE leads (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL DEFAULT '',
        status_code TEXT REFERENCES statuses(code),
        callback_at INTEGER,
        assigned_to TEXT REFERENCES users(id),
        received_at INTEGER NOT NULL,
        data_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE INDEX leads_assigned ON leads(assigned_to, received_at)`,
      `CREATE INDEX leads_callback ON leads(callback_at)`,
      `CREATE TABLE calls (
        id TEXT PRIMARY KEY,
        lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL REFERENCES users(id),
        started_at INTEGER NOT NULL,
        finished_at INTEGER,
        status_code TEXT REFERENCES statuses(code),
        substatus TEXT NOT NULL DEFAULT '',
        comment TEXT NOT NULL DEFAULT '',
        cancelled INTEGER NOT NULL DEFAULT 0 CHECK (cancelled IN (0, 1))
      )`,
      `CREATE INDEX calls_lead_time ON calls(lead_id, started_at)`,
      `CREATE UNIQUE INDEX one_open_call_per_lead ON calls(lead_id) WHERE finished_at IS NULL`,
      `CREATE TABLE notes (
        id TEXT PRIMARY KEY,
        lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL REFERENCES users(id),
        body TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )`,
      `CREATE INDEX notes_lead_time ON notes(lead_id, created_at)`,
      `CREATE TABLE assignment_history (
        id TEXT PRIMARY KEY,
        lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL REFERENCES users(id),
        from_user_id TEXT REFERENCES users(id),
        to_user_id TEXT REFERENCES users(id),
        created_at INTEGER NOT NULL
      )`,
      `CREATE TABLE audit_log (
        id TEXT PRIMARY KEY,
        actor_id TEXT NOT NULL REFERENCES users(id),
        action TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        details_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL
      )`,
      `INSERT INTO statuses (code, label, color, kind, connected, active, position) VALUES
        ('sale', 'Vente', '#138a63', 'final', 1, 1, 0),
        ('callback', 'Rappel', '#315efb', 'retry', 1, 1, 1),
        ('refusal', 'Refus : Pas intéressé', '#c34d55', 'final', 1, 1, 2),
        ('too_expensive', 'Refus : Trop cher', '#c34d55', 'final', 1, 1, 3),
        ('bad_target', 'Hors cible', '#c77918', 'final', 1, 1, 4),
        ('wrong_number', 'Faux numéro', '#7a6fb0', 'final', 1, 1, 5),
        ('out_of_service', 'Hors service', '#7a6fb0', 'final', 0, 1, 6),
        ('do_not_call', 'Ne pas contacter', '#7a6fb0', 'final', 0, 1, 7),
        ('voicemail', 'Répondeur', '#8a94a6', 'retry', 0, 1, 8),
        ('no_answer', 'Pas de réponse', '#8a94a6', 'retry', 0, 1, 9)`,
    ];

    for (const statement of statements) {
      await queryRunner.query(statement);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of [
      'audit_log',
      'assignment_history',
      'notes',
      'calls',
      'leads',
      'settings',
      'statuses',
      'sessions',
      'users',
    ]) {
      await queryRunner.query(`DROP TABLE ${table}`);
    }
  }
}
