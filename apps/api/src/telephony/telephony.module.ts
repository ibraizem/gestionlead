import { Module } from '@nestjs/common';
import { MockProvider, MockProviderOptions } from './mock.provider.js';
import { PbxProvider } from './pbx.provider.js';
import { TelephonyProvider } from './telephony.provider.js';
import { UriScheme, UriSchemeProvider } from './uri-scheme.provider.js';

function readIntegerEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} doit être un entier positif ou nul.`);
  }
  return value;
}

function readRateEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${name} doit être compris entre 0 et 1.`);
  }
  return value;
}

function createMockOptions(): MockProviderOptions {
  return {
    ringingDelay: {
      minMs: readIntegerEnv('MOCK_RING_DELAY_MIN_MS', 250),
      maxMs: readIntegerEnv('MOCK_RING_DELAY_MAX_MS', 800),
    },
    outcomeDelay: {
      minMs: readIntegerEnv('MOCK_OUTCOME_DELAY_MIN_MS', 700),
      maxMs: readIntegerEnv('MOCK_OUTCOME_DELAY_MAX_MS', 1800),
    },
    answerRate: readRateEnv('MOCK_ANSWER_RATE', 0.65),
    voicemailRate: readRateEnv('MOCK_VOICEMAIL_RATE', 0.15),
    failureRate: readRateEnv('MOCK_FAILURE_RATE', 0.02),
  };
}

function createTelephonyProvider(): TelephonyProvider {
  const providerName = (process.env.TELEPHONY_PROVIDER || 'mock').trim().toLowerCase();
  switch (providerName) {
    case 'mock':
      return new MockProvider(createMockOptions());
    case 'uri': {
      const scheme = (process.env.URI_SCHEME || 'tel').trim().toLowerCase();
      if (scheme !== 'tel' && scheme !== 'sip') {
        throw new Error('URI_SCHEME doit valoir "tel" ou "sip".');
      }
      const transport = (process.env.SIP_TRANSPORT || '').trim().toLowerCase();
      if (transport && !['udp', 'tcp', 'tls'].includes(transport)) {
        throw new Error('SIP_TRANSPORT doit valoir "udp", "tcp" ou "tls".');
      }
      return new UriSchemeProvider(
        scheme as UriScheme,
        process.env.SIP_DOMAIN?.trim() || '',
        process.env.SIP_PORT?.trim() || '',
        process.env.SIP_TRANSPORT?.trim().toLowerCase() || '',
        process.env.SIP_DIAL_PREFIX?.trim() || '',
      );
    }
    case 'pbx':
      return new PbxProvider();
    default:
      throw new Error('TELEPHONY_PROVIDER doit valoir "mock", "uri" ou "pbx".');
  }
}

@Module({
  providers: [{ provide: TelephonyProvider, useFactory: createTelephonyProvider }],
  exports: [TelephonyProvider],
})
export class TelephonyModule {}
