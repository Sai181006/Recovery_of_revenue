import { createHash } from 'node:crypto';
import { AppError } from './errors.ts';
import { preview, type MerchantRole } from './experience.ts';
import { evaluate, localDate, nextCheckAt } from './policy.ts';
import type { Clock, DeliveryExecutor, ExistingCaseView, RecoveryRepository } from './ports.ts';
import { REPLY_LABELS, type ReplyFacts, type ReplyReader } from './reply-reader.ts';
import type { Action, AuditEvent, Policy, RecoveryCase, RecoveryEvent } from './types.ts';

export type ReplyStep =
  'STOP_CONTACT' | 'WAIT_FOR_PROMISED_DATE' | 'OFFER_UPDATE_LINK' | 'RECORD_CLAIM' | 'ASK_A_PERSON';
export type ReplyPlan = { step: ReplyStep; reason: string };

export const MAX_REPLY_LENGTH = 1000;
/** A later date than this is not a plan to pay; a person should look. */
const MAX_PROMISE_DAYS = 31;
const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 20);

/**
 * What a reply asks for. The case may still not allow it: ReplyDesk checks the policy.
 * Stopping contact wins over everything, because getting it wrong the other way is worse.
 */
export function planReply(facts: ReplyFacts, today: string): ReplyPlan {
  const { labels, promisedOn } = facts;
  if (labels.includes('opt_out')) return { step: 'STOP_CONTACT', reason: 'REPLY_OPT_OUT' };
  if (labels.includes('dispute')) return { step: 'ASK_A_PERSON', reason: 'REPLY_DISPUTE' };
  if (labels.length === 0) return { step: 'ASK_A_PERSON', reason: 'REPLY_UNCLEAR' };
  if (labels.length > 1) return { step: 'ASK_A_PERSON', reason: 'REPLY_SAYS_SEVERAL_THINGS' };
  if (labels[0] === 'already_paid') return { step: 'RECORD_CLAIM', reason: 'REPLY_CLAIMS_PAID' };
  if (labels[0] === 'new_method')
    return { step: 'OFFER_UPDATE_LINK', reason: 'REPLY_WANTS_NEW_METHOD' };
  if (!promisedOn) return { step: 'ASK_A_PERSON', reason: 'REPLY_PROMISE_WITHOUT_DATE' };
  const days = (Date.parse(promisedOn) - Date.parse(today)) / 86_400_000;
  return days >= 0 && days <= MAX_PROMISE_DAYS
    ? { step: 'WAIT_FOR_PROMISED_DATE', reason: 'REPLY_PROMISE' }
    : { step: 'ASK_A_PERSON', reason: 'REPLY_PROMISE_TOO_FAR' };
}

export class ReplyDesk {
  readonly store: RecoveryRepository;
  readonly policy: Policy;
  readonly clock: Clock;
  readonly delivery: DeliveryExecutor;
  readonly reader: ReplyReader;
  constructor(
    store: RecoveryRepository,
    policy: Policy,
    clock: Clock,
    delivery: DeliveryExecutor,
    reader: ReplyReader,
  ) {
    this.store = store;
    this.policy = policy;
    this.clock = clock;
    this.delivery = delivery;
    this.reader = reader;
  }

