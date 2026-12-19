import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { DataSource } from 'typeorm';
import { AuthService } from '../auth/auth.service.js';

@Injectable()
export class CampaignsService {
  constructor(private readonly dataSource: DataSource, private readonly authService: AuthService) {}

  private async requireManager(request: Request) {
    const user = (await this.authService.requireSession(request, true)).user;
    if (user.role !== 'admin' && user.role !== 'manager') throw new ForbiddenException('Action réservée aux responsables et administrateurs.');
    return user;
  }

  private asObject(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException('Corps JSON invalide.');
    return value as Record<string, unknown>;
  }

  private text(value: unknown, max = 300): string {
    return typeof value === 'string' ? value.trim().slice(0, max) : '';
  }

  async list(request: Request) {
    await this.requireManager(request);
    const rows = (await this.dataSource.query(`
      SELECT c.*, u.name AS manager_name,
        (SELECT COUNT(*) FROM campaign_agents ca JOIN users ua ON ua.id = ca.agent_id WHERE ca.campaign_id = c.id) AS agents_count,
        (SELECT COUNT(*) FROM campaign_leads cl WHERE cl.campaign_id = c.id) AS leads_count
      FROM campaigns c LEFT JOIN users u ON u.id = c.manager_id
      ORDER BY c.updated_at DESC, c.created_at DESC
    `)) as Array<Record<string, unknown>>;
    return rows;
  }

  async get(request: Request, id: string) {
    await this.requireManager(request);
    const rows = (await this.dataSource.query(`
      SELECT c.*, u.name AS manager_name,
        (SELECT COUNT(*) FROM campaign_agents ca WHERE ca.campaign_id = c.id) AS agents_count,
        (SELECT COUNT(*) FROM campaign_leads cl WHERE cl.campaign_id = c.id) AS leads_count
      FROM campaigns c LEFT JOIN users u ON u.id = c.manager_id WHERE c.id = ?
    `, [id])) as Array<Record<string, unknown>>;
    if (!rows[0]) throw new NotFoundException('Campagne introuvable.');
    const agents = await this.dataSource.query(`
      SELECT u.id, u.name, u.email FROM campaign_agents ca JOIN users u ON u.id = ca.agent_id
      WHERE ca.campaign_id = ? ORDER BY u.name COLLATE NOCASE
    `, [id]);
    return { ...rows[0], agents };
  }

