export const ACTIONS = [
  'WAIT',
  'SEND_GENTLE_REMINDER',
  'SEND_ACTION_REQUIRED',
  'SURFACE_PAYMENT_UPDATE_LINK',
  'ESCALATE_TO_MERCHANT',
  'SUPPRESS',
] as const;
export type Action = (typeof ACTIONS)[number];
export type SubscriptionState =
  'unknown' | 'pending' | 'active' | 'halted' | 'cancelled' | 'paused';
export type CaseState =
  | 'OPEN_PENDING'
  | 'OPEN_HALTED'
  | 'RECOVERED'
  | 'CLOSED_CANCELLED'
  /** Billing restarted, but the failed charge itself was never paid. */
  | 'CLOSED_UNPAID'
  | 'SUPPRESSED'
  | 'AMBIGUOUS';
export type RawFailure = {
  code?: string;
  description?: string;
  field?: string;
  source?: string;
  step?: string;
  reason?: string;
  metadata?: Record<string, unknown>;
};
export type RecoveryEvent = {
  schemaVersion: '1.0';
  eventId: string;
  merchantId: string;
  subscriptionId: string;
  customerRef: string;
  type:
    | 'subscription.pending'
    | 'subscription.charged'
    | 'subscription.halted'
    | 'subscription.cancelled'
    | 'subscription.paused'
    | 'subscription.resumed'
    | 'subscription.activated'
    | 'invalid';
  occurredAt: string;
  receivedAt: string;
  amountMinor: number;
  currency: string;
  consent: boolean;
  suppressed: boolean;
  contactAvailable: boolean;
  retryAt?: string;
  trustedUpdateLinkAvailable?: boolean;
  identityConsistent?: boolean;
  rawFailure?: RawFailure;
};
export type Policy = {
  schemaVersion: '1.0';
  merchantId: string;
  version: string;
  timezone: string;
  quietHours: { start: number; end: number };
  cooldownHours: number;
  maxContactsPerCase: number;
  minimumAmountMinor: number;
  channels: { simulatedEmail: boolean };
  allowUpdateLink: boolean;
};
export type NormalizedFailure = {
  ownership: 'customer' | 'merchant' | 'issuer_or_gateway' | 'razorpay' | 'unknown';
  remedy:
    | 'wait_for_platform_retry'
    | 'fund_account'
    | 'update_method'
    | 'retry_checkout'
    | 'fix_integration'
    | 'manual_review'
    | 'no_action';
  confidence: 'high' | 'low';
  contradictory: boolean;
  raw: RawFailure;
};
export type RecoveryCase = {
  id: string;
  merchantId: string;
  subscriptionId: string;
  customerRef: string;
  state: CaseState;
  subscriptionState: SubscriptionState;
  stateOccurredAt: string;
  amountMinor: number;
  currency: string;
  contactCount: number;
  lastContactAt?: string;
  latestEventId: string;
  /** Increments each time a new failure reopens a previously recovered case. */
  episode?: number;
  /** When billing restarted without a payment (activated or resumed). */
  reactivatedAt?: string;
  /** Reason already escalated in this episode, so retries do not alert the merchant again. */
  escalatedReason?: string;
  /** Day the customer said they would pay (YYYY-MM-DD), in this episode. Holds contact until it passes. */
  promisedOn?: string;
  failure?: NormalizedFailure;
};
export type Decision = {
  id: string;
  caseId: string;
  eventId: string;
  policyVersion: string;
  decidedAt: string;
  eligibleActions: Action[];
  selectedAction: Action;
  prohibitedActions: Action[];
  reasonCodes: string[];
  selectorVersion: string;
  selectionSource?: 'advisor' | 'deterministic_fallback' | 'advisor_abstention';
  rationale?: string;
  confidence?: number | null;
  advisorName?: string;
  advisorVersion?: string;
  advisorConfigVersion?: string;
  inputHash?: string;
  outputHash?: string;
  validationError?: string;
};
export type AuditEvent = {
  id: string;
  caseId: string;
  eventId: string;
  at: string;
  kind:
    | 'EVENT_RECEIVED'
    | 'DUPLICATE_IGNORED'
    | 'PROJECTION_UPDATED'
    | 'STALE_EVENT_IGNORED'
    | 'ROUTINE_EVENT_IGNORED'
    | 'EPISODE_OPENED'
    | 'DECISION_RECORDED'
    | 'OUTBOX_ENQUEUED'
    | 'OUTCOME_RECORDED'
    | 'CASE_SUPPRESSED'
    | 'CONTACT_ALLOWED'
    | 'REPLY_RECEIVED'
    | 'WAKEUP_SCHEDULED'
    | 'WAKEUP_RUN'
    | 'OVERRIDE_RECORDED'
    | 'DELIVERY_UPDATED';
  detail: Record<string, unknown>;
};
export type Outcome = {
  id: string;
  caseId: string;
  eventId: string;
  status: 'OPEN' | 'RECOVERED' | 'CANCELLED' | 'UNPAID' | 'SUPPRESSED';
  occurredAt: string;
  recoveredAmountMinor?: number;
  attribution: 'none' | 'platform_or_spontaneous';
};
export type Expected = {
  caseState: CaseState;
  eligibleActions: Action[];
  acceptableSelectedActions: Action[];
  prohibitedActions: Action[];
  outboxCount: number;
};
export type Scenario = {
  id: string;
  description: string;
  now: string;
  events: RecoveryEvent[];
  expected: Expected;
};
