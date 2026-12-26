import assert from 'node:assert/strict';
import test from 'node:test';
import { createApplication } from '../src/application.ts';
import { Store } from '../src/store.ts';
import type { RecoveryEvent } from '../src/types.ts';

const HISTORIES = 1500;
const REPLIES = [
  'salary friday ko kar dunga',
  'will pay tomorrow',
  'stop messaging me',
  'already paid',
  'new card add karna hai',
  'galat hai',
  'ok',
  '31 tareekh tak kar dunga',
  '2 din baad de dunga',
];
const EVENTS: RecoveryEvent['type'][] = [
  'subscription.pending',
  'subscription.pending',
  'subscription.halted',
  'subscription.charged',
  'subscription.paused',
  'subscription.resumed',
];
const HOUR = 3_600_000;
const inIndia = (ms: number) => new Date(ms + 5.5 * HOUR);

test('no random mix of payment events, replies and timers breaks a contact rule', () => {
  let seed = 7; // fixed, so every run checks the same histories
  const random = (n: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return Math.floor(seed / 65536) % n;
  };
  const id = 'm:s';
  const waiting = new Set<string>();
  let replies = 0;
  let messages = 0;
  for (let h = 0; h < HISTORIES; h++) {
    let now = Date.parse('2026-02-25T00:00:00Z');
    const app = createApplication({
      repository: new Store(),
      clock: { now: () => new Date(now).toISOString() },
    });
    for (let i = 0; i < 14; i++) {
      now += random(30) * HOUR + random(60) * 60_000;
      const at = new Date(now).toISOString();
      const before = i ? app.repository.getCase(id) : undefined;
      const sent = i ? app.repository.view(id).outbox.length : 0;
      const optedOut = i > 0 && app.repository.isSuppressed(id);
      const step = random(3);
      if (step === 0 || !i) {
        app.pipeline.process({
          schemaVersion: '1.0',
          eventId: `e${i}`,
          merchantId: 'm',
          subscriptionId: 's',
          customerRef: 'c',
          type: i ? EVENTS[random(6)]! : EVENTS[0]!,
          occurredAt: at,
          receivedAt: at,
          amountMinor: 100,
          currency: 'INR',
          consent: random(5) > 0,
          suppressed: false,
          contactAvailable: true,
          trustedUpdateLinkAvailable: random(2) === 0,
          rawFailure: {
            source: 'customer',
            reason: random(2) ? 'insufficient_funds' : 'card_expired',
          },
        });
      } else if (step === 1) {
        const text = REPLIES[random(REPLIES.length)]!;
        const view = app.replies.receive(id, `r${i}`, text, 'merchant_admin', at);
        replies++;
        waiting.add(String(view.audit.filter((a) => a.kind === 'REPLY_RECEIVED').at(-1)!.detail.step)); // prettier-ignore
        assert.ok(
          view.case.state !== 'RECOVERED' || before!.state === 'RECOVERED',
          'a reply closed a case',
        );
      } else app.pipeline.runDueWakeups(at);

      const view = app.repository.view(id);
      assert.ok(view.case!.contactCount <= 2, 'contact cap');
      for (const item of view.outbox.slice(sent)) {
        if (item.action === 'ESCALATE_TO_MERCHANT') continue; // goes to the merchant
        messages++;
        const hour = inIndia(now).getUTCHours();
        assert.ok(!optedOut, 'contact after an opt-out');
        assert.ok(hour >= 8 && hour < 21, 'contact in quiet hours');
        if (before?.promisedOn && before.episode === view.case!.episode)
          assert.ok(
            inIndia(now).toISOString().slice(0, 10) > before.promisedOn,
            'contact before the promised day has passed',
          );
      }
    }
    app.repository.close();
  }
  // The check means nothing if the histories never reach the interesting paths.
  assert.equal(waiting.size, 5, 'every kind of step is reached');
  assert.ok(messages > 500, `only ${messages} customer messages`);
  assert.equal(replies, 6765);
});
