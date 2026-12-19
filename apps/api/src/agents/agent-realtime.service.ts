import { Injectable } from '@nestjs/common';
import { Subject } from 'rxjs';

export interface AgentRealtimeEvent {
  event: string;
  agentId: string;
  payload: object;
}

@Injectable()
export class AgentRealtimeService {
  readonly events = new Subject<AgentRealtimeEvent>();

  publish(event: AgentRealtimeEvent): void {
    this.events.next(event);
  }
}
