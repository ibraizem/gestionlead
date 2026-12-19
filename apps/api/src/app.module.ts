import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { InitialSchema1766150000000 } from './database/initial-schema.migration.js';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AuthController } from './auth/auth.controller.js';
import { AuthService } from './auth/auth.service.js';
import { UsersController } from './users/users.controller.js';
import { LeadsController } from './leads/leads.controller.js';
import { LeadsService } from './leads/leads.service.js';

const databasePath = resolve(
  process.cwd(),
  process.env.DATABASE_PATH ?? '../../.data/gestionlead-v2.sqlite',
);
mkdirSync(dirname(databasePath), { recursive: true });

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'better-sqlite3',
      database: databasePath,
      synchronize: false,
      migrationsRun: true,
      migrations: [InitialSchema1766150000000],
      logging: false,
    }),
  ],
  controllers: [AppController, AuthController, UsersController, LeadsController],
  providers: [AppService, AuthService, LeadsService],
})
export class AppModule {}
