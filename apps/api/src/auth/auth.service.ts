import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt as scryptCallback,
  timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';
import { DataSource } from 'typeorm';

const scrypt = promisify(scryptCallback);
const SESSION_COOKIE = 'wave_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 128;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type UserRole = 'admin' | 'manager' | 'agent';

export type SafeUser = {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  mustChangePassword: boolean;
};

type UserRow = {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  password_hash: string;
  must_change_password: number;
  active: number;
};

type SessionRow = {
  token_hash: string;
  csrf_token: string;
  expires_at: number;
  id: string;
  email: string;
  name: string;
  role: UserRole;
  password_hash: string;
  must_change_password: number;
  active: number;
};

type SessionContext = {
  tokenHash: string;
  csrfToken: string;
  user: SafeUser;
  passwordHash: string;
};

type AuthResponse = {
  user: SafeUser;
  csrf: string;
  cookie: string;
};

@Injectable()
export class AuthService {
  private readonly failedLogins = new Map<string, { count: number; blockedUntil: number }>();

  constructor(private readonly dataSource: DataSource) {}

  async getSession(cookieHeader?: string): Promise<{
    setupRequired: boolean;
    user: SafeUser | null;
    csrf: string;
  }> {
    const userCount = await this.countUsers();
    const session = await this.findSession(cookieHeader);
    return {
      setupRequired: userCount === 0,
      user: session?.user ?? null,
      csrf: session?.csrfToken ?? '',
    };
  }

  async setup(input: unknown, request: Request): Promise<AuthResponse> {
    this.verifyOrigin(request, true);
    const body = this.asObject(input);
    const email = this.normalizeEmail(body.email);
    const name = this.cleanText(body.name, 100);
    const password = this.readPassword(body.password);
    if (!this.isValidEmail(email) || !name) {
      throw new BadRequestException('Vérifiez le nom et l’adresse e-mail.');
    }

    const passwordHash = await this.hashPassword(password);
    const userId = randomUUID();
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    try {
      await queryRunner.query('BEGIN IMMEDIATE TRANSACTION');
      const users = (await queryRunner.query(
        'SELECT COUNT(*) AS count FROM users',
      )) as Array<{ count: number }>;
      if (Number(users[0]?.count) !== 0) {
        await queryRunner.query('ROLLBACK');
        throw new ConflictException('La configuration initiale est déjà terminée.');
      }

      await queryRunner.query(
        `INSERT INTO users
          (id, email, name, role, password_hash, must_change_password, active, created_at)
         VALUES (?, ?, ?, 'admin', ?, 0, 1, ?)`,
        [userId, email, name, passwordHash, Date.now()],
      );
      await queryRunner.query(
        `INSERT INTO audit_log (id, actor_id, action, entity_type, entity_id, details_json, created_at)
         VALUES (?, ?, 'user.bootstrap', 'user', ?, '{}', ?)`,
        [randomUUID(), userId, userId, Date.now()],
      );
      await queryRunner.query('COMMIT');
    } catch (error) {
      await this.rollbackIfActive(queryRunner);
      throw error;
    } finally {
      await queryRunner.release();
    }

    return this.createSession(
      {
        id: userId,
        email,
        name,
        role: 'admin',
        password_hash: passwordHash,
        must_change_password: 0,
        active: 1,
      },
      request,
    );
  }

  async listUsers(request: Request) {
    const session = await this.requireSession(request);
    if (session.user.role !== 'admin') {
      throw new ForbiddenException('Cette action est réservée à l’administrateur.');
    }
    const rows = (await this.dataSource.query(
      'SELECT id, email, name, role, active, created_at FROM users ORDER BY name COLLATE NOCASE',
    )) as Array<{
      id: string;
      email: string;
      name: string;
      role: UserRole;
      active: number;
      created_at: number;
    }>;
    return rows.map((row) => ({
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      active: Boolean(row.active),
      createdAt: row.created_at,
    }));
  }