  async create(request: Request, input: unknown) {
    const user = await this.requireManager(request);
    const body = this.asObject(input);
    const name = this.text(body.name, 200);
    if (!name) throw new BadRequestException('Le nom de la campagne est requis.');
    const id = randomUUID();
    const now = Date.now();
    await this.dataSource.query(
      `INSERT INTO campaigns (id,name,description,script,status,manager_id,created_by,created_at,updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, name, this.text(body.description, 2000), this.text(body.script, 10000),
       this.readStatus(body.status), typeof body.managerId === 'string' ? body.managerId : null, user.id, now, now],
    );
    if (Array.isArray(body.agentIds)) {
      for (const agentId of body.agentIds) {
        if (typeof agentId === 'string') await this.dataSource.query('INSERT OR IGNORE INTO campaign_agents (campaign_id,agent_id) VALUES (?,?)', [id, agentId]);
      }
    }
    return this.get(request, id);
  }

  async update(request: Request, id: string, input: unknown) {
    await this.requireManager(request);
    const body = this.asObject(input);
    const existing = await this.dataSource.query('SELECT id FROM campaigns WHERE id = ?', [id]);
    if (!existing[0]) throw new NotFoundException('Campagne introuvable.');
    const now = Date.now();
    await this.dataSource.query(
      `UPDATE campaigns SET name = COALESCE(?, name), description = COALESCE(?, description), script = COALESCE(?, script),
       status = COALESCE(?, status), manager_id = COALESCE(?, manager_id), updated_at = ? WHERE id = ?`,
      [body.name === undefined ? null : this.text(body.name, 200), body.description === undefined ? null : this.text(body.description, 2000),
       body.script === undefined ? null : this.text(body.script, 10000), body.status === undefined ? null : this.readStatus(body.status),
       body.managerId === undefined ? null : (typeof body.managerId === 'string' ? body.managerId : null), now, id],
    );
    if (Array.isArray(body.agentIds)) {
      await this.dataSource.query('DELETE FROM campaign_agents WHERE campaign_id = ?', [id]);
      for (const agentId of body.agentIds) {
        if (typeof agentId === 'string') await this.dataSource.query('INSERT OR IGNORE INTO campaign_agents (campaign_id,agent_id) VALUES (?,?)', [id, agentId]);
      }
    }
    return this.get(request, id);
  }

  async copy(request: Request, id: string) {
    const user = await this.requireManager(request);
    const source = await this.get(request, id) as Record<string, unknown> & {
      name: string;
      description: string;
      script: string;
      manager_id: string | null;
      agents: Array<{ id: string }>;
    };
    const copyId = randomUUID();
    const now = Date.now();
    await this.dataSource.query(
      `INSERT INTO campaigns (id,name,description,script,status,manager_id,created_by,created_at,updated_at)
       VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?)`,
      [copyId, `${source.name} - copie`, source.description, source.script, source.manager_id, user.id, now, now],
    );
    for (const agent of source.agents as Array<{ id: string }>) {
      await this.dataSource.query('INSERT OR IGNORE INTO campaign_agents (campaign_id,agent_id) VALUES (?,?)', [copyId, agent.id]);
    }
    return this.get(request, copyId);
  }

  async importLeads(request: Request, id: string, input: unknown) {
    await this.requireManager(request);
    const body = this.asObject(input);
    if (!Array.isArray(body.leads)) throw new BadRequestException('La liste des leads est requise.');
    const importRows = body.leads as unknown[];
    const campaign = await this.dataSource.query('SELECT id FROM campaigns WHERE id = ?', [id]);
    if (!campaign[0]) throw new NotFoundException('Campagne introuvable.');

    let imported = 0;
    await this.dataSource.transaction(async (manager) => {
      for (const raw of importRows.slice(0, 5000)) {
        if (!raw || typeof raw !== 'object') continue;
        const lead = raw as Record<string, unknown>;
        const name = this.text(lead.name, 200);
        const phone = typeof lead.phone === 'string' ? lead.phone.replace(/[^0-9+]/g, '') : '';
        if (!name || !phone) continue;
        const leadId = randomUUID();
        const now = Date.now();
        try {
          await manager.query(
            `INSERT OR IGNORE INTO leads (id,name,phone,email,status_code,callback_at,assigned_to,received_at,data_json,created_at,updated_at)
             VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, '{}', ?, ?)`,
            [leadId, name, phone, this.text(lead.email, 254), now, now, now],
          );
          const existing = await manager.query('SELECT id FROM leads WHERE phone = ? LIMIT 1', [phone]);
          if (existing[0]) await manager.query('INSERT OR IGNORE INTO campaign_leads (campaign_id,lead_id) VALUES (?,?)', [id, existing[0].id]);
          imported++;
        } catch {
          continue;
        }
      }
    });
    return { imported };
  }

  async archive(request: Request, id: string) {
    await this.requireManager(request);
    const now = Date.now();
    const result = await this.dataSource.query('UPDATE campaigns SET status = ?, updated_at = ? WHERE id = ?', ['archived', now, id]);
    if (result?.affected === 0) throw new NotFoundException('Campagne introuvable.');
    return this.get(request, id);
  }

  private readStatus(value: unknown): string {
    const status = typeof value === 'string' ? value : 'draft';
    return ['draft', 'active', 'paused', 'stopped', 'archived'].includes(status) ? status : 'draft';
  }
}
