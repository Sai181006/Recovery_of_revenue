import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseRuntimeConfig } from '../src/config.ts';
import { defaultPolicy } from '../src/default-policy.ts';
import { MerchantExperience } from '../src/experience.ts';
import { normalizeFailure } from '../src/normalize.ts';
import { Pipeline } from '../src/pipeline.ts';
import { Store } from '../src/store.ts';
import type { RecoveryEvent } from '../src/types.ts';
import { WebhookProcessor, redact } from '../src/webhook.ts';

// Each test pins a bug found by stress testing. All events are synthetic.
// India is UTC+05:30, so 12:00Z is 17:30 there and quiet hours are 15:30Z to 02:30Z.
const caseId = 'merchant_demo:sub_foundation';
const event = (
  eventId: string,
  type: RecoveryEvent['type'],
  occurredAt: string,
  extra: Partial<RecoveryEvent> = {},
): RecoveryEvent => ({
  schemaVersion: '1.0',
  eventId,
  merchantId: 'merchant_demo',
  subscriptionId: 'sub_foundation',
  customerRef: 'customer_foundation',
  type,
  occurredAt,
  receivedAt: occurredAt,
  amountMinor: 129900,
  currency: 'INR',
  consent: true,
  suppressed: false,
  contactAvailable: true,
  identityConsistent: true,
  ...(type === 'subscription.pending' || type === 'subscription.halted'
    ? { rawFailure: { source: 'customer', reason: 'insufficient_funds' } }
    : {}),
  ...extra,
});
const setup = () => {
  const store = new Store();
  const pipeline = new Pipeline(store, defaultPolicy);
  return { store, pipeline, service: new MerchantExperience(store) };
};
const credited = (store: Store) =>
  store.view(caseId).outcomes.reduce((sum, o) => sum + (o.recoveredAmountMinor ?? 0), 0);

test('every documented recurring card reason is recognised with every documented source', () => {
  const { reasons } = JSON.parse(
    readFileSync('fixtures/razorpay-documented-reasons.json', 'utf8'),
  ) as { reasons: Record<string, string[]> };
  assert.equal(Object.keys(reasons).length, 50);
  for (const [reason, sources] of Object.entries(reasons))
    for (const source of sources) {
      const failure = normalizeFailure({ reason, source });
      assert.equal(failure.confidence, 'high', `${reason} from ${source}`);
      assert.equal(failure.contradictory, false, `${reason} from ${source}`);
    }
  assert.equal(normalizeFailure({ reason: 'constructor' }).ownership, 'unknown');
  assert.equal(normalizeFailure({ reason: 'made_up' }).remedy, 'manual_review');
  assert.equal(normalizeFailure({ reason: 'card_expired', source: 'gateway' }).contradictory, true);
});

test('a deliberate customer choice goes to a person, never to a reminder', () => {
  const { pipeline } = setup();
  const view = pipeline.process(
    event('evt_opted_out', 'subscription.pending', '2026-08-20T12:00:00.000Z', {
      rawFailure: { source: 'customer', reason: 'payment_declined' },
    }),
  );
  assert.equal(view.decisions[0]!.selectedAction, 'ESCALATE_TO_MERCHANT');
});

for (const restart of ['subscription.resumed', 'subscription.activated'] as const)
  test(`${restart} alone is not a recovery, and the next cycle's charge is not credited`, () => {
    const { store, pipeline } = setup();
    pipeline.process(event('evt_fail', 'subscription.halted', '2026-08-20T12:00:00.000Z'));
    let view = pipeline.process(event('evt_restart', restart, '2026-08-22T12:00:00.000Z'));
    assert.notEqual(view.case!.state, 'RECOVERED');
    assert.equal(view.decisions.at(-1)!.selectedAction, 'WAIT', 'stops chasing the customer');
    view = pipeline.process(event('evt_next', 'subscription.charged', '2026-09-20T12:00:00.000Z'));
    assert.equal(view.case!.state, 'CLOSED_UNPAID');
    assert.equal(credited(store), 0);
    view = pipeline.process(event('evt_again', 'subscription.pending', '2026-10-20T12:00:00.000Z'));
    assert.equal(view.case!.episode, 2);
    assert.equal(view.case!.reactivatedAt, undefined);
  });

