import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AgentPreview1766250000000 implements MigrationInterface {
  name = 'AgentPreview1766250000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    const columns = [
      `ALTER TABLE calls ADD COLUMN telephony_provider TEXT NOT NULL DEFAULT 'none'`,
      `ALTER TABLE calls ADD COLUMN telephony_call_id TEXT`,
      `ALTER TABLE calls ADD COLUMN telephony_result TEXT`,
      `ALTER TABLE calls ADD COLUMN ringing_at INTEGER`,
      `ALTER TABLE calls ADD COLUMN answered_at INTEGER`,
      `ALTER TABLE calls ADD COLUMN ended_at INTEGER`,
      `ALTER TABLE calls ADD COLUMN duration_seconds INTEGER NOT NULL DEFAULT 0`,
      `CREATE INDEX calls_provider_call ON calls(telephony_provider, telephony_call_id)`,
      `CREATE TABLE callbacks (
        id TEXT PRIMARY KEY,
        lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
        agent_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        scope TEXT NOT NULL CHECK (scope IN ('personal', 'global')),
        scheduled_at INTEGER NOT NULL,
        completed_at INTEGER,
        created_by TEXT NOT NULL REFERENCES users(id),
        created_at INTEGER NOT NULL
      )`,
      `CREATE INDEX callbacks_due ON callbacks(completed_at, scheduled_at, scope)`,
      `CREATE INDEX callbacks_agent_due ON callbacks(agent_id, completed_at, scheduled_at)`,
      `UPDATE statuses SET label = 'Hors service, DNCM' WHERE code = 'out_of_service'`,
      `UPDATE statuses SET active = 0 WHERE code = 'do_not_call'`,
      `INSERT OR IGNORE INTO statuses
        (code, label, color, kind, connected, active, position)
       VALUES
        ('refusal_proximus', 'Refus : mécontent de Proximus', '#c34d55', 'final', 1, 1, 4),
        ('refusal_left_proximus', 'Vient de quitter Proximus', '#c34d55', 'final', 1, 1, 5),
        ('refusal_no_answer', 'Refus de répondre', '#c34d55', 'final', 1, 1, 6),
        ('bad_target_age', 'Hors cible : âge', '#c77918', 'final', 1, 1, 7),
        ('bad_target_administration', 'Sous administration de biens', '#c77918', 'final', 1, 1, 8),
        ('bad_target_belgium', 'Quitte la Belgique', '#c77918', 'final', 1, 1, 9),
        ('bad_target_debt', 'Dette', '#c77918', 'final', 1, 1, 10),
        ('bad_target_technical', 'Techniquement impossible', '#c77918', 'final', 1, 1, 11),
        ('bad_target_full_proximus', 'Full Proximus', '#c77918', 'final', 1, 1, 12)`,
    ];

    for (const statement of columns) {
      await queryRunner.query(statement);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE callbacks');
    await queryRunner.query('DROP INDEX calls_provider_call');
    for (const column of [
      'duration_seconds',
      'ended_at',
      'answered_at',
      'ringing_at',
      'telephony_result',
      'telephony_call_id',
      'telephony_provider',
    ]) {
      await queryRunner.query(`ALTER TABLE calls DROP COLUMN ${column}`);
    }
  }
}
