import { Injectable, NotImplementedException } from '@nestjs/common';
import { CallMeta, DialResult, TelephonyProvider } from './telephony.provider.js';

@Injectable()
export class PbxProvider extends TelephonyProvider {
  readonly name = 'pbx';

  async dial(_agentExtension: string, _number: string, _meta: CallMeta): Promise<DialResult> {
    throw new NotImplementedException(
      'Le provider PBX est un squelette. Il nécessite la documentation officielle de l’API avant toute intégration.',
    );
  }

  async hangup(_callId: string): Promise<void> {
    throw new NotImplementedException(
      'Le provider PBX ne peut pas raccrocher tant que l’API officielle du PBX n’est pas documentée.',
    );
  }
}
