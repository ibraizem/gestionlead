import { DataSource } from 'typeorm';
import type { Request } from 'express';
import { AuthService } from './auth.service.js';
import { InitialSchema1766150000000 } from '../database/initial-schema.migration.js';

const origin = 'http://localhost:5173';

function request(cookie?: string, csrf?: string, requestOrigin = origin): Request {
  return {
    headers: {
      cookie,
      origin: requestOrigin,
      'x-csrf-token': csrf,
    },
  } as Request;
}

function cookiePair(setCookie: string): string {
  return setCookie.split(';')[0];
}

describe('AuthService', () => {
  let dataSource: DataSource;
  let authService: AuthService;

  beforeEach(async () => {
    dataSource = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      migrations: [InitialSchema1766150000000],
      migrationsRun: true,
    });
    await dataSource.initialize();
    authService = new AuthService(dataSource);
  });

  afterEach(async () => {
    await dataSource.destroy();
  });

  it('creates the first administrator only once and establishes an HttpOnly session', async () => {
    const result = await authService.setup(
      {
        email: ' ADMIN@example.com ',
        name: 'Admin',
        password: 'secure-password',
      },
      request(),
    );

    expect(result.user).toMatchObject({
      email: 'admin@example.com',
      role: 'admin',
      mustChangePassword: false,
    });
    expect(result.cookie).toContain('HttpOnly');
    expect(result.cookie).toContain('SameSite=Strict');
    await expect(
      authService.setup(
        {
          email: 'another@example.com',
          name: 'Another admin',
          password: 'secure-password',
        },
        request(),
      ),
    ).rejects.toMatchObject({ status: 409 });
    await expect(authService.getSession(cookiePair(result.cookie))).resolves.toMatchObject({
      setupRequired: false,
      user: { email: 'admin@example.com', role: 'admin' },
      csrf: result.csrf,
    });
  });

  it('requires a valid origin, password, and CSRF token for protected changes', async () => {
    await expect(
      authService.setup(
        {
          email: 'admin@example.com',
          name: 'Admin',
          password: 'secure-password',
        },
        request(undefined, undefined, 'https://attacker.example'),
      ),
    ).rejects.toMatchObject({ status: 403 });

    const session = await authService.setup(
      {
        email: 'admin@example.com',
        name: 'Admin',
        password: 'secure-password',
      },
      request(),
    );
    const authenticatedRequest = request(cookiePair(session.cookie), 'wrong-csrf');
    await expect(
      authService.changePassword(authenticatedRequest, {
        currentPassword: 'secure-password',
        password: 'new-secure-password',
      }),
    ).rejects.toMatchObject({ status: 403 });

    const updated = await authService.changePassword(
      request(cookiePair(session.cookie), session.csrf),
      {
        currentPassword: 'secure-password',
        password: 'new-secure-password',
      },
    );
    expect(updated.user.mustChangePassword).toBe(false);
    await expect(
      authService.login(
        { email: 'admin@example.com', password: 'secure-password' },
        request(),
      ),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      authService.login(
        { email: 'admin@example.com', password: 'new-secure-password' },
        request(),
      ),
    ).resolves.toMatchObject({ user: { email: 'admin@example.com' } });
  });

  it('creates role-specific accounts with a one-time password and forced reset', async () => {
    const admin = await authService.setup(
      {
        email: 'admin@example.com',
        name: 'Admin',
        password: 'secure-password',
      },
      request(),
    );
    const adminRequest = request(cookiePair(admin.cookie), admin.csrf);
    const agent = await authService.createUser(adminRequest, {
      name: 'Agent One',
      email: 'agent@example.com',
      role: 'agent',
    });

    expect(agent.temporaryPassword).toHaveLength(16);
    await expect(
      authService.listUsers(request(cookiePair(admin.cookie))),
    ).resolves.toHaveLength(2);
    const agentSession = await authService.login(
      { email: 'agent@example.com', password: agent.temporaryPassword },
      request(),
    );
    expect(agentSession.user).toMatchObject({
      role: 'agent',
      mustChangePassword: true,
    });
    await expect(
      authService.listAgents(request(cookiePair(agentSession.cookie))),
    ).rejects.toMatchObject({ status: 403 });

    await authService.changePassword(
      request(cookiePair(agentSession.cookie), agentSession.csrf),
      { password: 'agent-personal-password' },
    );
    await expect(
      authService.getSession(cookiePair(agentSession.cookie)),
    ).resolves.toMatchObject({
      user: { email: 'agent@example.com', mustChangePassword: false },
    });
  });
});
