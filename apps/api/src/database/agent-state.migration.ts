import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AgentState1766350000000 implements MigrationInterface {
  name = 'AgentState1766350000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE users ADD COLUMN team TEXT');
    await queryRunner.query('ALTER TABLE users ADD COLUMN sip_extension TEXT');
    await queryRunner.query(
      `CREATE TABLE agent_state_logs (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        campaign_id TEXT,
        state TEXT NOT NULL CHECK (
          state IN ('OFFLINE', 'AVAILABLE', 'DIALING', 'RINGING', 'IN_CALL', 'WRAP_UP', 'PAUSE')
        ),
        reason TEXT,
        created_at INTEGER NOT NULL
      )`,
    );
    await queryRunner.query(
      'CREATE INDEX agent_state_logs_latest ON agent_state_logs(agent_id, created_at DESC, id DESC)',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX agent_state_logs_latest');
    await queryRunner.query('DROP TABLE agent_state_logs');
    await queryRunner.query('ALTER TABLE users DROP COLUMN sip_extension');
    await queryRunner.query('ALTER TABLE users DROP COLUMN team');
  }
}
