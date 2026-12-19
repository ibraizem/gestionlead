import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { Subscription } from 'rxjs';
import { DataSource, EntityManager } from 'typeorm';
import { AuthService, SafeUser } from '../auth/auth.service.js';
import { TelephonyProvider } from '../telephony/telephony.provider.js';
import type { TelephonyCallEvent } from '../telephony/telephony.provider.js';
import { AgentRealtimeService } from '../agents/agent-realtime.service.js';
import { AgentStateService } from '../agents/agent-state.service.js';

type LeadRow = {
  id: string;
  name: string;
  phone: string;
  email: string;
  status_code: string | null;
  status_label: string | null;
  status_kind: 'final' | 'retry' | null;
  status_connected: number | null;
  status_color: string | null;
  callback_at: number | null;
  assigned_to: string | null;
  assigned_name: string | null;
  received_at: number;
  updated_at: number;
  data_json: string;
};

type CallRow = {
  id: string;
  lead_id: string;
  actor_id: string;
  actor_name: string;
  started_at: number;
  finished_at: number | null;
  status_code: string | null;
  status_label: string | null;
  status_color: string | null;
  status_connected: number | null;
  substatus: string;
  comment: string;
  cancelled: number;
  telephony_provider: string;
  telephony_call_id: string | null;
  telephony_result: string | null;
  ringing_at: number | null;
  answered_at: number | null;
  ended_at: number | null;
  duration_seconds: number;
};

type NoteRow = {
  id: string;
  lead_id: string;
  body: string;
  created_at: number;
  actor_name: string;
};

@Injectable()
export class LeadsService implements OnModuleDestroy {
  private readonly logger = new Logger(LeadsService.name);
  private readonly telephonySubscription?: Subscription;
  private readonly dialingCallRecords = new Set<string>();
  private readonly queuedTelephonyEvents = new Map<string, TelephonyCallEvent[]>();

  constructor(
    private readonly dataSource: DataSource,
    private readonly authService: AuthService,
    @Optional() @Inject(TelephonyProvider) private readonly telephonyProvider?: TelephonyProvider,
    @Optional() private readonly realtime?: AgentRealtimeService,
    @Optional() private readonly agentStateService?: AgentStateService,
  ) {
    if (telephonyProvider) {
      this.telephonySubscription = telephonyProvider.events.subscribe((event) => {
        const stateByEvent: Partial<Record<TelephonyCallEvent['type'], 'RINGING' | 'IN_CALL' | 'WRAP_UP'>> = {
          ringing: 'RINGING',
          answered: 'IN_CALL',
          ended: 'WRAP_UP',
          failed: 'WRAP_UP',
        };
        const nextAgentState = stateByEvent[event.type];
        if (nextAgentState && this.agentStateService) {
          void this.agentStateService
            .transitionSystem(event.meta.agentId, nextAgentState)
            .catch((error: unknown) => this.logTelephonyPersistenceError(error));
        }
        this.realtime?.publish({
          event: 'telephony.call',
          agentId: event.meta.agentId,
          payload: {
            type: event.type,
            callId: event.callId,
            leadId: event.meta.leadId,
            timestamp: event.timestamp,
            ...(event.type === 'ended'
              ? { durationSeconds: event.durationSeconds, cause: event.cause }
              : {}),
            ...(event.type === 'failed' ? { cause: event.cause } : {}),
          },
        });
        const callRecordId = event.meta.callRecordId;
        if (callRecordId && this.dialingCallRecords.has(callRecordId)) {
          const queued = this.queuedTelephonyEvents.get(callRecordId) ?? [];
          queued.push(event);
          this.queuedTelephonyEvents.set(callRecordId, queued);
          return;
        }
        void this.persistTelephonyEvent(event).catch((error: unknown) => {
          this.logTelephonyPersistenceError(error);
        });
      });
    }
  }

  onModuleDestroy(): void {
    this.telephonySubscription?.unsubscribe();
  }

  async listLeads(request: Request) {
    const user = (await this.authService.requireSession(request)).user;
    const rows = (await this.dataSource.query(
      `SELECT l.*, s.label AS status_label, s.kind AS status_kind,
        s.connected AS status_connected, s.color AS status_color,
        u.name AS assigned_name
       FROM leads l
       LEFT JOIN statuses s ON s.code = l.status_code
       LEFT JOIN users u ON u.id = l.assigned_to
       ${user.role === 'agent'
         ? `WHERE (l.assigned_to = ? OR EXISTS (
              SELECT 1 FROM callbacks cb
              WHERE cb.lead_id = l.id AND cb.completed_at IS NULL
                AND (cb.scope = 'global' OR cb.agent_id = ?)
            ))`
         : ''}
       ORDER BY COALESCE(l.callback_at, l.received_at), l.received_at DESC`,
      user.role === 'agent' ? [user.id, user.id] : [],
    )) as LeadRow[];
    return this.serializeLeads(rows);
  }

  async listStatuses(request: Request) {
    const user = (await this.authService.requireSession(request)).user;
    const rows = (await this.dataSource.query(
      `SELECT code, label, color, kind, connected, active, position
       FROM statuses ${user.role === 'admin' ? '' : 'WHERE active = 1'}
       ORDER BY position, label`,
    )) as Array<{
      code: string;
      label: string;
      color: string;
      kind: 'final' | 'retry';
      connected: number;
      active: number;
      position: number;
    }>;
    return rows.map((row) => ({
      ...row,
      connected: Boolean(row.connected),
      active: Boolean(row.active),
    }));
  }

