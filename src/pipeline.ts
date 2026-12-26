import { createHash } from 'node:crypto';
import { advise, type Advisor } from './advisor.ts';
import { preview } from './experience.ts';
import { normalizeFailure } from './normalize.ts';
import { evaluate, isContact, nextCheckAt, prohibited, selectAction } from './policy.ts';
import {
  noopTelemetry,
  repositoryDelivery,
  type Clock,
  type DeliveryExecutor,
  type CaseView,
  type RecoveryRepository,
  type Telemetry,
} from './ports.ts';
import type {
  AuditEvent,
  CaseState,
  Decision,
  Outcome,
  Policy,
  RecoveryCase,
  RecoveryEvent,
} from './types.ts';
const rank: Record<string, number> = {
  unknown: 0,
  pending: 1,
  paused: 2,
  halted: 3,
  active: 4,
  cancelled: 5,
};
const CLOSED = new Set<CaseState>(['RECOVERED', 'CLOSED_CANCELLED', 'CLOSED_UNPAID']);
/**
 * A charge this soon after billing restarts is taken as the payment that restarted it.
 * A later one is the next cycle: Razorpay does not charge invoices already generated.
 */
const REACTIVATION_SETTLE_MS = 24 * 3_600_000;
/** Subscription states that indicate a failure (or unverifiable input) worth a case. */
const OPENS_CASE = new Set<string>(['pending', 'halted', 'unknown']);
const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 20);
export class Pipeline {
  readonly store: RecoveryRepository;
  readonly policy: Policy;
  readonly advisor: Advisor | undefined;
  readonly clock: Clock | undefined;
  readonly delivery: DeliveryExecutor;
  readonly telemetry: Telemetry;
  constructor(
    store: RecoveryRepository,
    policy: Policy,
    advisor?: Advisor,
    clock?: Clock,
    delivery = repositoryDelivery(store),
    telemetry = noopTelemetry,
  ) {
    this.store = store;
    this.policy = policy;
    this.advisor = advisor;
    this.clock = clock;
    this.delivery = delivery;
    this.telemetry = telemetry;
  }
  /**
   * Processes one event atomically. Returns the case view; `case` is undefined
   * when the event was routine (e.g. a normal monthly charge with no open failure).
   */
  process(e: RecoveryEvent, at?: string): CaseView {
    return this.store.transaction(() => this.processInTransaction(e, at));
  }
  private processInTransaction(e: RecoveryEvent, at?: string): CaseView {
    const now = at ?? this.clock?.now() ?? e.receivedAt;
    const caseId = `${e.merchantId}:${e.subscriptionId}`;
    this.addAudit(caseId, e, 'EVENT_RECEIVED', {});
    if (!this.store.ingest(e)) {
      this.addAudit(caseId, e, 'DUPLICATE_IGNORED', {});
      this.telemetry.record('event.duplicate', { eventId: e.eventId, caseId });
      return this.store.view(caseId);
    }
    const old = this.store.getCase(caseId);
    const nextSub = this.subState(e);
    const hasOpenCase = old !== undefined && !CLOSED.has(old.state);
    // Only failures open a case. A charge, resume, pause or cancel with nothing
    // open is normal subscription traffic, not a recovery, and is never credited.
    if (!hasOpenCase && !OPENS_CASE.has(nextSub)) {
      this.addAudit(caseId, e, 'ROUTINE_EVENT_IGNORED', { incoming: nextSub });
      this.telemetry.record('event.routine', { eventId: e.eventId, caseId });
      return this.store.view(caseId);
    }
    const newer = !old || new Date(e.occurredAt) > new Date(old.stateOccurredAt);
    // A strictly newer failure after a recovery is a new billing-cycle failure:
    // it opens a fresh episode instead of being discarded as a regression.
    const reopening = Boolean(
      old &&
      newer &&
      OPENS_CASE.has(nextSub) &&
      (old.state === 'RECOVERED' || old.state === 'CLOSED_UNPAID' || old.reactivatedAt),
    );
    const stale = Boolean(
      old &&
      !reopening &&
      (new Date(e.occurredAt) < new Date(old.stateOccurredAt) ||
        old.state === 'CLOSED_CANCELLED' ||
        // Razorpay timestamps have one-second precision, so rank only breaks ties.
        (!newer && (rank[nextSub] ?? 0) < (rank[old.subscriptionState] ?? 0)) ||
        (old.state === 'SUPPRESSED' && !['active', 'cancelled'].includes(nextSub))),
    );
    let c: RecoveryCase;
    if (old && stale) {
      c = old;
      this.addAudit(caseId, e, 'STALE_EVENT_IGNORED', {
        incoming: nextSub,
        current: old.subscriptionState,
        preservedSuppression: old.state === 'SUPPRESSED',
      });
    } else {
      const failure = e.rawFailure
        ? normalizeFailure(e.rawFailure)
        : reopening
          ? undefined
          : old?.failure;
      const restarted = e.type === 'subscription.activated' || e.type === 'subscription.resumed';
      const reactivatedAt = restarted
        ? (old?.reactivatedAt ?? e.occurredAt)
        : reopening
          ? undefined
          : old?.reactivatedAt;
      const paidNextCycleOnly =
        e.type === 'subscription.charged' &&
        reactivatedAt !== undefined &&
        Date.parse(e.occurredAt) - Date.parse(reactivatedAt) > REACTIVATION_SETTLE_MS;
      const state =
        restarted && old
          ? old.state
          : paidNextCycleOnly
            ? 'CLOSED_UNPAID'
            : this.caseState(e, nextSub, failure?.contradictory ?? false);
      const episode = (old?.episode ?? 1) + (reopening ? 1 : 0);
      if (reopening) this.addAudit(caseId, e, 'EPISODE_OPENED', { episode });
      c = {
        id: caseId,
        merchantId: e.merchantId,
        subscriptionId: e.subscriptionId,
        customerRef: e.customerRef,
        state,
        subscriptionState: nextSub,
        stateOccurredAt: e.occurredAt,
        amountMinor: e.amountMinor || old?.amountMinor || 0,
        currency: e.currency,
        // Contact caps are per episode; lastContactAt is kept so the cooldown still applies.
        contactCount: reopening ? 0 : (old?.contactCount ?? 0),
        latestEventId: e.eventId,
        episode,
        ...(old?.lastContactAt ? { lastContactAt: old.lastContactAt } : {}),
        ...(failure ? { failure } : {}),
        ...(reactivatedAt ? { reactivatedAt } : {}),
        ...(old?.escalatedReason && !reopening ? { escalatedReason: old.escalatedReason } : {}),
        ...(old?.promisedOn && !reopening ? { promisedOn: old.promisedOn } : {}),
      };
      this.store.saveCase(c);
      this.addAudit(caseId, e, 'PROJECTION_UPDATED', { state });
    }
    return this.decide(c, e, now, { stale, wasRecovered: old?.state === 'RECOVERED' });
  }
  /**
   * Looks again at cases whose wait is over. Each one goes through the same policy as a
   * new event, so consent, caps, quiet hours and suppression are all checked afresh.
   */
  runDueWakeups(now: string, limit = 100): number {
    let ran = 0;
    for (const due of this.store.dueWakeups(now, limit))
      this.store.transaction(() => {
        const c = this.store.getCase(due.caseId);
        const source = c && this.store.getEvent(c.latestEventId);
        this.store.clearWakeup(due.caseId);
        if (!c || !source) return;
        const e = { ...source, eventId: `wake:${due.caseId}:${due.wakeAt}`, receivedAt: now };
        this.addAudit(c.id, e, 'WAKEUP_RUN', { dueAt: due.wakeAt });
        this.decide(c, e, now, { stale: false, wasRecovered: c.state === 'RECOVERED' });
        ran++;
      });
    return ran;
  }
  private decide(
    c: RecoveryCase,
    event: RecoveryEvent,
    now: string,
    context: { stale: boolean; wasRecovered: boolean },
  ): CaseView {
    const caseId = c.id;
    const { stale } = context;
    // An opt-out outlives the billing cycle it was made in.
    const e = this.store.isSuppressed(caseId) ? { ...event, suppressed: true } : event;
    let result = evaluate(c, e, this.policy, now);
    // A stale event changes nothing, so it must not trigger new outward actions.
    if (stale && result.eligible.some((a) => a !== 'WAIT' && a !== 'SUPPRESS'))
      result = { eligible: ['WAIT'], reasons: ['STALE_EVENT_NO_NEW_ACTION'] };
    // One alert per reason per episode: Razorpay repeats the event on every retry.
    if (
      selectAction(result.eligible) === 'ESCALATE_TO_MERCHANT' &&
      c.escalatedReason === result.reasons[0]
    )
      result = { eligible: ['WAIT'], reasons: ['ALREADY_ESCALATED'] };
    const fallback = selectAction(result.eligible),
      advisory = advise(c, result.eligible, this.policy, fallback, this.advisor),
      selected = advisory.selectedAction;
    const d: Decision = {
      id: `dec_${hash(e.eventId)}`,
      caseId,
      eventId: e.eventId,
      policyVersion: this.policy.version,
      decidedAt: now,
      eligibleActions: result.eligible,
      selectedAction: selected,
      prohibitedActions: prohibited(result.eligible),
      reasonCodes: [...result.reasons, ...advisory.reasonCodes],
      selectorVersion: this.advisor ? 'advisor-gate-v1' : 'fixed-v1',
      selectionSource: advisory.source,
      rationale: advisory.rationale,
      confidence: advisory.confidence,
      inputHash: advisory.inputHash,
      ...(advisory.advisorName ? { advisorName: advisory.advisorName } : {}),
      ...(advisory.advisorVersion ? { advisorVersion: advisory.advisorVersion } : {}),
      ...(advisory.configVersion ? { advisorConfigVersion: advisory.configVersion } : {}),
      ...(advisory.outputHash ? { outputHash: advisory.outputHash } : {}),
      ...(advisory.validationError ? { validationError: advisory.validationError } : {}),
    };
    this.store.saveDecision(d);
    this.addAudit(caseId, e, 'DECISION_RECORDED', {
      selected,
      eligible: result.eligible,
      selectionSource: advisory.source,
      validationError: advisory.validationError ?? null,
    });
    if (isContact(selected) || selected === 'ESCALATE_TO_MERCHANT') {
      const key = `${caseId}:${e.eventId}:${selected}`;
      this.delivery.enqueue({
        id: `out_${hash(key)}`,
        key,
        caseId,
        action: selected,
        payload: { simulated: true, message: preview(selected) },
      });
      if (isContact(selected)) {
        c = { ...c, contactCount: c.contactCount + 1, lastContactAt: now };
        this.store.saveCase(c);
      } else if (result.reasons[0]) {
        c = { ...c, escalatedReason: result.reasons[0] };
        this.store.saveCase(c);
      }
      this.addAudit(caseId, e, 'OUTBOX_ENQUEUED', { selected });
    }
    if (!stale) {
      this.store.clearWakeup(caseId);
      const wakeAt =
        selected === 'WAIT' ? nextCheckAt(c, e, this.policy, now, result.reasons) : undefined;
      if (wakeAt) {
        this.store.scheduleWakeup(caseId, wakeAt);
        this.addAudit(caseId, e, 'WAKEUP_SCHEDULED', { wakeAt, reason: result.reasons[0] });
      }
    }
    const status: Outcome['status'] =
      c.state === 'RECOVERED'
        ? 'RECOVERED'
        : c.state === 'CLOSED_CANCELLED'
          ? 'CANCELLED'
          : c.state === 'CLOSED_UNPAID'
            ? 'UNPAID'
            : selected === 'SUPPRESS'
              ? 'SUPPRESSED'
              : 'OPEN';
    // Credit an amount only on the event that moves an open case to RECOVERED.
    const recoveredNow = status === 'RECOVERED' && !stale && !context.wasRecovered;
    const o: Outcome = {
      id: `outcome_${hash(e.eventId)}`,
      caseId,
      eventId: e.eventId,
      status,
      occurredAt: now,
      attribution: recoveredNow ? 'platform_or_spontaneous' : 'none',
      ...(recoveredNow ? { recoveredAmountMinor: c.amountMinor } : {}),
    };
    this.store.outcome(o);
    this.addAudit(caseId, e, 'OUTCOME_RECORDED', { status });
    this.telemetry.record('event.processed', {
      eventId: e.eventId,
      caseId,
      selectedAction: selected,
    });
    return this.store.view(caseId);
  }
  private subState(e: RecoveryEvent) {
    return (
      {
        'subscription.pending': 'pending',
        'subscription.charged': 'active',
        'subscription.halted': 'halted',
        'subscription.cancelled': 'cancelled',
        'subscription.paused': 'paused',
        'subscription.resumed': 'active',
        'subscription.activated': 'active',
        invalid: 'unknown',
      } as const
    )[e.type];
  }
  private caseState(e: RecoveryEvent, s: string, contradictory: boolean): CaseState {
    if (e.type === 'invalid' || e.identityConsistent === false || contradictory) return 'AMBIGUOUS';
    return s === 'pending'
      ? 'OPEN_PENDING'
      : s === 'halted'
        ? 'OPEN_HALTED'
        : s === 'active'
          ? 'RECOVERED'
          : s === 'cancelled'
            ? 'CLOSED_CANCELLED'
            : e.suppressed
              ? 'SUPPRESSED'
              : 'AMBIGUOUS';
  }
  private addAudit(
    caseId: string,
    e: RecoveryEvent,
    kind: AuditEvent['kind'],
    detail: Record<string, unknown>,
  ) {
    this.store.audit({
      id: `aud_${hash(`${e.eventId}:${kind}:${JSON.stringify(detail)}`)}`,
      caseId,
      eventId: e.eventId,
      at: e.receivedAt,
      kind,
      detail,
    });
  }
}