  /** Reads a message and says what it asks for. Changes and stores nothing. */
  read(text: unknown, at = this.clock.now()) {
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_REPLY_LENGTH)
      throw new AppError('BAD_REQUEST', 'invalid reply text');
    const today = localDate(at, this.policy);
    let facts: ReplyFacts;
    try {
      facts = this.reader.read(text, today);
      if (facts.labels.some((label) => !REPLY_LABELS.includes(label))) throw new Error('bad label');
    } catch {
      facts = { labels: [] }; // a broken reader must not decide anything
    }
    return { ...facts, ...planReply(facts, today), reader: this.reader.version };
  }

  /**
   * Applies one reply to a case. The text itself is not stored, only the facts read from it.
   * No reply can close a case or credit a payment: only a payment event does that.
   */
  receive(
    caseId: string,
    replyId: unknown,
    text: unknown,
    role: MerchantRole,
    at = this.clock.now(),
  ) {
    if (!['merchant_operator', 'merchant_admin'].includes(role))
      throw new AppError('FORBIDDEN', 'forbidden');
    if (typeof replyId !== 'string' || !/^[\w.:-]{1,100}$/.test(replyId))
      throw new AppError('BAD_REQUEST', 'invalid reply id');
    const { step: asked, reason, ...facts } = this.read(text, at);
    return this.store.transaction(() => {
      const c = this.store.getCase(caseId);
      if (!c) throw new AppError('NOT_FOUND', 'case not found');
      if (!this.store.recordReply(replyId, caseId, at))
        return this.store.view(caseId) as ExistingCaseView; // the same message, delivered twice
      const plan = this.apply(c, { step: asked, reason }, facts, replyId, at);
      this.audit(c, replyId, at, 'REPLY_RECEIVED', { ...facts, ...plan });
      return this.store.view(caseId) as ExistingCaseView;
    });
  }

  private apply(
    c: RecoveryCase,
    plan: ReplyPlan,
    facts: ReplyFacts,
    replyId: string,
    at: string,
  ): ReplyPlan {
    if (plan.step === 'STOP_CONTACT') {
      this.store.suppress(c.id, at);
      this.store.clearWakeup(c.id);
      if (c.state.startsWith('OPEN') || c.state === 'AMBIGUOUS')
        this.store.saveCase({ ...c, state: 'SUPPRESSED' });
      return plan;
    }
    if (plan.step === 'RECORD_CLAIM') {
      this.tellMerchant(c, replyId, plan.reason);
      return plan;
    }
    if (plan.step === 'WAIT_FOR_PROMISED_DATE' && facts.promisedOn) {
      const waiting = { ...c, promisedOn: facts.promisedOn };
      const { event, reasons } = this.check(waiting, at);
      // One promise per failure: a second one is a pattern a person should see.
      if (event && !c.promisedOn && reasons.includes('PROMISE_PENDING')) {
        this.store.saveCase(waiting);
        this.store.clearWakeup(c.id);
        const wakeAt = nextCheckAt(waiting, event, this.policy, at, reasons);
        if (wakeAt) {
          this.store.scheduleWakeup(c.id, wakeAt);
          this.audit(c, replyId, at, 'WAKEUP_SCHEDULED', { wakeAt, reason: 'PROMISE_PENDING' });
        }
        return plan;
      }
      return this.askPerson(c, replyId, 'REPLY_PROMISE_NOT_ACCEPTED');
    }
    if (plan.step === 'OFFER_UPDATE_LINK') {
      const action = 'SURFACE_PAYMENT_UPDATE_LINK';
      if (this.check(c, at).eligible.includes(action)) {
        const key = `reply:${replyId}:${action}`;
        const payload = { simulated: true, message: preview(action) };
        this.delivery.enqueue({ id: `out_${hash(key)}`, key, caseId: c.id, action, payload });
        this.store.saveCase({ ...c, contactCount: c.contactCount + 1, lastContactAt: at });
        return plan;
      }
      return this.askPerson(c, replyId, 'REPLY_LINK_NOT_ALLOWED_NOW');
    }
    return this.askPerson(c, replyId, plan.reason);
  }

  /** The same policy every event goes through, as it stands now. */
  private check(
    c: RecoveryCase,
    at: string,
  ): { event?: RecoveryEvent; eligible: Action[]; reasons: string[] } {
    const source = this.store.getEvent(c.latestEventId);
    if (!source) return { eligible: [], reasons: [] };
    const event = this.store.isSuppressed(c.id) ? { ...source, suppressed: true } : source;
    return { event, ...evaluate(c, event, this.policy, at) };
  }

  private askPerson(c: RecoveryCase, replyId: string, reason: string): ReplyPlan {
    this.tellMerchant(c, replyId, reason);
    return { step: 'ASK_A_PERSON', reason };
  }

  private tellMerchant(c: RecoveryCase, replyId: string, reason: string) {
    const key = `reply:${replyId}:ESCALATE_TO_MERCHANT`;
    this.delivery.enqueue({
      id: `out_${hash(key)}`,
      key,
      caseId: c.id,
      action: 'ESCALATE_TO_MERCHANT',
      payload: { simulated: true, message: null, reason },
    });
  }

  private audit(
    c: RecoveryCase,
    replyId: string,
    at: string,
    kind: AuditEvent['kind'],
    detail: Record<string, unknown>,
  ) {
    const eventId = `reply:${replyId}`;
    this.store.audit({
      id: `aud_${hash(`${c.id}:${eventId}:${kind}`)}`,
      caseId: c.id,
      eventId,
      at,
      kind,
      detail,
    });
  }
}