  async getOverview(request: Request) {
    const user = (await this.authService.requireSession(request)).user;
    this.requireRole(user, 'manager', 'admin');
    const now = Date.now();
    const totals = (await this.dataSource.query(
      `SELECT COUNT(*) AS total,
        SUM(CASE WHEN assigned_to IS NULL THEN 1 ELSE 0 END) AS unassigned,
        SUM(CASE WHEN callback_at IS NOT NULL AND callback_at <= ? THEN 1 ELSE 0 END) AS callbacks_due
       FROM leads`,
      [now],
    )) as Array<{ total: number; unassigned: number | null; callbacks_due: number | null }>;
    const byStatus = await this.dataSource.query(
      `SELECT COALESCE(s.label, 'Nouveau') AS label, COUNT(*) AS total
       FROM leads l LEFT JOIN statuses s ON s.code = l.status_code
       GROUP BY l.status_code ORDER BY total DESC`,
    );
    const agents = await this.dataSource.query(
      `SELECT u.id, u.name,
        (SELECT COUNT(*) FROM leads l WHERE l.assigned_to = u.id) AS assigned,
        (SELECT COUNT(*) FROM leads l LEFT JOIN statuses s ON s.code = l.status_code
          WHERE l.assigned_to = u.id AND (l.status_code IS NULL OR s.kind = 'retry')) AS open,
        (SELECT COUNT(*) FROM calls c WHERE c.actor_id = u.id AND c.finished_at IS NOT NULL AND c.cancelled = 0) AS calls,
        (SELECT COUNT(*) FROM calls c WHERE c.actor_id = u.id AND c.finished_at IS NOT NULL AND c.cancelled = 0
          AND (c.answered_at IS NOT NULL OR c.telephony_result = 'answered')) AS connected,
        (SELECT COALESCE(SUM(c.duration_seconds), 0) FROM calls c
          WHERE c.actor_id = u.id AND c.finished_at IS NOT NULL AND c.cancelled = 0) AS durationSeconds,
        (SELECT COUNT(*) FROM calls c WHERE c.actor_id = u.id AND c.status_code = 'sale') AS sales
       FROM users u WHERE u.role = 'agent' AND u.active = 1
       ORDER BY u.name COLLATE NOCASE`,
    );
    const callRows = (await this.dataSource.query(
      `SELECT COUNT(*) AS total,
        COALESCE(SUM(duration_seconds), 0) AS durationSeconds,
        SUM(CASE WHEN answered_at IS NOT NULL OR telephony_result = 'answered' THEN 1 ELSE 0 END) AS connected
       FROM calls
       WHERE finished_at IS NOT NULL AND cancelled = 0`,
    )) as Array<{ total: number; durationSeconds: number; connected: number }>;
    return {
      total: totals[0]?.total ?? 0,
      unassigned: totals[0]?.unassigned ?? 0,
      callbacksDue: totals[0]?.callbacks_due ?? 0,
      byStatus,
      agents,
      calls: callRows[0]?.total ?? 0,
      callDurationSeconds: callRows[0]?.durationSeconds ?? 0,
      connectedCalls: callRows[0]?.connected ?? 0,
    };
  }