test('a payment that restarts billing is credited in either delivery order', () => {
  for (const order of [
    ['subscription.activated', 'subscription.charged'],
    ['subscription.charged', 'subscription.activated'],
  ] as const) {
    const { store, pipeline } = setup();
    pipeline.process(event('evt_fail', 'subscription.halted', '2026-08-20T12:00:00.000Z'));
    order.forEach((type, i) =>
      pipeline.process(event(`evt_${i}`, type, `2026-08-22T12:00:0${i}.000Z`)),
    );
    assert.equal(store.getCase(caseId)!.state, 'RECOVERED');
    assert.equal(credited(store), 129900);
  }
});

test('merchant suppression survives a recovery and the next billing cycle', () => {
  const { pipeline, service } = setup();
  pipeline.process(event('evt_1', 'subscription.pending', '2026-08-20T12:00:00.000Z'));
  service.suppress(caseId, 'merchant_admin', '2026-08-20T13:00:00.000Z');
  pipeline.process(event('evt_2', 'subscription.charged', '2026-08-21T12:00:00.000Z'));
  const view = pipeline.process(event('evt_3', 'subscription.pending', '2026-09-20T12:00:00.000Z'));
  assert.equal(view.decisions.at(-1)!.selectedAction, 'SUPPRESS');
  assert.equal(view.outbox.length, 1);

  assert.throws(() => service.allowContact(caseId, 'merchant_operator'), /forbidden/);
  service.allowContact(caseId, 'merchant_admin');
  assert.throws(() => service.allowContact(caseId, 'merchant_admin'), /not suppressed/);
  const after = pipeline.process(
    event('evt_4', 'subscription.pending', '2026-09-22T12:00:00.000Z'),
  );
  assert.equal(after.decisions.at(-1)!.selectedAction, 'SEND_GENTLE_REMINDER');
});

test('a wait caused by quiet hours is looked at again when they end', () => {
  const { store, pipeline } = setup();
  const view = pipeline.process(
    event('evt_night', 'subscription.pending', '2026-08-20T18:10:00.000Z'), // 23:40 in India
  );
  assert.equal(view.decisions[0]!.selectedAction, 'WAIT');
  assert.equal(pipeline.runDueWakeups('2026-08-21T02:29:00.000Z'), 0, 'not before 08:00');
  assert.equal(pipeline.runDueWakeups('2026-08-21T02:30:00.000Z'), 1);
  assert.equal(pipeline.runDueWakeups('2026-08-21T02:31:00.000Z'), 0, 'runs once');
  const after = store.view(caseId);
  assert.equal(after.decisions.at(-1)!.selectedAction, 'SEND_GENTLE_REMINDER');
  assert.equal(after.outbox.length, 1);
});

test('a wait caused by the cooldown resumes after it, and still respects the cap', () => {
  const { store, pipeline } = setup();
  pipeline.process(event('evt_a', 'subscription.pending', '2026-08-20T12:00:00.000Z'));
  pipeline.process(event('evt_b', 'subscription.pending', '2026-08-20T14:00:00.000Z'));
  assert.equal(pipeline.runDueWakeups('2026-08-21T11:59:00.000Z'), 0);
  assert.equal(pipeline.runDueWakeups('2026-08-21T12:00:00.000Z'), 1);
  assert.equal(store.getCase(caseId)!.contactCount, 2);
  pipeline.process(event('evt_c', 'subscription.pending', '2026-08-23T12:00:00.000Z'));
  assert.equal(pipeline.runDueWakeups('2027-01-01T12:00:00.000Z'), 0, 'cap never wakes');
});

test('a payment or an opt-out cancels the pending wakeup', () => {
  for (const stop of ['pay', 'suppress']) {
    const { store, pipeline, service } = setup();
    pipeline.process(event('evt_n', 'subscription.pending', '2026-08-20T18:10:00.000Z'));
    if (stop === 'pay')
      pipeline.process(event('evt_p', 'subscription.charged', '2026-08-20T19:00:00.000Z'));
    else service.suppress(caseId, 'merchant_admin', '2026-08-20T19:00:00.000Z');
    assert.equal(pipeline.runDueWakeups('2026-08-21T12:00:00.000Z'), 0);
    assert.equal(store.view(caseId).outbox.length, 0);
  }
});

