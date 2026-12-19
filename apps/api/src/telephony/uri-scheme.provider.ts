import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException, NotImplementedException } from '@nestjs/common';
import { CallMeta, DialResult, TelephonyProvider } from './telephony.provider.js';

export type UriScheme = 'sip' | 'tel';

interface PendingCall {
  meta: CallMeta;
  answeredAt?: number;
}

@Injectable()
export class UriSchemeProvider extends TelephonyProvider {
  readonly name = 'uri';
  private readonly pendingCalls = new Map<string, PendingCall>();

  constructor(
    private readonly scheme: UriScheme = 'tel',
    private readonly sipDomain = '',
    private readonly sipPort = '',
    private readonly sipTransport = '',
    private readonly sipDialPrefix = '',
    private readonly now: () => number = Date.now,
  ) {
    super();
  }

  async dial(_agentExtension: string, number: string, meta: CallMeta): Promise<DialResult> {
    const dialableNumber = number.trim().replace(/[\s().-]/g, '');
    if (!/^\+?[0-9*#]+$/.test(dialableNumber)) {
      throw new BadRequestException('Le numéro contient des caractères non autorisés.');
    }

    const callId = `uri-${randomUUID()}`;
    this.pendingCalls.set(callId, { meta });
    const targetNumber = `${this.sipDialPrefix}${dialableNumber}`;
    let dialUri = `${this.scheme}:${targetNumber}`;
    if (this.scheme === 'sip' && this.sipDomain) {
      const port = this.sipPort ? `:${this.sipPort}` : '';
      const transport = this.sipTransport
        ? `;transport=${encodeURIComponent(this.sipTransport)}`
        : '';
      dialUri = `sip:${targetNumber}@${this.sipDomain}${port}${transport}`;
    }
    return {
      callId,
      provider: this.name,
      manualConfirmationRequired: true,
      dialUri,
    };
  }

  async hangup(_callId: string): Promise<void> {
    throw new NotImplementedException(
      'Le provider URI ne peut pas raccrocher le softphone. Raccrochez dans microSIP puis confirmez la fin manuellement.',
    );
  }

  confirmAnswered(callId: string): void {
    const call = this.getPendingCall(callId);
    if (call.answeredAt) throw new BadRequestException('Cet appel est déjà confirmé comme décroché.');

    call.answeredAt = this.now();
    this.publish({
      type: 'answered',
      callId,
      meta: call.meta,
      timestamp: new Date(this.now()).toISOString(),
    });
  }

  confirmEnded(callId: string, cause: string, durationSeconds: number): void {
    const call = this.getPendingCall(callId);
    if (!Number.isInteger(durationSeconds) || durationSeconds < 0) {
      throw new BadRequestException('La durée de l’appel doit être un nombre entier positif.');
    }

    this.pendingCalls.delete(callId);
    this.publish({
      type: 'ended',
      callId,
      meta: call.meta,
      timestamp: new Date(this.now()).toISOString(),
      durationSeconds,
      cause,
    });
  }

  confirmFailed(callId: string, cause: string): void {
    const call = this.getPendingCall(callId);
    this.pendingCalls.delete(callId);
    this.publish({
      type: 'failed',
      callId,
      meta: call.meta,
      timestamp: new Date(this.now()).toISOString(),
      cause,
    });
  }

  private getPendingCall(callId: string): PendingCall {
    const call = this.pendingCalls.get(callId);
    if (!call) throw new NotFoundException('Appel URI introuvable ou déjà terminé.');
    return call;
  }
}