  async importLeads(request: Request, input: unknown) {
    const user = (await this.authService.requireSession(request, true)).user;
    this.requireRole(user, 'manager', 'admin');
    const body = this.asObject(input);
    const leads = body.leads;
    if (!Array.isArray(leads) || leads.length > 1000) {
      throw new BadRequestException('L’import doit contenir au maximum 1 000 leads.');
    }
    const agents = (await this.dataSource.query(
      `SELECT id, name FROM users WHERE role = 'agent' AND active = 1`,
    )) as Array<{ id: string; name: string }>;
    const agentIds = new Map(agents.map((agent) => [agent.name.toLowerCase(), agent.id]));
    let imported = 0;
    let duplicates = 0;
    let invalid = 0;

    await this.dataSource.transaction(async (manager) => {
      for (const rawLead of leads) {
        const lead = this.asObject(rawLead);
        const phone = this.normalizePhone(lead.phone);
        if (!phone) {
          invalid += 1;
          continue;
        }
        const existing = (await manager.query(
          'SELECT id FROM leads WHERE phone = ?',
          [phone],
        )) as Array<{ id: string }>;
        if (existing.length) {
          duplicates += 1;
          continue;
        }

        const id = randomUUID();
        const now = Date.now();
        const receivedAt = this.receivedAt(lead.receivedAt, now);
        const assignedTo =
          agentIds.get(this.cleanText(lead.agentName, 100).toLowerCase()) ?? null;
        const data =
          lead.data && typeof lead.data === 'object' && !Array.isArray(lead.data)
            ? lead.data
            : {};
        await manager.query(
          `INSERT INTO leads
            (id, name, phone, email, assigned_to, received_at, data_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            this.cleanText(lead.name, 200),
            phone,
            this.cleanText(lead.email, 254),
            assignedTo,
            receivedAt,
            JSON.stringify(data),
            now,
            now,
          ],
        );
        if (assignedTo) {
          await manager.query(
            `INSERT INTO assignment_history
              (id, lead_id, actor_id, from_user_id, to_user_id, created_at)
             VALUES (?, ?, ?, NULL, ?, ?)`,
            [randomUUID(), id, user.id, assignedTo, now],
          );
        }
        await this.audit(manager, user.id, 'lead.import', 'lead', id);
        imported += 1;
      }
    });

    return { imported, duplicates, invalid };
  }

  async assignLead(request: Request, id: string, input: unknown) {
    const user = (await this.authService.requireSession(request, true)).user;
    this.requireRole(user, 'manager', 'admin');
    const body = this.asObject(input);
    const lead = await this.getLead(id);
    const agentId =
      typeof body.agentId === 'string' && body.agentId.trim()
        ? body.agentId.trim()
        : null;
    if (agentId) {
      const agents = (await this.dataSource.query(
        `SELECT id FROM users WHERE id = ? AND role = 'agent' AND active = 1`,
        [agentId],
      )) as Array<{ id: string }>;
      if (!agents.length) throw new BadRequestException('Choisissez un compte agent actif.');
    }
    await this.dataSource.transaction(async (manager) => {
      await manager.query(
        'UPDATE leads SET assigned_to = ?, updated_at = ? WHERE id = ?',
        [agentId, Date.now(), id],
      );
      await this.audit(manager, user.id, 'lead.assign', 'lead', id, {
        from: lead.assigned_to,
        to: agentId,
      });
      await manager.query(
        `INSERT INTO assignment_history
          (id, lead_id, actor_id, from_user_id, to_user_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [randomUUID(), id, user.id, lead.assigned_to, agentId, Date.now()],
      );
    });
    return { ok: true };
  }

  async distribute(request: Request) {
    const user = (await this.authService.requireSession(request, true)).user;
    this.requireRole(user, 'manager', 'admin');
    const agentRows = (await this.dataSource.query(
      `SELECT id FROM users WHERE role = 'agent' AND active = 1 ORDER BY name COLLATE NOCASE`,
    )) as Array<{ id: string }>;
    const agents = agentRows.map((agent) => agent.id);
    if (!agents.length) {
      throw new BadRequestException('Créez au moins un compte agent actif avant la répartition.');
    }

    let assigned = 0;
    await this.dataSource.transaction(async (manager) => {
      const loads = new Map<string, number>();
      for (const agentId of agents) {
        const rows = (await manager.query(
          `SELECT COUNT(*) AS count FROM leads l
           LEFT JOIN statuses s ON s.code = l.status_code
           WHERE l.assigned_to = ? AND (l.status_code IS NULL OR s.kind = 'retry')`,
          [agentId],
        )) as Array<{ count: number }>;
        loads.set(agentId, Number(rows[0]?.count ?? 0));
      }
      const leads = (await manager.query(
        `SELECT l.id, l.assigned_to FROM leads l
         LEFT JOIN statuses s ON s.code = l.status_code
         WHERE l.assigned_to IS NULL AND (l.status_code IS NULL OR s.kind = 'retry')
         ORDER BY l.received_at, l.id`,
      )) as Array<{ id: string; assigned_to: string | null }>;

      for (const lead of leads) {
        const agentId = [...loads.entries()]
          .sort(
            (left, right) =>
              left[1] - right[1] ||
              agents.indexOf(left[0]) - agents.indexOf(right[0]),
          )[0][0];
        await manager.query(
          'UPDATE leads SET assigned_to = ?, updated_at = ? WHERE id = ? AND assigned_to IS NULL',
          [agentId, Date.now(), lead.id],
        );
        await manager.query(
          `INSERT INTO assignment_history
            (id, lead_id, actor_id, from_user_id, to_user_id, created_at)
           VALUES (?, ?, ?, NULL, ?, ?)`,
          [randomUUID(), lead.id, user.id, agentId, Date.now()],
        );
        await this.audit(manager, user.id, 'lead.assign', 'lead', lead.id, {
          to: agentId,
          method: 'auto',
        });
        loads.set(agentId, (loads.get(agentId) ?? 0) + 1);
        assigned += 1;
      }
    });
    return { assigned };
  }

  async startCall(request: Request, leadId: string) {
    const user = (await this.authService.requireSession(request, true)).user;
    const lead = await this.getLeadForUser(leadId, user);
    if (lead.status_code && lead.status_kind === 'final') {
      throw new ConflictException('Ce lead est clôturé et ne peut plus être appelé.');
    }
    if (this.telephonyProvider && this.agentStateService) {
      const state = await this.agentStateService.getCurrentState(user.id);
      if (state.state !== 'AVAILABLE') {
        throw new ConflictException('Passez à l’état Disponible avant de lancer un appel.');
      }
    }
    const id = randomUUID();
    const startedAt = Date.now();
    try {
      await this.dataSource.transaction(async (manager) => {
        const openCall = (await manager.query(
          'SELECT id FROM calls WHERE lead_id = ? AND finished_at IS NULL',
          [leadId],
        )) as Array<{ id: string }>;
        if (openCall.length) {
          throw new ConflictException('Un appel est déjà en cours pour ce lead.');
        }
        await manager.query(
          'INSERT INTO calls (id, lead_id, actor_id, started_at) VALUES (?, ?, ?, ?)',
          [id, leadId, user.id, startedAt],
        );
        await this.audit(manager, user.id, 'call.start', 'call', id, {
          leadId,
        });
      });
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes('one_open_call_per_lead')
      ) {
        throw new ConflictException('Un appel est déjà en cours pour ce lead.');
      }
      throw error;
    }
    if (!this.telephonyProvider) return { id, startedAt };
    this.dialingCallRecords.add(id);
    try {
      await this.agentStateService?.transitionSystem(user.id, 'DIALING');
      const telephony = await this.telephonyProvider.dial('', lead.phone, {
        agentId: user.id,
        leadId,
        callRecordId: id,
      });
      await this.dataSource.query(
        'UPDATE calls SET telephony_provider = ?, telephony_call_id = ? WHERE id = ?',
        [telephony.provider, telephony.callId, id],
      );
      this.dialingCallRecords.delete(id);
      const queuedEvents = this.queuedTelephonyEvents.get(id) ?? [];
      this.queuedTelephonyEvents.delete(id);
      for (const event of queuedEvents) {
        try {
          await this.persistTelephonyEvent(event);
        } catch (error) {
          this.logTelephonyPersistenceError(error);
        }
      }
      return { id, startedAt, telephony };
    } catch (error) {
      this.dialingCallRecords.delete(id);
      this.queuedTelephonyEvents.delete(id);
      if (this.agentStateService) {
        try {
          const state = await this.agentStateService.getCurrentState(user.id);
          if (state.state === 'DIALING') {
            await this.agentStateService.transitionSystem(user.id, 'WRAP_UP');
            this.agentStateService.scheduleWrapUp(user.id);
          }
        } catch (stateError) {
          this.logTelephonyPersistenceError(stateError);
        }
      }
      try {
        await this.dataSource.query(
          'UPDATE calls SET finished_at = ?, cancelled = 1 WHERE id = ? AND finished_at IS NULL',
          [Date.now(), id],
        );
      } catch (cleanupError) {
        this.logger.error(
          'Unable to close a call after the telephony provider failed.',
          cleanupError instanceof Error ? cleanupError.stack : undefined,
        );
      }
      throw error;
    }
  }

  async listCallbacksToday(request: Request) {
    const user = (await this.authService.requireSession(request)).user;
    const now = new Date();
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfTomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
    const rows = (await this.dataSource.query(
      `SELECT c.id, c.lead_id AS leadId, c.agent_id AS agentId, c.scope,
        c.scheduled_at AS scheduledAt, l.name, l.phone
       FROM callbacks c JOIN leads l ON l.id = c.lead_id
       WHERE c.completed_at IS NULL AND c.scheduled_at < ?
         AND (c.scope = 'global' OR c.agent_id = ?)
       ORDER BY c.scheduled_at, l.name COLLATE NOCASE`,
      [startOfTomorrow, user.id],
    )) as Array<{
      id: string;
      leadId: string;
      agentId: string | null;
      scope: 'personal' | 'global';
      scheduledAt: number;
      name: string;
      phone: string;
    }>;
    return rows.map((row) => ({
      ...row,
      dueToday: row.scheduledAt >= startOfDay,
    }));
  }

  async cancelCallback(request: Request, callbackId: string) {
    const user = (await this.authService.requireSession(request, true)).user;
    const rows = (await this.dataSource.query(
      `SELECT id, lead_id, agent_id, scope, scheduled_at, completed_at
       FROM callbacks WHERE id = ?`,
      [callbackId],
    )) as Array<{
      id: string;
      lead_id: string;
      agent_id: string | null;
      scope: 'personal' | 'global';
      scheduled_at: number;
      completed_at: number | null;
    }>;
    const callback = rows[0];
    if (!callback) throw new NotFoundException('Rappel introuvable.');
    if (callback.completed_at) throw new ConflictException('Ce rappel est déjà terminé.');
    if (callback.scope === 'personal' && callback.agent_id !== user.id) {
      throw new ForbiddenException('Seul le propriétaire peut annuler ce rappel.');
    }
    if (callback.scope === 'global' && user.role === 'agent') {
      throw new ForbiddenException('Seul un responsable peut annuler un rappel partagé.');
    }

    const now = Date.now();
    await this.dataSource.transaction(async (manager) => {
      await manager.query(
        'UPDATE callbacks SET completed_at = ? WHERE id = ? AND completed_at IS NULL',
        [now, callbackId],
      );
      const nextCallbacks = (await manager.query(
        `SELECT scheduled_at FROM callbacks
         WHERE lead_id = ? AND completed_at IS NULL
           AND (scope = 'global' OR agent_id = ?)
         ORDER BY scheduled_at LIMIT 1`,
        [callback.lead_id, user.id],
      )) as Array<{ scheduled_at: number }>;
      await manager.query(
        'UPDATE leads SET callback_at = ?, updated_at = ? WHERE id = ?',
        [nextCallbacks[0]?.scheduled_at ?? null, now, callback.lead_id],
      );
      await this.audit(manager, user.id, 'callback.cancel', 'callback', callbackId, {
        leadId: callback.lead_id,
      });
    });
    return { ok: true };
  }

  async scheduleCallback(request: Request, leadId: string, input: unknown) {
    const user = (await this.authService.requireSession(request, true)).user;
    await this.getLeadForUser(leadId, user);
    const body = this.asObject(input);
    const scheduledAt = this.callbackAt(body.scheduledAt);
    const scope = body.scope;
    if (!scheduledAt || scheduledAt <= Date.now()) {
      throw new BadRequestException('Choisissez une date de rappel située dans le futur.');
    }
    if (scope !== 'personal' && scope !== 'global') {
      throw new BadRequestException('Choisissez un rappel personnel ou partagé.');
    }

    const id = randomUUID();
    const agentId = scope === 'personal' ? user.id : null;
    const createdAt = Date.now();
    await this.dataSource.transaction(async (manager) => {
      await manager.query(
        `INSERT INTO callbacks
          (id, lead_id, agent_id, scope, scheduled_at, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id, leadId, agentId, scope, scheduledAt, user.id, createdAt],
      );
      await manager.query(
        'UPDATE leads SET callback_at = ?, updated_at = ? WHERE id = ?',
        [scheduledAt, createdAt, leadId],
      );
      await this.audit(manager, user.id, 'callback.create', 'callback', id, {
        leadId,
        scope,
        scheduledAt,
      });
    });
    return { id, leadId, agentId, scope, scheduledAt, createdAt };
  }

  async finishCall(request: Request, leadId: string, callId: string, input: unknown) {
    const user = (await this.authService.requireSession(request, true)).user;
    await this.getLeadForUser(leadId, user);
    const body = this.asObject(input);
    const statusCode = this.cleanText(body.statusCode, 40)
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '');
    const statuses = (await this.dataSource.query(
      'SELECT code, kind FROM statuses WHERE code = ? AND active = 1',
      [statusCode],
    )) as Array<{ code: string; kind: 'final' | 'retry' }>;
    const status = statuses[0];
    if (!status) throw new BadRequestException('Choisissez un statut actif.');

    const callbackAt = this.callbackAt(body.callbackAt);
    if (status.kind === 'retry' && (!callbackAt || callbackAt <= Date.now())) {
      throw new BadRequestException('Choisissez une date de rappel située dans le futur.');
    }
    const substatus = this.cleanText(body.substatus, 100);
    const comment = this.cleanText(body.comment, 2000);
    let telephonyCall = false;

    await this.dataSource.transaction(async (manager) => {
      const rows = (await manager.query(
        `SELECT id, actor_id, finished_at, telephony_provider
         FROM calls WHERE id = ? AND lead_id = ?`,
        [callId, leadId],
      )) as Array<{
        id: string;
        actor_id: string;
        finished_at: number | null;
        telephony_provider: string;
      }>;
      const call = rows[0];
      if (!call) throw new NotFoundException('Appel introuvable.');
      if (call.actor_id !== user.id) {
        throw new ForbiddenException('Seul le membre ayant démarré cet appel peut le clôturer.');
      }
      if (call.finished_at) throw new ConflictException('Cet appel a déjà été clôturé.');
      telephonyCall = call.telephony_provider !== 'none';

      const now = Date.now();
      await manager.query(
        `UPDATE calls SET finished_at = ?, status_code = ?, substatus = ?, comment = ?
         WHERE id = ? AND finished_at IS NULL`,
        [now, statusCode, substatus, comment, callId],
      );
      await manager.query(
        'UPDATE leads SET status_code = ?, callback_at = ?, updated_at = ? WHERE id = ?',
        [statusCode, status.kind === 'retry' ? callbackAt : null, now, leadId],
      );
      await manager.query(
        `UPDATE callbacks SET completed_at = ?
         WHERE lead_id = ? AND completed_at IS NULL
           AND (scope = 'global' OR agent_id = ?)`,
        [now, leadId, user.id],
      );
      if (status.kind === 'retry' && callbackAt) {
        const scope = body.callbackScope === 'global' ? 'global' : 'personal';
        await manager.query(
          `INSERT INTO callbacks
            (id, lead_id, agent_id, scope, scheduled_at, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            randomUUID(),
            leadId,
            scope === 'personal' ? user.id : null,
            scope,
            callbackAt,
            user.id,
            now,
          ],
        );
      }
      await this.audit(manager, user.id, 'call.finish', 'call', callId, {
        leadId,
        statusCode,
      });
    });
    if (telephonyCall && this.agentStateService) {
      await this.agentStateService.transitionSystem(user.id, 'WRAP_UP');
      this.agentStateService.scheduleWrapUp(user.id);
    }
    return { ok: true };
  }

