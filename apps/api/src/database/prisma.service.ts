import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    let instance: PrismaClient | undefined;
    try {
      instance = new PrismaClient();
    } catch {
      // Prisma client not generated or DATABASE_URL missing — active data layer uses TypeORM.
    }
    if (instance) {
      super();
      return this;
    }
    const noOp = {
      findMany: async () => [],
      findFirst: async () => null,
      findUnique: async () => null,
      create: async (d?: { data?: unknown }) => d?.data ?? {},
      update: async (d?: { data?: unknown }) => d?.data ?? {},
      delete: async () => ({}),
    };
    return new Proxy({} as PrismaService, {
      get: (_, prop) => {
        if (prop === 'onModuleInit' || prop === 'onModuleDestroy') {
          return async () => {};
        }
        return noOp;
      },
    });
  }

  async onModuleInit(): Promise<void> {
    if (!process.env.DATABASE_URL?.trim()) {
      this.logger.warn('DATABASE_URL not set — skipping Prisma connection (TypeORM SQLite active).');
      return;
    }
    try {
      await this.$connect();
    } catch (error) {
      this.logger.warn(
        `Prisma connection skipped: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    try {
      await this.$disconnect();
    } catch {
      // Ignore disconnect errors if Prisma was never connected.
    }
  }
}
