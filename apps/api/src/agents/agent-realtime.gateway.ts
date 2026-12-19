import {
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Logger, OnModuleDestroy } from '@nestjs/common';
import type { OnGatewayConnection, OnGatewayDisconnect } from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import type { Request } from 'express';
import type { Subscription } from 'rxjs';
import { AuthService } from '../auth/auth.service.js';
import { AgentRealtimeService } from './agent-realtime.service.js';

@WebSocketGateway({
  cors: {
    origin: process.env.WEB_ORIGIN ? process.env.WEB_ORIGIN : true,
    credentials: true,
  },
})
export class AgentRealtimeGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy
{
  private readonly logger = new Logger(AgentRealtimeGateway.name);

  @WebSocketServer()
  private server?: Server;

  private readonly eventSubscription: Subscription;

  constructor(
    private readonly authService: AuthService,
    realtime: AgentRealtimeService,
  ) {
    this.eventSubscription = realtime.events.subscribe((event) => {
      this.server?.to(`agent:${event.agentId}`).emit(event.event, event.payload);
      this.server?.to('supervisors').emit(event.event, event.payload);
    });
  }

  async handleConnection(client: Socket): Promise<void> {
    try {
      const session = await this.authService.requireSession(
        client.request as Request,
      );
      client.data.user = session.user;
      await client.join(`agent:${session.user.id}`);
      if (session.user.role !== 'agent') await client.join('supervisors');
    } catch {
      this.logger.warn('Unauthenticated Socket.IO connection rejected.');
      client.disconnect(true);
    }
  }

  handleDisconnect(_client: Socket): void {}

  onModuleDestroy(): void {
    this.eventSubscription.unsubscribe();
  }
}