test('a crash while running a wakeup keeps it for the next tick', () => {
  const { store, pipeline } = setup();
  pipeline.process(event('evt_n', 'subscription.pending', '2026-08-20T18:10:00.000Z'));
  const saveDecision = store.saveDecision.bind(store);
  store.saveDecision = () => {
    throw new Error('simulated disk failure');
  };
  assert.throws(() => pipeline.runDueWakeups('2026-08-21T12:00:00.000Z'));
  store.saveDecision = saveDecision;
  assert.equal(pipeline.runDueWakeups('2026-08-21T12:00:00.000Z'), 1);
  assert.equal(store.view(caseId).outbox.length, 1);
});

test('default quiet hours follow India time and the time zone is configurable', () => {
  const action = (at: string) =>
    setup().pipeline.process(event('evt_q', 'subscription.pending', at)).decisions[0]!
      .selectedAction;
  assert.equal(action('2026-08-20T17:30:00.000Z'), 'WAIT'); // 23:00 in India
  assert.equal(action('2026-08-20T03:30:00.000Z'), 'SEND_GENTLE_REMINDER'); // 09:00 in India
  assert.equal(
    parseRuntimeConfig({ POLICY_TIMEZONE: 'Asia/Singapore' }).timezone,
    'Asia/Singapore',
  );
  assert.throws(() => parseRuntimeConfig({ POLICY_TIMEZONE: 'Mars/Base' }), /configuration/);
});

test('a manual override obeys the contact limits and counts towards them', () => {
  const { store, pipeline, service } = setup();
  pipeline.process(event('evt_o', 'subscription.pending', '2026-08-20T12:00:00.000Z'));
  const send = (at: string) =>
    service.override(caseId, 'SEND_GENTLE_REMINDER', 'merchant_admin', at);
  assert.throws(() => send('2026-08-20T17:30:00.000Z'), /contact limits/); // night and cooldown
  assert.throws(() => send('2026-08-21T11:00:00.000Z'), /contact limits/); // cooldown
  assert.equal(send('2026-08-21T12:00:00.000Z').case.contactCount, 2);
  assert.equal(store.view(caseId).outbox.length, 2);
});

test('the merchant is told once per reason, not on every retry', () => {
  const { pipeline } = setup();
  const unknown = { rawFailure: { source: 'gateway', reason: 'payment_failed' } };
  for (const day of [20, 21, 22, 23])
    pipeline.process(
      event(`evt_${day}`, 'subscription.pending', `2026-08-${day}T12:00:00.000Z`, unknown),
    );
  const view = pipeline.process(
    event('evt_halt', 'subscription.halted', '2026-08-24T12:00:00.000Z'),
  );
  assert.equal(view.outbox.length, 2, 'one for the unknown failure, one for the halt');
});

test("Razorpay's sample shape without payment details reaches the merchant", () => {
  const store = new Store();
  const processor = new WebhookProcessor(store, new Pipeline(store, defaultPolicy), 'k', {
    merchantId: 'merchant_demo',
    consent: true,
    suppressed: false,
    contactAvailable: true,
    trustedUpdateLinkAvailable: false,
  });
  const raw = Buffer.from(
    JSON.stringify({
      event: 'subscription.pending',
      contains: ['subscription'],
      created_at: Date.parse('2026-08-20T12:00:00.000Z') / 1000,
      payload: { subscription: { entity: { id: 'sub_foundation', customer_id: 'cust_1' } } },
    }),
  );
  processor.process(
    raw,
    {
      'x-razorpay-event-id': 'evt_shape',
      'x-razorpay-signature': createHmac('sha256', 'k').update(raw).digest('hex'),
    },
    '2026-08-20T12:00:00.000Z',
  );
  const decision = store.view(caseId).decisions[0]!;
  assert.equal(decision.selectedAction, 'ESCALATE_TO_MERCHANT');
  assert.equal(decision.reasonCodes[0], 'FAILURE_DETAILS_MISSING');
});

test('names, addresses, notes and contact details in free text are not stored', () => {
  assert.deepEqual(
    redact({
      customer: { name: 'Asha Rao', address: '12 MG Road' },
      notes: { who: 'Asha' },
      error_description: 'Declined for asha@example.invalid on +91 98765 43210',
      plan_name: 'kept',
    }),
    {
      customer: { name: '[REDACTED]', address: '[REDACTED]' },
      notes: '[REDACTED]',
      error_description: 'Declined for [REDACTED_EMAIL] on [REDACTED_PHONE]',
      plan_name: 'kept',
    },
  );
});

test('the dashboard reads the release gate result instead of assuming it passed', () => {
  assert.match(readFileSync('public/app.js', 'utf8'), /releaseGate\.passed\?'✓ Critical/);
});
