import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, recoverAdmin } from '../server.mjs';

const PASSWORD = 'Test-Password-12345';

test('roles, attribution, protection CSRF et journal d’appels', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gestionlead-'));
  const dbPath = join(directory, 'test.sqlite');
  delete process.env.BOOTSTRAP_ADMIN_EMAIL;
  delete process.env.BOOTSTRAP_ADMIN_PASSWORD;
  const firstAccess = await recoverAdmin({ dbPath, email: 'admin@example.test' });
  assert.equal(firstAccess.created, true);
  assert.ok(firstAccess.tempPassword.length >= 8);
  const { server, db } = await createApp({ dbPath });
  server.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    db.close();
    await rm(directory, { recursive: true, force: true });
  });

  function client() {
    let cookie = '';
    let csrf = '';
    return {
      async request(path, { method = 'GET', body, token = true, originHeader = origin } = {}) {
        const headers = {};
        if (cookie) headers.Cookie = cookie;
        if (originHeader) headers.Origin = originHeader;
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        if (token && csrf) headers['X-CSRF-Token'] = csrf;
        const response = await fetch(`${origin}${path}`, {
          method, headers, body: body === undefined ? undefined : JSON.stringify(body)
        });
        const setCookie = response.headers.get('set-cookie');
        if (setCookie) cookie = setCookie.split(';')[0];
        const result = await response.json();
        return { status: response.status, result };
      },
      async login(email, password = PASSWORD) {
        const response = await this.request('/api/login', { method: 'POST', body: { email, password }, token: false });
        assert.equal(response.status, 200);
        csrf = response.result.csrf;
        return response.result.user;
      }
    };
  }

  const homepage = await fetch(origin);
  assert.equal(homepage.status, 200);
  assert.match(homepage.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(await homepage.text(), /src="\/app\.js"/);
  assert.equal((await fetch(`${origin}/app.js`)).status, 200);

  const admin = client();
  const adminUser = await admin.login('admin@example.test', firstAccess.tempPassword);
  assert.equal(adminUser.mustChangePassword, true);
  assert.equal((await admin.request('/api/leads')).status, 403);
  assert.equal((await admin.request('/api/me/password', {
    method: 'POST', body: { password: '1234567' }
  })).status, 400);
  assert.equal((await admin.request('/api/me/password', {
    method: 'POST', body: { password: PASSWORD }
  })).status, 200);
  assert.equal((await admin.request('/api/session')).result.user.role, 'admin');
  assert.equal((await admin.request('/api/session')).result.user.mustChangePassword, false);
  assert.equal((await admin.request('/api/settings')).result.phoneScheme, 'tel');

  const createAgent = await admin.request('/api/users', {
    method: 'POST',
    body: { name: 'Alice Agent', email: 'alice@example.test', role: 'agent' }
  });
  assert.equal(createAgent.status, 201);
  const createManager = await admin.request('/api/users', {
    method: 'POST',
    body: { name: 'Marc Manager', email: 'marc@example.test', role: 'manager' }
  });
  assert.equal(createManager.status, 201);
  assert.ok(createAgent.result.tempPassword);
  assert.ok(createManager.result.tempPassword);

  const manager = client();
  const managerUser = await manager.login('marc@example.test', createManager.result.tempPassword);
  assert.equal(managerUser.mustChangePassword, true);
  assert.equal((await manager.request('/api/me/password', { method: 'POST', body: { password: PASSWORD } })).status, 200);
  const imported = await manager.request('/api/leads/import', {
    method: 'POST',
    body: { leads: [
      { name: 'Lead attribué', phone: '0470123456', email: 'lead1@example.test', agentName: 'Alice Agent' },
      { name: 'Lead libre', phone: '0481123456' },
      { name: 'Doublon', phone: '+32 470 123 456' }
    ] }
  });
  assert.deepEqual(imported, { status: 201, result: { imported: 2, duplicates: 1 } });
  const managerLeads = (await manager.request('/api/leads')).result;
  assert.equal(managerLeads.length, 2);
  const assignedLead = managerLeads.find((lead) => lead.n === 'Lead attribué');
  const unassignedLead = managerLeads.find((lead) => lead.n === 'Lead libre');
  assert.ok(assignedLead?.id);
  assert.ok(unassignedLead?.id);

  const agent = client();
  const agentUser = await agent.login('alice@example.test', createAgent.result.tempPassword);
  assert.equal(agentUser.mustChangePassword, true);
  assert.equal((await agent.request('/api/me/password', { method: 'POST', body: { password: PASSWORD } })).status, 200);
  const visibleLeads = (await agent.request('/api/leads')).result;
  assert.equal(visibleLeads.length, 1);
  assert.equal(visibleLeads[0].id, assignedLead.id);
  assert.equal((await agent.request('/api/users', { method: 'POST', body: {} })).status, 403);
  assert.equal((await manager.request('/api/statuses', { method: 'PUT', body: { statuses: [] } })).status, 403);
  assert.equal((await agent.request(`/api/leads/${unassignedLead.id}/notes`, {
    method: 'POST', body: { body: 'Ne doit pas être accessible à cet agent' }
  })).status, 404);
  assert.equal((await manager.request('/api/leads/import', { method: 'POST', token: false, body: { leads: [] } })).status, 403);
  assert.equal((await manager.request('/api/leads/import', {
    method: 'POST', originHeader: 'https://other.example.test', body: { leads: [] }
  })).status, 403);

  const started = await agent.request(`/api/leads/${assignedLead.id}/calls/start`, { method: 'POST', body: {} });
  assert.equal(started.status, 201);
  assert.equal((await agent.request(`/api/leads/${assignedLead.id}/calls/start`, { method: 'POST', body: {} })).status, 409);

  const missingCallback = await agent.request(`/api/leads/${assignedLead.id}/calls/${started.result.id}/finish`, {
    method: 'POST', body: { statusCode: 'callback' }
  });
  assert.equal(missingCallback.status, 400);
  const stillOpen = (await agent.request('/api/leads')).result[0].calls.find((call) => call.id === started.result.id);
  assert.equal(stillOpen.e, 0);

  const finished = await agent.request(`/api/leads/${assignedLead.id}/calls/${started.result.id}/finish`, {
    method: 'POST',
    body: { statusCode: 'callback', callbackAt: Date.now() + 60 * 60 * 1000, comment: 'Rappeler demain matin' }
  });
  assert.equal(finished.status, 200);
  assert.equal((await agent.request(`/api/leads/${assignedLead.id}/calls/${started.result.id}/finish`, {
    method: 'POST', body: { statusCode: 'sale' }
  })).status, 409);
  const updatedLead = (await agent.request('/api/leads')).result[0];
  assert.equal(updatedLead.st, 'callback');
  assert.equal(updatedLead.calls[0].c, 'Rappeler demain matin');
  assert.ok(updatedLead.calls[0].e >= updatedLead.calls[0].t);

  const cancelledStart = await agent.request(`/api/leads/${assignedLead.id}/calls/start`, { method: 'POST', body: {} });
  assert.equal(cancelledStart.status, 201);
  assert.equal((await agent.request(`/api/leads/${assignedLead.id}/calls/${cancelledStart.result.id}/cancel`, {
    method: 'POST', body: {}
  })).status, 200);
  const finalCalls = (await agent.request('/api/leads')).result[0].calls;
  assert.equal(finalCalls[0].cancelled, true);
  const finalCall = await agent.request(`/api/leads/${assignedLead.id}/calls/start`, { method: 'POST', body: {} });
  assert.equal(finalCall.status, 201);
  assert.equal((await agent.request(`/api/leads/${assignedLead.id}/calls/${finalCall.result.id}/finish`, {
    method: 'POST', body: { statusCode: 'do_not_call' }
  })).status, 200);
  assert.equal((await agent.request(`/api/leads/${assignedLead.id}/calls/start`, { method: 'POST', body: {} })).status, 409);
  assert.equal((await manager.request('/api/overview')).result.calls, 2);

  const recovered = await recoverAdmin({ dbPath, email: 'admin@example.test' });
  assert.equal(recovered.created, false);
  assert.ok(recovered.tempPassword.length >= 8);
  assert.equal((await admin.request('/api/session')).result.user, null);
  const recoveredAdmin = client();
  assert.equal((await recoveredAdmin.login('admin@example.test', recovered.tempPassword)).mustChangePassword, true);
  assert.equal((await recoveredAdmin.request('/api/leads')).status, 403);
});
