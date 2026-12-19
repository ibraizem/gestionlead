import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { DataSource } from 'typeorm';
import { AuthService, SafeUser } from '../auth/auth.service.js';
import { AgentRealtimeService } from './agent-realtime.service.js';

export type AgentState =
  | 'OFFLINE'
  | 'AVAILABLE'
  | 'DIALING'
  | 'RINGING'
  | 'IN_CALL'
  | 'WRAP_UP'
  | 'PAUSE';

interface AgentStateRow {
  agent_id: string;
  name: string;
  state: AgentState | null;
  reason: string | null;
  created_at: number;
}

export interface SerializedAgentState {
  agentId: string;
  agentName: string;
  state: AgentState;
  reason: string;
  changedAt: number;
}

const USER_STATES = new Set<AgentState>(['OFFLINE', 'AVAILABLE', 'PAUSE']);

@Injectable()
export class AgentStateService implements OnModuleDestroy {
  private readonly logger = new Logger(AgentStateService.name);
  private readonly wrapUpTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly dataSource: DataSource,
    private readonly authService: AuthService,
    private readonly realtime: AgentRealtimeService,
  ) {}

  onModuleDestroy(): void {
    for (const timer of this.wrapUpTimers.values()) clearTimeout(timer);
    this.wrapUpTimers.clear();
  }

  async getMyState(request: Request) {
    const { user } = await this.authService.requireSession(request);
    this.requireAgent(user);
    const state = await this.readState(user.id);
    return this.serializeState(user.id, user.name, state);
  }

  async listStates(request: Request) {
    const { user } = await this.authService.requireSession(request);
    if (user.role === 'agent') {
      throw new ForbiddenException('Cette action est réservée au responsable.');
    }
    const rows = (await this.dataSource.query(
      `SELECT agent_id, name, state, reason, created_at FROM (
         SELECT u.id AS agent_id, u.name, l.state, l.reason, l.created_at,
           ROW_NUMBER() OVER (
             PARTITION BY u.id ORDER BY l.created_at DESC, l.rowid DESC
           ) AS position
         FROM users u
         LEFT JOIN agent_state_logs l ON l.agent_id = u.id
         WHERE u.role = 'agent' AND u.active = 1
       ) WHERE position = 1 ORDER BY name COLLATE NOCASE`,
    )) as AgentStateRow[];
    return rows.map((row) =>
      this.serializeState(row.agent_id, row.name, row.state ? row : null),
    );
  }

  async setMyState(request: Request, input: unknown) {
    const { user } = await this.authService.requireSession(request, true);
    this.requireAgent(user);
    const body = this.asObject(input);
    const requestedState = body.state;
    if (
      typeof requestedState !== 'string' ||
      !USER_STATES.has(requestedState as AgentState)
    ) {
      throw new BadRequestException('Choisissez un état agent autorisé.');
    }
    const state = requestedState as AgentState;
    const reason =
      typeof body.reason === 'string' ? body.reason.trim().slice(0, 120) : '';
    if (state === 'PAUSE' && !reason) {
      throw new BadRequestException('Indiquez le motif de la pause.');
    }

    return this.persistTransition(user.id, user.name, state, reason);
  }

  async getCurrentState(agentId: string): Promise<SerializedAgentState> {
    const users = (await this.dataSource.query(
      'SELECT id, name FROM users WHERE id = ? AND role = \'agent\' AND active = 1',
      [agentId],
    )) as Array<{ id: string; name: string }>;
    const user = users[0];
    if (!user) throw new NotFoundException('Agent introuvable.');
    return this.serializeState(user.id, user.name, await this.readState(user.id));
  }

  async transitionSystem(
    agentId: string,
    state: AgentState,
    reason = '',
  ): Promise<SerializedAgentState> {
    const users = (await this.dataSource.query(
      'SELECT id, name FROM users WHERE id = ? AND role = \'agent\' AND active = 1',
      [agentId],
    )) as Array<{ id: string; name: string }>;
    const user = users[0];
    if (!user) throw new NotFoundException('Agent introuvable.');
    return this.persistTransition(agentId, user.name, state, reason);
  }

  scheduleWrapUp(agentId: string, delayMs = 30_000): void {
    const current = this.wrapUpTimers.get(agentId);
    if (current) clearTimeout(current);
    const timer = setTimeout(() => {
      this.wrapUpTimers.delete(agentId);
      void this.advanceFromWrapUp(agentId).catch((error: unknown) => {
        this.logTransitionError(error);
      });
    }, delayMs);
    this.wrapUpTimers.set(agentId, timer);
  }

  private async advanceFromWrapUp(agentId: string): Promise<void> {
    const current = await this.getCurrentState(agentId);
    if (current.state !== 'WRAP_UP') return;
    await this.persistTransition(agentId, current.agentName, 'AVAILABLE', '', 'WRAP_UP');
  }

  private async persistTransition(
    agentId: string,
    agentName: string,
    state: AgentState,
    reason: string,
    expectedState?: AgentState,
  ): Promise<SerializedAgentState> {
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    let updated: SerializedAgentState;
    let changed = false;
    try {
      await runner.query('BEGIN IMMEDIATE TRANSACTION');
      const previous = await this.readState(agentId, runner);
      const currentState = previous?.state ?? 'OFFLINE';
      if (expectedState && currentState !== expectedState) {
        await runner.query('COMMIT');
        return this.serializeState(agentId, agentName, previous);
      }
      if (currentState === state) {
        await runner.query('COMMIT');
        return this.serializeState(agentId, agentName, previous);
      }
      if (!this.isAllowed(currentState, state)) {
        throw new ConflictException(
          `Transition d’état refusée : ${currentState} vers ${state}.`,
        );
      }
      const changedAt = Date.now();
      await runner.query(
        `INSERT INTO agent_state_logs (id, agent_id, state, reason, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        [randomUUID(), agentId, state, reason || null, changedAt],
      );
      await runner.query('COMMIT');
      updated = {
        agentId,
        agentName,
        state,
        reason: state === 'PAUSE' ? reason : '',
        changedAt,
      };
      changed = true;
    } catch (error) {
      try {
        await runner.query('ROLLBACK');
      } catch {
        // The transaction may already have been rolled back.
      }
      throw error;
    } finally {
      await runner.release();
    }

    if (changed) {
      this.realtime.publish({
        event: 'agent.state.changed',
        agentId,
        payload: updated,
      });
    }
    return updated;
  }

  private logTransitionError(error: unknown): void {
    this.logger.error(
      'Unable to advance agent after wrap-up.',
      error instanceof Error ? error.stack : String(error),
    );
  }

  private async readState(
    agentId: string,
    runner?: ReturnType<DataSource['createQueryRunner']>,
  ): Promise<AgentStateRow | null> {
    const query = runner?.query.bind(runner) ?? this.dataSource.query.bind(this.dataSource);
    const rows = (await query(
      `SELECT l.agent_id, u.name, l.state, l.reason, l.created_at
       FROM agent_state_logs l JOIN users u ON u.id = l.agent_id
       WHERE l.agent_id = ? ORDER BY l.created_at DESC, l.rowid DESC LIMIT 1`,
      [agentId],
    )) as AgentStateRow[];
    return rows[0] ?? null;
  }

  private isAllowed(current: AgentState, next: AgentState): boolean {
    const transitions: Record<AgentState, AgentState[]> = {
      OFFLINE: ['AVAILABLE'],
      AVAILABLE: ['OFFLINE', 'PAUSE', 'DIALING'],
      DIALING: ['RINGING', 'IN_CALL', 'WRAP_UP'],
      RINGING: ['IN_CALL', 'WRAP_UP'],
      IN_CALL: ['WRAP_UP'],
      WRAP_UP: ['AVAILABLE', 'OFFLINE', 'PAUSE'],
      PAUSE: ['AVAILABLE', 'OFFLINE'],
    };
    return transitions[current].includes(next);
  }

  private serializeState(
    agentId: string,
    agentName: string,
    row: AgentStateRow | null,
  ): SerializedAgentState {
    return {
      agentId,
      agentName,
      state: row?.state ?? 'OFFLINE',
      reason: row?.reason ?? '',
      changedAt: row?.created_at ?? 0,
    };
  }

  private requireAgent(user: SafeUser): void {
    if (user.role !== 'agent') {
      throw new ForbiddenException('Cette action est réservée aux agents.');
    }
  }

  private asObject(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new BadRequestException('Le corps de la requête doit être un objet.');
    }
    return value as Record<string, unknown>;
  }
}