  async createUser(request: Request, input: unknown) {
    const session = await this.requireSession(request, true);
    if (session.user.role !== 'admin') {
      throw new ForbiddenException('Cette action est réservée à l’administrateur.');
    }
    const body = this.asObject(input);
    const email = this.normalizeEmail(body.email);
    const name = this.cleanText(body.name, 100);
    const role = body.role;
    if (
      !this.isValidEmail(email) ||
      !name ||
      (role !== 'admin' && role !== 'manager' && role !== 'agent')
    ) {
      throw new BadRequestException('Vérifiez le nom, l’adresse e-mail et le rôle.');
    }

    const id = randomUUID();
    const temporaryPassword = randomBytes(12).toString('base64url');
    const passwordHash = await this.hashPassword(temporaryPassword);
    try {
      await this.dataSource.transaction(async (manager) => {
        await manager.query(
          `INSERT INTO users
            (id, email, name, role, password_hash, must_change_password, active, created_at)
           VALUES (?, ?, ?, ?, ?, 1, 1, ?)`,
          [id, email, name, role, passwordHash, Date.now()],
        );
        await manager.query(
          `INSERT INTO audit_log
            (id, actor_id, action, entity_type, entity_id, details_json, created_at)
           VALUES (?, ?, 'user.create', 'user', ?, ?, ?)`,
          [randomUUID(), session.user.id, id, JSON.stringify({ role }), Date.now()],
        );
      });
    } catch (error) {
      if (error instanceof Error && error.message.includes('UNIQUE constraint failed: users.email')) {
        throw new ConflictException('Cette adresse e-mail est déjà utilisée.');
      }
      throw error;
    }
    return { id, temporaryPassword };
  }

  async listAgents(request: Request) {
    const session = await this.requireSession(request);
    if (session.user.role === 'agent') {
      throw new ForbiddenException('Cette action est réservée au responsable.');
    }
    return this.dataSource.query(
      `SELECT id, name FROM users
       WHERE role = 'agent' AND active = 1
       ORDER BY name COLLATE NOCASE`,
    );
  }

  async login(
    input: unknown,
    request: Request,
  ): Promise<AuthResponse> {
    this.verifyOrigin(request, true);
    const body = this.asObject(input);
    const email = this.normalizeEmail(body.email);
    const password = typeof body.password === 'string' ? body.password : '';
    const attempt = this.failedLogins.get(email);
    if (attempt && attempt.blockedUntil > Date.now()) {
      throw new HttpException(
        'Trop de tentatives. Réessayez dans quelques minutes.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const rows = (await this.dataSource.query(
      'SELECT * FROM users WHERE email = ? COLLATE NOCASE AND active = 1',
      [email],
    )) as UserRow[];
    const user = rows[0];
    const valid = user
      ? await this.verifyPassword(password, user.password_hash)
      : await this.verifyPassword(
          password,
          'scrypt$00000000000000000000000000000000$00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000',
        );
    if (!user || !valid) {
      const next = attempt ?? { count: 0, blockedUntil: 0 };
      next.count += 1;
      if (next.count >= 5) {
        next.count = 0;
        next.blockedUntil = Date.now() + 15 * 60 * 1000;
      }
      if (!attempt && this.failedLogins.size >= 5000) {
        const oldestEmail = this.failedLogins.keys().next().value;
        if (oldestEmail) this.failedLogins.delete(oldestEmail);
      }
      this.failedLogins.set(email, next);
      throw new UnauthorizedException('Adresse e-mail ou mot de passe incorrect.');
    }

    this.failedLogins.delete(email);
    return this.createSession(user, request);
  }

  async logout(request: Request): Promise<{ cookie: string }> {
    const session = await this.requireSession(request, true, true);
    await this.dataSource.query('DELETE FROM sessions WHERE token_hash = ?', [
      session.tokenHash,
    ]);
    return { cookie: this.clearCookie(request) };
  }

