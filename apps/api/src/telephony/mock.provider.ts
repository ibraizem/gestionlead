import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { CallMeta, DialResult, TelephonyProvider } from './telephony.provider.js';

export interface DelayRange {
  minMs: number;
  maxMs: number;
}

export interface MockProviderOptions {
  ringingDelay: DelayRange;
  outcomeDelay: DelayRange;
  answerRate: number;
  voicemailRate: number;
  failureRate: number;
}

interface ActiveMockCall {
  meta: CallMeta;
  status: 'dialing' | 'ringing' | 'answered';
  startedAt: number;
  answeredAt?: number;
  timers: ReturnType<typeof setTimeout>[];
}

type MockTerminalEvent =
  | { type: 'ended'; durationSeconds: number; cause: string }
  | { type: 'failed'; cause: string };

export const DEFAULT_MOCK_PROVIDER_OPTIONS: MockProviderOptions = {
  ringingDelay: { minMs: 250, maxMs: 800 },
  outcomeDelay: { minMs: 700, maxMs: 1800 },
  answerRate: 0.65,
  voicemailRate: 0.15,
  failureRate: 0.02,
};

@Injectable()
export class MockProvider extends TelephonyProvider {
  readonly name = 'mock';
  private readonly calls = new Map<string, ActiveMockCall>();

  constructor(
    private readonly options: MockProviderOptions = DEFAULT_MOCK_PROVIDER_OPTIONS,
    private readonly random: () => number = Math.random,
    private readonly now: () => number = Date.now,
  ) {
    super();
    this.validateOptions();
  }

  async dial(_agentExtension: string, number: string, meta: CallMeta): Promise<DialResult> {
    if (!number.trim()) {
      throw new BadRequestException('Un numéro est requis.');
    }

    const callId = `mock-${randomUUID()}`;
    const ringingDelay = this.delay(this.options.ringingDelay);
    const call: ActiveMockCall = {
      meta,
      status: 'dialing',
      startedAt: this.now(),
      timers: [],
    };
    this.calls.set(callId, call);

    call.timers.push(
      setTimeout(() => {
        if (this.calls.get(callId) !== call) return;
        call.status = 'ringing';
        this.publishEvent(callId, call, { type: 'ringing' });
      }, ringingDelay),
    );
    call.timers.push(
      setTimeout(() => this.resolveOutcome(callId, call), ringingDelay + this.delay(this.options.outcomeDelay)),
    );

    return {
      callId,
      provider: this.name,
      manualConfirmationRequired: false,
    };
  }

  async hangup(callId: string): Promise<void> {
    const call = this.calls.get(callId);
    if (!call) throw new NotFoundException('Appel introuvable ou déjà terminé.');

    const durationSeconds = call.answeredAt
      ? Math.max(0, Math.floor((this.now() - call.answeredAt) / 1000))
      : 0;
    this.finish(callId, call, {
      type: 'ended',
      durationSeconds,
      cause: call.answeredAt ? 'agent_hangup' : 'cancelled',
    });
  }

  private resolveOutcome(callId: string, call: ActiveMockCall): void {
    if (this.calls.get(callId) !== call) return;
    const outcome = this.random();

    if (outcome < this.options.failureRate) {
      this.finish(callId, call, { type: 'failed', cause: 'simulated_failure' });
      return;
    }

    const voicemailLimit = this.options.failureRate + this.options.voicemailRate;
    if (outcome < voicemailLimit) {
      this.finish(callId, call, { type: 'ended', durationSeconds: 0, cause: 'voicemail' });
      return;
    }

    if (outcome < voicemailLimit + this.options.answerRate) {
      call.status = 'answered';
      call.answeredAt = this.now();
      this.publishEvent(callId, call, { type: 'answered' });
      return;
    }

    this.finish(callId, call, { type: 'ended', durationSeconds: 0, cause: 'no_answer' });
  }

  private finish(
    callId: string,
    call: ActiveMockCall,
    result: MockTerminalEvent,
  ): void {
    if (this.calls.get(callId) !== call) return;
    for (const timer of call.timers) clearTimeout(timer);
    this.calls.delete(callId);
    this.publishEvent(callId, call, result);
  }

  private publishEvent(
    callId: string,
    call: ActiveMockCall,
    event:
      | { type: 'ringing' }
      | { type: 'answered' }
      | { type: 'ended'; durationSeconds: number; cause: string }
      | { type: 'failed'; cause: string },
  ): void {
    const base = {
      callId,
      meta: call.meta,
      timestamp: new Date(this.now()).toISOString(),
    };

    switch (event.type) {
      case 'ringing':
        this.publish({ ...base, type: event.type });
        break;
      case 'answered':
        this.publish({ ...base, type: event.type });
        break;
      case 'ended':
        this.publish({ ...base, ...event });
        break;
      case 'failed':
        this.publish({ ...base, ...event });
        break;
    }
  }

  private delay(range: DelayRange): number {
    return Math.floor(range.minMs + this.random() * (range.maxMs - range.minMs + 1));
  }

  private validateOptions(): void {
    for (const range of [this.options.ringingDelay, this.options.outcomeDelay]) {
      if (!Number.isInteger(range.minMs) || !Number.isInteger(range.maxMs) || range.minMs < 0 || range.maxMs < range.minMs) {
        throw new Error('Les délais du MockProvider doivent être des entiers positifs avec minMs <= maxMs.');
      }
    }

    const rates = [this.options.answerRate, this.options.voicemailRate, this.options.failureRate];
    if (
      rates.some((rate) => !Number.isFinite(rate) || rate < 0 || rate > 1) ||
      rates.reduce((total, rate) => total + rate, 0) > 1
    ) {
      throw new Error('Les probabilités du MockProvider doivent être entre 0 et 1 et leur somme ne peut dépasser 1.');
    }
  }
}