  async cancelCall(request: Request, leadId: string, callId: string) {
    const user = (await this.authService.requireSession(request, true)).user;
    await this.getLeadForUser(leadId, user);
    const rows = (await this.dataSource.query(
      `SELECT actor_id, finished_at, telephony_call_id, ended_at
       FROM calls WHERE id = ? AND lead_id = ?`,
      [callId, leadId],
    )) as Array<{
      actor_id: string;
      finished_at: number | null;
      telephony_call_id: string | null;
      ended_at: number | null;
    }>;
    const call = rows[0];
    if (!call) throw new NotFoundException('Appel introuvable.');
    if (call.actor_id !== user.id) {
      throw new ForbiddenException('Seul le membre ayant démarré cet appel peut l’interrompre.');
    }
    if (call.finished_at) throw new ConflictException('Cet appel est déjà clôturé.');
    if (
      call.telephony_call_id &&
      !call.ended_at &&
      this.telephonyProvider &&
      this.telephonyProvider.name !== 'uri'
    ) {
      await this.telephonyProvider.hangup(call.telephony_call_id);
    }

    let telephonyCall = false;
    await this.dataSource.transaction(async (manager) => {
      const rows = (await manager.query(
        `SELECT id, actor_id, finished_at, telephony_provider, telephony_call_id, ended_at
         FROM calls WHERE id = ? AND lead_id = ?`,
        [callId, leadId],
      )) as Array<{
        id: string;
        actor_id: string;
        finished_at: number | null;
        telephony_provider: string;
        telephony_call_id: string | null;
        ended_at: number | null;
      }>;
      const call = rows[0];
      if (!call) throw new NotFoundException('Appel introuvable.');
      if (call.actor_id !== user.id) {
        throw new ForbiddenException('Seul le membre ayant démarré cet appel peut l’interrompre.');
      }
      if (call.finished_at) throw new ConflictException('Cet appel est déjà clôturé.');
      telephonyCall = call.telephony_provider !== 'none';
      await manager.query(
        'UPDATE calls SET finished_at = ?, cancelled = 1 WHERE id = ? AND finished_at IS NULL',
        [Date.now(), callId],
      );
      await this.audit(manager, user.id, 'call.cancel', 'call', callId, {
        leadId,
      });
    });
    if (telephonyCall && this.agentStateService) {
      await this.agentStateService.transitionSystem(user.id, 'WRAP_UP');
      this.agentStateService.scheduleWrapUp(user.id);
    }
    return { ok: true };
  }