  async changePassword(
    request: Request,
    input: unknown,
  ): Promise<{ user: SafeUser }> {
    const session = await this.requireSession(request, true, true);
    const body = this.asObject(input);
    const password = this.readPassword(body.password);
    if (
      !session.user.mustChangePassword &&
      !(await this.verifyPassword(
        typeof body.currentPassword === 'string' ? body.currentPassword : '',
        session.passwordHash,
      ))
    ) {
      throw new ForbiddenException('Le mot de passe actuel est incorrect.');
    }
    if (await this.verifyPassword(password, session.passwordHash)) {
      throw new ConflictException('Choisissez un mot de passe différent de l’actuel.');
    }

    const newPasswordHash = await this.hashPassword(password);
    await this.dataSource.transaction(async (manager) => {
      await manager.query(
        'UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?',
        [newPasswordHash, session.user.id],
      );
      await manager.query(
        'DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?',
        [session.user.id, session.tokenHash],
      );
      await manager.query(
        `INSERT INTO audit_log
          (id, actor_id, action, entity_type, entity_id, details_json, created_at)
         VALUES (?, ?, 'user.password', 'user', ?, '{}', ?)`,
        [randomUUID(), session.user.id, session.user.id, Date.now()],
      );
    });
    return {
      user: { ...session.user, mustChangePassword: false },
    };
  }

  async requireSession(
    request: Request,
    requireCsrf = false,
    allowPasswordChange = false,
  ): Promise<SessionContext> {
    const session = await this.findSession(request.headers.cookie);
    if (!session) throw new UnauthorizedException('Connectez-vous pour continuer.');

    if (requireCsrf) {
      this.verifyOrigin(request);
      if (request.headers['x-csrf-token'] !== session.csrfToken) {
        throw new ForbiddenException('Jeton de sécurité invalide. Rechargez la page.');
      }
    }
    if (session.user.mustChangePassword && !allowPasswordChange) {
      throw new ForbiddenException(
        'Vous devez choisir un nouveau mot de passe avant de continuer.',
      );
    }
    return session;
  }

  private async findSession(
    cookieHeader?: string,
  ): Promise<SessionContext | null> {
    const token = this.readCookie(cookieHeader, SESSION_COOKIE);
    if (!token) return null;
    const tokenHash = this.hashToken(token);
    const rows = (await this.dataSource.query(
      `SELECT s.token_hash, s.csrf_token, s.expires_at,
        u.id, u.email, u.name, u.role, u.password_hash,
        u.must_change_password, u.active
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
      [tokenHash, Date.now()],
    )) as SessionRow[];
    const row = rows[0];
    if (!row || row.active !== 1) {
      await this.dataSource.query('DELETE FROM sessions WHERE token_hash = ?', [
        tokenHash,
      ]);
      return null;
    }
    return {
      tokenHash: row.token_hash,
      csrfToken: row.csrf_token,
      user: this.safeUser(row),
      passwordHash: row.password_hash,
    };
  }

  private async countUsers(): Promise<number> {
    const rows = (await this.dataSource.query(
      'SELECT COUNT(*) AS count FROM users',
    )) as Array<{ count: number }>;
    return Number(rows[0]?.count ?? 0);
  }

  private async createSession(
    user: UserRow,
    request?: Request,
  ): Promise<AuthResponse> {
    const token = randomBytes(32).toString('base64url');
    const csrf = randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + SESSION_TTL_MS;
    await this.dataSource.query(
      'INSERT INTO sessions (token_hash, csrf_token, user_id, expires_at) VALUES (?, ?, ?, ?)',
      [this.hashToken(token), csrf, user.id, expiresAt],
    );
    return {
      user: this.safeUser(user),
      csrf,
      cookie: this.sessionCookie(token, request),
    };
  }

  private safeUser(user: UserRow | SessionRow): SafeUser {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      mustChangePassword: Boolean(user.must_change_password),
    };
  }

  private async hashPassword(password: string): Promise<string> {
    const salt = randomBytes(16);
    const digest = (await scrypt(password, salt, 64)) as Buffer;
    return `scrypt$${salt.toString('hex')}$${digest.toString('hex')}`;
  }

  private async verifyPassword(password: string, encoded: string): Promise<boolean> {
    const [algorithm, saltHex, digestHex] = encoded.split('$');
    if (
      algorithm !== 'scrypt' ||
      !/^[0-9a-f]{32}$/i.test(saltHex ?? '') ||
      !/^[0-9a-f]{128}$/i.test(digestHex ?? '')
    ) {
      return false;
    }
    const expected = Buffer.from(digestHex, 'hex');
    const actual = (await scrypt(password, Buffer.from(saltHex, 'hex'), 64)) as Buffer;
    return timingSafeEqual(actual, expected);
  }

  private readPassword(value: unknown): string {
    if (
      typeof value !== 'string' ||
      value.length < PASSWORD_MIN_LENGTH ||
      value.length > PASSWORD_MAX_LENGTH
    ) {
      throw new BadRequestException(
        `Le mot de passe doit comporter entre ${PASSWORD_MIN_LENGTH} et ${PASSWORD_MAX_LENGTH} caractères.`,
      );
    }
    return value;
  }

  private normalizeEmail(value: unknown): string {
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
  }

  private isValidEmail(email: string): boolean {
    return email.length <= 254 && EMAIL_PATTERN.test(email);
  }

  private cleanText(value: unknown, maxLength: number): string {
    return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
  }

  private asObject(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new BadRequestException('Le corps de la requête doit être un objet.');
    }
    return value as Record<string, unknown>;
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private readCookie(header: string | undefined, name: string): string {
    const value = header
      ?.split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${name}=`))
      ?.slice(name.length + 1);
    if (!value) return '';
    try {
      return decodeURIComponent(value);
    } catch {
      return '';
    }
  }

