import { NotImplementedException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MOCK_PROVIDER_OPTIONS,
  MockProvider,
  MockProviderOptions,
} from './mock.provider.js';
import { PbxProvider } from './pbx.provider.js';
import { CallMeta, TelephonyCallEvent } from './telephony.provider.js';
import { UriSchemeProvider } from './uri-scheme.provider.js';

const meta: CallMeta = {
  agentId: 'agent-demo',
  leadId: 'lead-demo',
  campaignId: 'campaign-demo',
};

function createMockProvider(rates: Partial<MockProviderOptions> = {}): MockProvider {
  return new MockProvider(
    {
      ...DEFAULT_MOCK_PROVIDER_OPTIONS,
      ringingDelay: { minMs: 1, maxMs: 1 },
      outcomeDelay: { minMs: 1, maxMs: 1 },
      ...rates,
    },
    () => 0.1,
  );
}

describe('telephony providers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('emits ringing and answered, then ends on hangup with call duration', async () => {
    const provider = createMockProvider({
      answerRate: 1,
      voicemailRate: 0,
      failureRate: 0,
    });
    const events: TelephonyCallEvent[] = [];
    provider.events.subscribe((event) => events.push(event));

    const result = await provider.dial('extension-test', '+32470000000', meta);
    await vi.advanceTimersByTimeAsync(2_002);
    await provider.hangup(result.callId);

    expect(events.map(({ type }) => type)).toEqual(['ringing', 'answered', 'ended']);
    expect(events.at(-1)).toMatchObject({
      type: 'ended',
      callId: result.callId,
      durationSeconds: 2,
      cause: 'agent_hangup',
    });
  });

  it.each([
    { name: 'no answer', rates: { answerRate: 0, voicemailRate: 0, failureRate: 0 }, cause: 'no_answer' },
    { name: 'voicemail', rates: { answerRate: 0, voicemailRate: 0.9, failureRate: 0 }, cause: 'voicemail' },
  ])('ends the mock call with the $name outcome', async ({ rates, cause }) => {
    const provider = createMockProvider(rates);
    const events: TelephonyCallEvent[] = [];
    provider.events.subscribe((event) => events.push(event));

    const result = await provider.dial('extension-test', '+32470000000', meta);
    await vi.advanceTimersByTimeAsync(2);

    expect(events.at(-1)).toMatchObject({
      type: 'ended',
      callId: result.callId,
      durationSeconds: 0,
      cause,
    });
  });

  it('reports simulated provider failures separately from no-answer outcomes', async () => {
    const provider = createMockProvider({
      answerRate: 0,
      voicemailRate: 0,
      failureRate: 1,
    });
    const events: TelephonyCallEvent[] = [];
    provider.events.subscribe((event) => events.push(event));

    await provider.dial('extension-test', '+32470000000', meta);
    await vi.advanceTimersByTimeAsync(2);

    expect(events.at(-1)).toMatchObject({ type: 'failed', cause: 'simulated_failure' });
  });

  it('returns a SIP URI and waits for manual call confirmation', async () => {
    const provider = new UriSchemeProvider('sip', '13.39.202.14', '5060', 'udp', '');
    const events: TelephonyCallEvent[] = [];
    provider.events.subscribe((event) => events.push(event));

    const result = await provider.dial('extension-test', '+32 470 00 00 00', meta);
    expect(result).toMatchObject({
      provider: 'uri',
      manualConfirmationRequired: true,
      dialUri: 'sip:+32470000000@13.39.202.14:5060;transport=udp',
    });
    expect(events).toHaveLength(0);

    provider.confirmAnswered(result.callId);
    provider.confirmEnded(result.callId, 'agent_hangup', 42);
    expect(events.map(({ type }) => type)).toEqual(['answered', 'ended']);
    expect(events.at(-1)).toMatchObject({ durationSeconds: 42, cause: 'agent_hangup' });
  });

  it('does not pretend to control the softphone or an undocumented PBX', async () => {
    const uriProvider = new UriSchemeProvider();
    const result = await uriProvider.dial('extension-test', '+32470000000', meta);
    await expect(uriProvider.hangup(result.callId)).rejects.toBeInstanceOf(NotImplementedException);

    const pbxProvider = new PbxProvider();
    await expect(pbxProvider.dial('extension-test', '+32470000000', meta)).rejects.toBeInstanceOf(
      NotImplementedException,
    );
    await expect(pbxProvider.hangup('pbx-call')).rejects.toBeInstanceOf(NotImplementedException);
  });
});