  async confirmTelephonyAnswered(request: Request, leadId: string, callId: string) {
    const user = (await this.authService.requireSession(request, true)).user;
    await this.getLeadForUser(leadId, user);
    if (!this.telephonyProvider?.confirmAnswered) {
      throw new ConflictException('La confirmation manuelle n’est pas disponible pour ce provider.');
    }
    const call = await this.getOwnedTelephonyCall(leadId, callId, user.id);
    if (call.answered_at) throw new ConflictException('Cet appel est déjà confirmé comme décroché.');
    const telephonyCallId = call.telephony_call_id;
    if (!telephonyCallId) throw new ConflictException('Aucun identifiant téléphonique n’est associé à cet appel.');
    this.telephonyProvider.confirmAnswered(telephonyCallId);
    await this.agentStateService?.transitionSystem(user.id, 'IN_CALL');
    return { ok: true };
  }

  async confirmTelephonyEnded(request: Request, leadId: string, callId: string) {
    const user = (await this.authService.requireSession(request, true)).user;
    await this.getLeadForUser(leadId, user);
    if (!this.telephonyProvider?.confirmEnded) {
      throw new ConflictException('La confirmation manuelle n’est pas disponible pour ce provider.');
    }
    const call = await this.getOwnedTelephonyCall(leadId, callId, user.id);
    if (call.ended_at) throw new ConflictException('Cet appel est déjà confirmé comme terminé.');
    const durationSeconds = call.answered_at
      ? Math.max(0, Math.floor((Date.now() - call.answered_at) / 1000))
      : 0;
    const telephonyCallId = call.telephony_call_id;
    if (!telephonyCallId) throw new ConflictException('Aucun identifiant téléphonique n’est associé à cet appel.');
    this.telephonyProvider.confirmEnded(telephonyCallId, 'agent_hangup', durationSeconds);
    await this.agentStateService?.transitionSystem(user.id, 'WRAP_UP');
    this.agentStateService?.scheduleWrapUp(user.id);
    return { ok: true };
  }

