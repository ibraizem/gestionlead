import { Subject } from 'rxjs';

export interface CallMeta {
  agentId: string;
  leadId: string;
  campaignId?: string;
  callRecordId?: string;
}

export interface DialResult {
  callId: string;
  provider: string;
  manualConfirmationRequired: boolean;
  dialUri?: string;
}

interface BaseCallEvent {
  callId: string;
  meta: CallMeta;
  timestamp: string;
}

export type TelephonyCallEvent =
  | (BaseCallEvent & { type: 'ringing' })
  | (BaseCallEvent & { type: 'answered' })
  | (BaseCallEvent & { type: 'ended'; durationSeconds: number; cause: string })
  | (BaseCallEvent & { type: 'failed'; cause: string });

export abstract class TelephonyProvider {
  readonly events = new Subject<TelephonyCallEvent>();
  abstract readonly name: string;

  abstract dial(
    agentExtension: string,
    number: string,
    meta: CallMeta,
  ): Promise<DialResult>;

  abstract hangup(callId: string): Promise<void>;

  confirmAnswered?(callId: string): void;
  confirmEnded?(callId: string, cause: string, durationSeconds: number): void;
  confirmFailed?(callId: string, cause: string): void;

  protected publish(event: TelephonyCallEvent): void {
    this.events.next(event);
  }
}
