import { DataSource } from 'typeorm';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service.js';
import { InitialSchema1766150000000 } from '../database/initial-schema.migration.js';
import { AgentPreview1766250000000 } from '../database/agent-preview.migration.js';
import { AgentState1766350000000 } from '../database/agent-state.migration.js';
import { AgentRealtimeService } from '../agents/agent-realtime.service.js';
import { AgentStateService } from '../agents/agent-state.service.js';
import { LeadsService } from './leads.service.js';
import { TelephonyProvider } from '../telephony/telephony.provider.js';
import type { CallMeta, DialResult } from '../telephony/telephony.provider.js';

class TestTelephonyProvider extends TelephonyProvider {
  readonly name = 'test';

  async dial(_agentExtension: string, _number: string, _meta: CallMeta): Promise<DialResult> {
    return {
      callId: 'test-provider-call',
      provider: this.name,
      manualConfirmationRequired: false,
    };
  }

  async hangup(): Promise<void> {}
}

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

describe('LeadsService', () => {
  let dataSource: DataSource;
  let authService: AuthService;
  let leadsService: LeadsService;
  let agentStateService: AgentStateService;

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
    const realtime = new AgentRealtimeService();
    agentStateService = new AgentStateService(dataSource, authService, realtime);
    leadsService = new LeadsService(dataSource, authService, undefined, realtime, agentStateService);
  });

  afterEach(async () => {
    agentStateService.onModuleDestroy();
    await dataSource.destroy();
  });

  it('imports, distributes, restricts visibility, and journals calls and notes', async () => {
    const admin = await authService.setup(
      { email: 'admin@example.com', name: 'Admin', password: 'secure-password' },
      request(),
    );
    const adminRequest = request(cookiePair(admin.cookie), admin.csrf);
    const managerAccount = await authService.createUser(adminRequest, {
      name: 'Manager',
      email: 'manager@example.com',
      role: 'manager',
    });
    const agentAccount = await authService.createUser(adminRequest, {
      name: 'Agent',
      email: 'agent@example.com',
      role: 'agent',
    });
    const managerSession = await authService.login(
      { email: 'manager@example.com', password: managerAccount.temporaryPassword },
      request(),
    );
    const manager = request(cookiePair(managerSession.cookie), managerSession.csrf);
    await authService.changePassword(manager, { password: 'manager-password' });
    const agentSession = await authService.login(
      { email: 'agent@example.com', password: agentAccount.temporaryPassword },
      request(),
    );
    const agent = request(cookiePair(agentSession.cookie), agentSession.csrf);
    await authService.changePassword(agent, { password: 'agent-password' });

    await expect(
      leadsService.importLeads(agent, { leads: [] }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      leadsService.importLeads(manager, {
        leads: [
          { name: 'Attribué', phone: '0470123456', agentName: 'Agent' },
          { name: 'Libre', phone: '0481123456' },
          { name: 'Doublon', phone: '+32 470 123 456' },
          { name: 'Invalide', phone: '12' },
        ],
      }),
    ).resolves.toEqual({ imported: 2, duplicates: 1, invalid: 1 });

    const managerLeads = await leadsService.listLeads(manager);
    expect(managerLeads).toHaveLength(2);
    const assigned = managerLeads.find((lead) => lead.name === 'Attribué');
    const unassigned = managerLeads.find((lead) => lead.name === 'Libre');
    expect(assigned).toMatchObject({ assignedTo: expect.any(String), agentName: 'Agent' });
    expect(unassigned).toMatchObject({ assignedTo: '', statusCode: '' });
    await expect(leadsService.listLeads(agent)).resolves.toMatchObject([
      { id: assigned.id },
    ]);

    await expect(
      leadsService.addNote(agent, unassigned.id, { body: 'Accès interdit' }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(leadsService.distribute(manager)).resolves.toEqual({ assigned: 1 });
    await expect(leadsService.listLeads(agent)).resolves.toHaveLength(2);

    const started = await leadsService.startCall(agent, assigned.id);
    await expect(leadsService.startCall(agent, assigned.id)).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      leadsService.finishCall(agent, assigned.id, started.id, {
        statusCode: 'callback',
      }),
    ).rejects.toMatchObject({ status: 400 });
    const callbackAt = Date.now() + 60_000;
    await leadsService.finishCall(agent, assigned.id, started.id, {
      statusCode: 'callback',
      callbackAt,
      comment: 'Rappeler demain matin',
    });
    await leadsService.addNote(agent, assigned.id, { body: 'Préférence : matin' });

    const updated = (await leadsService.listLeads(agent)).find(
      (lead) => lead.id === assigned.id,
    );
    expect(updated).toMatchObject({
      statusCode: 'callback',
      callbackAt,
      calls: [
        {
          comment: 'Rappeler demain matin',
          statusCode: 'callback',
          actorName: 'Agent',
        },
      ],
      notes: [{ body: 'Préférence : matin', actorName: 'Agent' }],
    });
    const callback = await leadsService.scheduleCallback(agent, assigned.id, {
      scope: 'personal',
      scheduledAt: Date.now() + 120_000,
    });
    await expect(leadsService.listCallbacksToday(agent)).resolves.toContainEqual(
      expect.objectContaining({ id: callback.id, scope: 'personal', leadId: assigned.id }),
    );
    await expect(leadsService.cancelCallback(agent, callback.id)).resolves.toEqual({ ok: true });
    await expect(leadsService.listCallbacksToday(agent)).resolves.not.toContainEqual(
      expect.objectContaining({ id: callback.id }),
    );
    await agentStateService.setMyState(agent, { state: 'AVAILABLE' });
    const telephonyLeadsService = new LeadsService(
      dataSource,
      authService,
      new TestTelephonyProvider(),
      undefined,
      agentStateService,
    );
    const telephonyCall = await telephonyLeadsService.startCall(agent, assigned.id);
    expect(telephonyCall.telephony).toMatchObject({
      callId: 'test-provider-call',
      provider: 'test',
    });
    await expect(
      dataSource.query('SELECT telephony_provider, telephony_call_id FROM calls WHERE id = ?', [
        telephonyCall.id,
      ]),
    ).resolves.toEqual([{ telephony_provider: 'test', telephony_call_id: 'test-provider-call' }]);
    await telephonyLeadsService.hangupCall(agent, assigned.id, telephonyCall.id);
    await telephonyLeadsService.finishCall(agent, assigned.id, telephonyCall.id, {
      statusCode: 'callback',
      callbackAt: Date.now() + 180_000,
    });
    await expect(agentStateService.getMyState(agent)).resolves.toMatchObject({
      state: 'WRAP_UP',
    });

    const finalCall = await leadsService.startCall(agent, assigned.id);
    await leadsService.finishCall(agent, assigned.id, finalCall.id, {
      statusCode: 'sale',
    });
    await expect(leadsService.startCall(agent, assigned.id)).rejects.toMatchObject({
      status: 409,
    });
    await expect(leadsService.getOverview(manager)).resolves.toMatchObject({
      total: 2,
      unassigned: 0,
      calls: 3,
    });
  });
});
