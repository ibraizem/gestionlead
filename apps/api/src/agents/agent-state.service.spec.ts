import { DataSource } from 'typeorm';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service.js';
import { AgentPreview1766250000000 } from '../database/agent-preview.migration.js';
import { AgentState1766350000000 } from '../database/agent-state.migration.js';
import { InitialSchema1766150000000 } from '../database/initial-schema.migration.js';
import { AgentRealtimeService } from './agent-realtime.service.js';
import { AgentStateService } from './agent-state.service.js';

const origin = 'http://localhost:5173';

function request(cookie?: string, csrf?: string): Request {
  return {
    headers: {
      cookie,
      origin,
      'x-csrf-token': csrf,
    },
  } as Request;
}

function cookiePair(setCookie: string): string {
  return setCookie.split(';')[0];
}

describe('AgentStateService', () => {
  let dataSource: DataSource;
  let authService: AuthService;
  let agentStateService: AgentStateService;
  let realtime: AgentRealtimeService;
  let agentId: string;
  let adminRequest: Request;
  let agentRequest: Request;

  beforeEach(async () => {
    dataSource = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      migrations: [
        InitialSchema1766150000000,
        AgentPreview1766250000000,
        AgentState1766350000000,
      ],
      migrationsRun: true,
    });
    await dataSource.initialize();
    authService = new AuthService(dataSource);
    realtime = new AgentRealtimeService();
    agentStateService = new AgentStateService(dataSource, authService, realtime);

    const admin = await authService.setup(
      { email: 'admin@example.com', name: 'Admin', password: 'secure-password' },
      request(),
    );
    adminRequest = request(cookiePair(admin.cookie), admin.csrf);
    const agent = await authService.createUser(adminRequest, {
      name: 'Agent',
      email: 'agent@example.com',
      role: 'agent',
    });
    agentId = agent.id;
    const session = await authService.login(
      { email: 'agent@example.com', password: agent.temporaryPassword },
      request(),
    );
    agentRequest = request(cookiePair(session.cookie), session.csrf);
    await authService.changePassword(agentRequest, { password: 'agent-password' });
  });

  afterEach(async () => {
    realtime.events.complete();
    await dataSource.destroy();
  });

  it('persists allowed transitions and rejects invalid state changes', async () => {
    const stateEvents: string[] = [];
    realtime.events.subscribe((event) => {
      if (event.event === 'agent.state.changed') {
        stateEvents.push((event.payload as { state: string }).state);
      }
    });
    await expect(agentStateService.getMyState(agentRequest)).resolves.toMatchObject({
      state: 'OFFLINE',
    });
    await expect(
      agentStateService.setMyState(agentRequest, { state: 'PAUSE', reason: 'Déjeuner' }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      agentStateService.setMyState(agentRequest, { state: 'AVAILABLE' }),
    ).resolves.toMatchObject({ state: 'AVAILABLE', reason: '' });
    await expect(
      agentStateService.setMyState(agentRequest, { state: 'PAUSE' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      agentStateService.setMyState(agentRequest, {
        state: 'PAUSE',
        reason: 'Déjeuner',
      }),
    ).resolves.toMatchObject({ state: 'PAUSE', reason: 'Déjeuner' });
    await expect(
      agentStateService.setMyState(agentRequest, { state: 'AVAILABLE' }),
    ).resolves.toMatchObject({ state: 'AVAILABLE' });
    await expect(
      agentStateService.setMyState(agentRequest, { state: 'OFFLINE' }),
    ).resolves.toMatchObject({ state: 'OFFLINE' });
    expect(stateEvents).toEqual(['AVAILABLE', 'PAUSE', 'AVAILABLE', 'OFFLINE']);
    await agentStateService.transitionSystem(agentId, 'AVAILABLE');
    await agentStateService.transitionSystem(agentId, 'DIALING');
    await agentStateService.transitionSystem(agentId, 'RINGING');
    await agentStateService.transitionSystem(agentId, 'IN_CALL');
    await agentStateService.transitionSystem(agentId, 'WRAP_UP');
    await expect(agentStateService.getMyState(agentRequest)).resolves.toMatchObject({
      state: 'WRAP_UP',
    });
  });

  it('returns agent states to supervisors only', async () => {
    await expect(agentStateService.listStates(adminRequest)).resolves.toMatchObject([
      { agentName: 'Agent', state: 'OFFLINE' },
    ]);
    await expect(agentStateService.listStates(agentRequest)).rejects.toMatchObject({
      status: 403,
    });
  });
});
