import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Campaigns1766351000000 implements MigrationInterface {
  name = 'Campaigns1766351000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE campaigns (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      script TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','paused','stopped','archived')),
      manager_id TEXT REFERENCES users(id),
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`);
    await queryRunner.query(`CREATE TABLE campaign_agents (
      campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (campaign_id, agent_id)
    )`);
    await queryRunner.query(`CREATE TABLE campaign_leads (
      campaign_id TEXT NOT NULL,
      lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      PRIMARY KEY (campaign_id, lead_id)
    )`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE campaign_leads');
    await queryRunner.query('DROP TABLE campaign_agents');
    await queryRunner.query('DROP TABLE campaigns');
  }
}