  private async getOwnedTelephonyCall(leadId: string, callId: string, agentId: string) {
    const rows = (await this.dataSource.query(
      `SELECT actor_id, finished_at, telephony_call_id, answered_at, ended_at
       FROM calls WHERE id = ? AND lead_id = ?`,
      [callId, leadId],
    )) as Array<{
      actor_id: string;
      finished_at: number | null;
      telephony_call_id: string | null;
      answered_at: number | null;
      ended_at: number | null;
    }>;
    const call = rows[0];
    if (!call) throw new NotFoundException('Appel introuvable.');
    if (call.actor_id !== agentId) {
      throw new ForbiddenException('Seul le membre ayant démarré cet appel peut le confirmer.');
    }
    if (call.finished_at) throw new ConflictException('Cet appel est déjà clôturé.');
    if (!call.telephony_call_id) {
      throw new ConflictException('Aucun identifiant téléphonique n’est associé à cet appel.');
    }
    return call;
  }

  async hangupCall(request: Request, leadId: string, callId: string) {
    const user = (await this.authService.requireSession(request, true)).user;
    await this.getLeadForUser(leadId, user);
    if (!this.telephonyProvider) {
      throw new ConflictException('Aucun provider téléphonique n’est configuré.');
    }
    const rows = (await this.dataSource.query(
      `SELECT actor_id, finished_at, telephony_call_id, ended_at
       FROM calls WHERE id = ? AND lead_id = ?`,
      [callId, leadId],
    )) as Array<{
      actor_id: string;
      finished_at: number | null;
      telephony_call_id: string | null;
      ended_at: number | null;
    }>;
    const call = rows[0];
    if (!call) throw new NotFoundException('Appel introuvable.');
    if (call.actor_id !== user.id) {
      throw new ForbiddenException('Seul le membre ayant démarré cet appel peut le raccrocher.');
    }
    if (call.finished_at) throw new ConflictException('Cet appel est déjà clôturé.');
    if (call.ended_at) throw new ConflictException('L’appel téléphonique est déjà terminé.');
    if (!call.telephony_call_id) {
      throw new ConflictException('Aucun identifiant téléphonique n’est associé à cet appel.');
    }
    await this.telephonyProvider.hangup(call.telephony_call_id);
    return { ok: true };
  }

  async addNote(request: Request, leadId: string, input: unknown) {
    const user = (await this.authService.requireSession(request, true)).user;
    await this.getLeadForUser(leadId, user);
    const body = this.asObject(input);
    const note = this.cleanText(body.body, 2000);
    if (!note) throw new BadRequestException('La note ne peut pas être vide.');
    const id = randomUUID();
    const createdAt = Date.now();
    await this.dataSource.transaction(async (manager) => {
      await manager.query(
        'INSERT INTO notes (id, lead_id, actor_id, body, created_at) VALUES (?, ?, ?, ?, ?)',
        [id, leadId, user.id, note, createdAt],
      );
      await this.audit(manager, user.id, 'note.create', 'note', id, { leadId });
    });
    return { id, createdAt, actorName: user.name, body: note };
  }

  async updateLeadStatus(request: Request, leadId: string, input: unknown) {
    const user = (await this.authService.requireSession(request, true)).user;
    await this.getLeadForUser(leadId, user);
    const body = this.asObject(input);
    const statusCode = this.cleanText(body.statusCode, 40)
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '');
    const statuses = (await this.dataSource.query(
      'SELECT code, kind FROM statuses WHERE code = ? AND active = 1',
      [statusCode],
    )) as Array<{ code: string; kind: 'final' | 'retry' }>;
    const status = statuses[0];
    if (!status) throw new BadRequestException('Choisissez un statut actif.');

