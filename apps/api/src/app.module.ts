import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
import { DatabaseModule } from './database/database.module.js';
import { TelephonyModule } from './telephony/telephony.module.js';
import { AgentPreview1766250000000 } from './database/agent-preview.migration.js';
import { AgentState1766350000000 } from './database/agent-state.migration.js';
import { AgentStateController } from './agents/agent-state.controller.js';
import { AgentStateService } from './agents/agent-state.service.js';
import { AgentRealtimeService } from './agents/agent-realtime.service.js';
import { AgentRealtimeGateway } from './agents/agent-realtime.gateway.js';
import { Campaigns1766351000000 } from './database/campaigns.migration.js';
import { CampaignsController } from './campaigns/campaigns.controller.js';
import { CampaignsService } from './campaigns/campaigns.service.js';

const moduleDir = dirname(fileURLToPath(import.meta.url));
const databasePath = resolve(
  process.env.DATABASE_PATH
    ? resolve(process.cwd(), process.env.DATABASE_PATH)
    : resolve(moduleDir, '../../../.data/gestionlead-v2.sqlite'),
);
mkdirSync(dirname(databasePath), { recursive: true });

@Module({
  imports: [
    DatabaseModule,
    TelephonyModule,
    TypeOrmModule.forRoot({
      type: 'better-sqlite3',
      database: databasePath,
      synchronize: false,
      migrationsRun: true,
      migrations: [
        InitialSchema1766150000000,
        AgentPreview1766250000000,
        AgentState1766350000000,
        Campaigns1766351000000,
      ],
      logging: false,
    }),
  ],
  controllers: [
    AppController,
    AuthController,
    UsersController,
    LeadsController,
    AgentStateController,
    CampaignsController,
  ],
  providers: [
    AppService,
    AuthService,
    LeadsService,
    AgentStateService,
    AgentRealtimeService,
    AgentRealtimeGateway,
    CampaignsService,
  ],
})
export class AppModule {}