  private verifyOrigin(request: Request, required = false): void {
    const origin = request.headers.origin;
    if (!origin) {
      if (required) throw new ForbiddenException('L’origine de la requête est requise.');
      return;
    }
    try {
      const parsedOrigin = new URL(origin);
      const configuredOrigin = process.env.WEB_ORIGIN?.trim();
      if (configuredOrigin) {
        if (parsedOrigin.origin === new URL(configuredOrigin).origin) return;
      }
      const forwardedHost = request.headers['x-forwarded-host'];
      const hostHeader = (Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost) || request.headers.host;
      if (hostHeader && parsedOrigin.host === hostHeader) return;
      if (!configuredOrigin && (parsedOrigin.hostname === 'localhost' || parsedOrigin.hostname === '127.0.0.1')) return;
      throw new ForbiddenException('Origine de requête non autorisée.');
    } catch (error) {
      if (error instanceof ForbiddenException) throw error;
      throw new ForbiddenException('Origine de requête invalide.');
    }
  }

  private isSecureRequest(request?: Request): boolean {
    if (process.env.NODE_ENV === 'production') return true;
    const forwardedProto = request?.headers?.['x-forwarded-proto'];
    const proto = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto;
    return Boolean(request?.secure || proto === 'https');
  }

  private sessionCookie(token: string, request?: Request): string {
    const secure = this.isSecureRequest(request);
    const attrs = secure ? '; SameSite=None; Secure' : '; SameSite=Lax';
    return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly${attrs}; Max-Age=${SESSION_TTL_MS / 1000}`;
  }

  private clearCookie(request?: Request): string {
    const secure = this.isSecureRequest(request);
    const attrs = secure ? '; SameSite=None; Secure' : '; SameSite=Lax';
    return `${SESSION_COOKIE}=; Path=/; HttpOnly${attrs}; Max-Age=0`;
  }

  private async rollbackIfActive(queryRunner: ReturnType<DataSource['createQueryRunner']>) {
    try {
      await queryRunner.query('ROLLBACK');
    } catch {
      // The transaction may already have been rolled back before an error was raised.
    }
  }
}