    const callbackAt = status.kind === 'retry'
      ? this.callbackAt(body.callbackAt)
      : null;
    if (status.kind === 'retry' && (!callbackAt || callbackAt <= Date.now())) {
      throw new BadRequestException('Choisissez une date de rappel située dans le futur.');
    }

    const now = Date.now();
    await this.dataSource.transaction(async (manager) => {
      await manager.query(
        'UPDATE leads SET status_code = ?, callback_at = ?, updated_at = ? WHERE id = ?',
        [statusCode, callbackAt, now, leadId],
      );
      await manager.query(
        `UPDATE callbacks SET completed_at = ?
         WHERE lead_id = ? AND completed_at IS NULL
           AND (scope = 'global' OR agent_id = ?)`,
        [now, leadId, user.id],
      );
      if (status.kind === 'retry' && callbackAt) {
        await manager.query(
          `INSERT INTO callbacks
            (id, lead_id, agent_id, scope, scheduled_at, created_by, created_at)
           VALUES (?, ?, ?, 'personal', ?, ?, ?)`,
          [randomUUID(), leadId, user.id, callbackAt, user.id, now],
        );
      }
      await this.audit(manager, user.id, 'lead.status.update', 'lead', leadId, {
        statusCode,
        callbackAt,
      });
    });
    return { ok: true, statusCode, callbackAt };
  }

  async updateLead(request: Request, leadId: string, input: unknown) {
    const user = (await this.authService.requireSession(request, true)).user;
    const lead = await this.getLeadForUser(leadId, user);
    const body = this.asObject(input);
    const name = body.name === undefined ? lead.name : this.cleanText(body.name, 200);
    const email = body.email === undefined ? lead.email : this.cleanText(body.email, 254);
    const phone = body.phone === undefined ? lead.phone : this.normalizePhone(body.phone);
    if (!name || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) || !phone) {
      throw new BadRequestException('Vérifiez le nom, l’adresse e-mail et le numéro.');
    }

    const extraData = body.data === undefined ? {} : this.asObject(body.data);
    if (Object.keys(extraData).length > 40) {
      throw new BadRequestException('Le nombre de champs personnalisés est trop élevé.');
    }
    const existing = (await this.dataSource.query(
      'SELECT id FROM leads WHERE phone = ? AND id != ?',
      [phone, leadId],
    )) as Array<{ id: string }>;
    if (existing.length) throw new ConflictException('Ce numéro est déjà associé à un autre lead.');

    let currentData: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(lead.data_json || '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        currentData = parsed as Record<string, unknown>;
      }
    } catch {
      currentData = {};
    }
    const data = { ...currentData, ...extraData };
    const now = Date.now();
    await this.dataSource.transaction(async (manager) => {
      await manager.query(
        'UPDATE leads SET name = ?, phone = ?, email = ?, data_json = ?, updated_at = ? WHERE id = ?',
        [name, phone, email, JSON.stringify(data), now, leadId],
      );
      await this.audit(manager, user.id, 'lead.update', 'lead', leadId, {
        changed: Object.keys(body),
      });
    });
    return { ok: true };
  }

  private async serializeLeads(rows: LeadRow[]) {
    if (!rows.length) return [];
    const placeholders = rows.map(() => '?').join(', ');
    const ids = rows.map((row) => row.id);
    const calls = (await this.dataSource.query(
      `SELECT c.id, c.lead_id, c.actor_id, u.name AS actor_name,
        c.started_at, c.finished_at, c.status_code, c.substatus, c.comment, c.cancelled,
        c.telephony_provider, c.telephony_call_id, c.telephony_result,
        c.ringing_at, c.answered_at, c.ended_at, c.duration_seconds,
        s.label AS status_label, s.color AS status_color, s.connected AS status_connected
       FROM calls c JOIN users u ON u.id = c.actor_id
       LEFT JOIN statuses s ON s.code = c.status_code
       WHERE c.lead_id IN (${placeholders}) ORDER BY c.started_at DESC`,
      ids,
    )) as CallRow[];
    const notes = (await this.dataSource.query(
      `SELECT n.id, n.lead_id, n.body, n.created_at, u.name AS actor_name
       FROM notes n JOIN users u ON u.id = n.actor_id
       WHERE n.lead_id IN (${placeholders}) ORDER BY n.created_at DESC`,
      ids,
    )) as NoteRow[];
    const callsByLead = new Map<string, CallRow[]>();
    const notesByLead = new Map<string, NoteRow[]>();
    for (const call of calls) {
      const group = callsByLead.get(call.lead_id) ?? [];
      group.push(call);
      callsByLead.set(call.lead_id, group);
    }
    for (const note of notes) {
      const group = notesByLead.get(note.lead_id) ?? [];
      group.push(note);
      notesByLead.set(note.lead_id, group);
    }

    return rows.map((row) => {
      let data: Record<string, unknown> = {};
      try {
        const parsed: unknown = JSON.parse(row.data_json || '{}');
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          data = parsed as Record<string, unknown>;
        }
      } catch {
        data = {};
      }
      return {
        id: row.id,
        name: row.name,
        phone: row.phone,
        email: row.email,
        statusCode: row.status_code ?? '',
        statusLabel: row.status_label ?? '',
        statusKind: row.status_kind ?? '',
        statusConnected: Boolean(row.status_connected),
        statusColor: row.status_color ?? '',
        callbackAt: row.callback_at ?? 0,
        assignedTo: row.assigned_to ?? '',
        agentName: row.assigned_name ?? '',
        receivedAt: row.received_at,
        updatedAt: row.updated_at,
        data,
        calls: (callsByLead.get(row.id) ?? []).map((call) => ({
          id: call.id,
          actorId: call.actor_id,
          startedAt: call.started_at,
          finishedAt: call.finished_at ?? 0,
          cancelled: Boolean(call.cancelled),
          statusCode: call.status_code ?? '',
          statusLabel:
            call.status_label ?? (call.finished_at ? 'Appel interrompu' : 'Appel en cours'),
          color: call.status_color ?? '',
          connected: Boolean(call.status_connected),
          substatus: call.substatus,
          comment: call.comment,
          actorName: call.actor_name,
          provider: call.telephony_provider,
          providerCallId: call.telephony_call_id ?? '',
          technicalResult: call.telephony_result ?? '',
          ringingAt: call.ringing_at ?? 0,
          answeredAt: call.answered_at ?? 0,
          endedAt: call.ended_at ?? 0,
          durationSeconds: call.duration_seconds,
        })),
        notes: (notesByLead.get(row.id) ?? []).map((note) => ({
          id: note.id,
          body: note.body,
          createdAt: note.created_at,
          actorName: note.actor_name,
        })),
      };
    });
  }

  private async persistTelephonyEvent(event: TelephonyCallEvent): Promise<void> {
    const callRecordId = event.meta.callRecordId;
    if (!callRecordId) return;
    const parsedTimestamp = Date.parse(event.timestamp);
    const timestamp = Number.isFinite(parsedTimestamp) ? parsedTimestamp : Date.now();

    switch (event.type) {
      case 'ringing':
        await this.dataSource.query(
          `UPDATE calls SET telephony_result = 'ringing', ringing_at = ?
           WHERE id = ? AND telephony_call_id = ?`,
          [timestamp, callRecordId, event.callId],
        );
        break;
      case 'answered':
        await this.dataSource.query(
          `UPDATE calls SET telephony_result = 'answered', answered_at = ?
           WHERE id = ? AND telephony_call_id = ?`,
          [timestamp, callRecordId, event.callId],
        );
        break;
      case 'ended':
        await this.dataSource.query(
          `UPDATE calls SET telephony_result = ?, ended_at = ?, duration_seconds = ?
           WHERE id = ? AND telephony_call_id = ?`,
          [
            event.cause ?? 'ended',
            timestamp,
            event.durationSeconds ?? 0,
            callRecordId,
            event.callId,
          ],
        );
        break;
      case 'failed':
        await this.dataSource.query(
          `UPDATE calls SET telephony_result = ?, ended_at = ?
           WHERE id = ? AND telephony_call_id = ?`,
          [`failed:${event.cause ?? 'unknown'}`, timestamp, callRecordId, event.callId],
        );
        break;
    }
  }

  private logTelephonyPersistenceError(error: unknown): void {
    this.logger.error(
      'Unable to persist a telephony event.',
      error instanceof Error ? error.stack : undefined,
    );
  }

  private async getLeadForUser(id: string, user: SafeUser): Promise<LeadRow> {
    const lead = await this.getLead(id);
    if (user.role === 'agent' && lead.assigned_to !== user.id) {
      const callbacks = (await this.dataSource.query(
        `SELECT id FROM callbacks
         WHERE lead_id = ? AND completed_at IS NULL
           AND (scope = 'global' OR agent_id = ?) LIMIT 1`,
        [id, user.id],
      )) as Array<{ id: string }>;
      if (!callbacks.length) throw new NotFoundException('Lead introuvable.');
    }
    return lead;
  }

  private async getLead(id: string): Promise<LeadRow> {
    const rows = (await this.dataSource.query(
      `SELECT l.*, s.label AS status_label, s.kind AS status_kind,
        s.connected AS status_connected, s.color AS status_color,
        u.name AS assigned_name
       FROM leads l
       LEFT JOIN statuses s ON s.code = l.status_code
       LEFT JOIN users u ON u.id = l.assigned_to
       WHERE l.id = ?`,
      [id],
    )) as LeadRow[];
    if (!rows.length) throw new NotFoundException('Lead introuvable.');
    return rows[0];
  }

  private requireRole(user: SafeUser, ...roles: SafeUser['role'][]): void {
    if (!roles.includes(user.role)) {
      throw new ForbiddenException('Action non autorisée pour ce rôle.');
    }
  }

  private async audit(
    manager: EntityManager,
    actorId: string,
    action: string,
    entityType: string,
    entityId: string,
    details: Record<string, unknown> = {},
  ): Promise<void> {
    await manager.query(
      `INSERT INTO audit_log
        (id, actor_id, action, entity_type, entity_id, details_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        randomUUID(),
        actorId,
        action,
        entityType,
        entityId,
        JSON.stringify(details),
        Date.now(),
      ],
    );
  }

  private asObject(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new BadRequestException('Le corps de la requête doit être un objet.');
    }
    return value as Record<string, unknown>;
  }

  private cleanText(value: unknown, maxLength: number): string {
    return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
  }

  private normalizePhone(value: unknown): string {
    let digits = typeof value === 'string' ? value.replace(/\D/g, '') : '';
    if (digits.startsWith('00')) digits = digits.slice(2);
    else if (digits.startsWith('0')) digits = `32${digits.slice(1)}`;
    if (digits.length < 6 || digits.length > 15) return '';
    return `+${digits}`;
  }

  private receivedAt(value: unknown, fallback: number): number {
    if (typeof value !== 'string' && typeof value !== 'number') return fallback;
    const parsed = typeof value === 'number' ? value : Date.parse(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  }

  private callbackAt(value: unknown): number | null {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new BadRequestException('Date de rappel invalide.');
    }
    return value;
  }
}
