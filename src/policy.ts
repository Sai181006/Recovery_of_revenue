import {
  ACTIONS,
  type Action,
  type Policy,
  type RecoveryCase,
  type RecoveryEvent,
} from './types.ts';
const CONTACT: Action[] = [
  'SEND_GENTLE_REMINDER',
  'SEND_ACTION_REQUIRED',
  'SURFACE_PAYMENT_UPDATE_LINK',
];
function quiet(now: string, p: Policy) {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: p.timezone,
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(now)),
  );
  return p.quietHours.start > p.quietHours.end
    ? hour >= p.quietHours.start || hour < p.quietHours.end
    : hour >= p.quietHours.start && hour < p.quietHours.end;
}
/** Blocks that do not go away with time. */
function contactRuledOut(c: RecoveryCase, e: RecoveryEvent, p: Policy) {
  return (
    !e.contactAvailable ||
    !p.channels.simulatedEmail ||
    c.contactCount >= p.maxContactsPerCase ||
    c.amountMinor < p.minimumAmountMinor
  );
}
function inCooldown(c: RecoveryCase, now: string, p: Policy) {
  return (
    c.lastContactAt !== undefined &&
    Date.parse(now) - Date.parse(c.lastContactAt) < p.cooldownHours * 3_600_000
  );
}
const QUARTER_HOUR = 900_000;
/**
 * When a WAIT decision is worth looking at again: after the platform retry, or when
 * quiet hours and the cooldown have both passed. Undefined when time will not help.
 */
export function nextCheckAt(
  c: RecoveryCase,
  e: RecoveryEvent,
  p: Policy,
  now: string,
  reasons: string[],
): string | undefined {
  if (reasons.includes('PLATFORM_RETRY_IMMINENT')) return e.retryAt;
  if (!reasons.includes('CONTACT_GUARDRAIL') || contactRuledOut(c, e, p)) return undefined;
  const cooldownEnds = c.lastContactAt
    ? Date.parse(c.lastContactAt) + p.cooldownHours * 3_600_000
    : 0;
  let at = Math.max(Date.parse(now), cooldownEnds);
  // Every time zone offset is a multiple of 15 minutes, so quiet hours end on one.
  while (quiet(new Date(at).toISOString(), p))
    at = Math.floor(at / QUARTER_HOUR) * QUARTER_HOUR + QUARTER_HOUR;
  return new Date(at).toISOString();
}
export function evaluate(
  c: RecoveryCase,
  e: RecoveryEvent,
  p: Policy,
  now: string,
): { eligible: Action[]; reasons: string[] } {
  if (e.type === 'invalid' || e.identityConsistent === false || c.state === 'AMBIGUOUS')
    return { eligible: ['SUPPRESS'], reasons: ['FAIL_CLOSED_AMBIGUOUS_OR_INVALID'] };
  if (c.state === 'SUPPRESSED') return { eligible: ['SUPPRESS'], reasons: ['CASE_SUPPRESSED'] };
  if (c.state === 'RECOVERED' || c.state === 'CLOSED_CANCELLED' || c.state === 'CLOSED_UNPAID')
    return { eligible: ['SUPPRESS'], reasons: ['CASE_TERMINAL'] };
  if (c.reactivatedAt) return { eligible: ['WAIT'], reasons: ['BILLING_RESTARTED'] };
  if (c.failure?.ownership === 'unknown' || c.failure?.contradictory)
    return {
      eligible: ['WAIT', 'ESCALATE_TO_MERCHANT'],
      reasons: ['UNKNOWN_OR_CONTRADICTORY_FAILURE'],
    };
  if (c.failure?.remedy === 'manual_review')
    return { eligible: ['WAIT', 'ESCALATE_TO_MERCHANT'], reasons: ['PERSON_SHOULD_DECIDE'] };
  if (c.failure?.remedy === 'fix_integration')
    return { eligible: ['ESCALATE_TO_MERCHANT'], reasons: ['MERCHANT_REMEDY_REQUIRED'] };
  if (c.state === 'OPEN_HALTED')
    return { eligible: ['ESCALATE_TO_MERCHANT'], reasons: ['SUBSCRIPTION_HALTED'] };
  if (
    c.failure?.remedy === 'wait_for_platform_retry' &&
    e.retryAt &&
    new Date(e.retryAt) > new Date(now)
  )
    return { eligible: ['WAIT'], reasons: ['PLATFORM_RETRY_IMMINENT'] };
  // Customer consent and opt-out gate customer contact only. Everything above is
  // internal (merchant escalation, waiting), so it does not depend on them.
  if (e.suppressed || !e.consent)
    return { eligible: ['SUPPRESS'], reasons: ['SUPPRESSION_OR_NO_CONSENT'] };
  // Razorpay may send a failure with no payment details. That is missing evidence, not a
  // small amount, so the merchant hears about it instead of the case waiting silently.
  if (!c.failure)
    return { eligible: ['WAIT', 'ESCALATE_TO_MERCHANT'], reasons: ['FAILURE_DETAILS_MISSING'] };
  if (contactRuledOut(c, e, p) || quiet(now, p) || inCooldown(c, now, p))
    return { eligible: ['WAIT'], reasons: ['CONTACT_GUARDRAIL'] };
  const eligible: Action[] = ['WAIT'];
  if (c.failure?.remedy === 'fund_account') eligible.push('SEND_GENTLE_REMINDER');
  if (c.failure?.remedy === 'retry_checkout') eligible.push('SEND_ACTION_REQUIRED');
  if (c.failure?.remedy === 'update_method') {
    eligible.push('SEND_ACTION_REQUIRED');
    if (p.allowUpdateLink && e.trustedUpdateLinkAvailable)
      eligible.push('SURFACE_PAYMENT_UPDATE_LINK');
  }
  return { eligible, reasons: ['ACTION_ALLOWED'] };
}
export function selectAction(eligible: Action[]): Action {
  for (const a of [
    'SUPPRESS',
    'ESCALATE_TO_MERCHANT',
    'SURFACE_PAYMENT_UPDATE_LINK',
    'SEND_ACTION_REQUIRED',
    'SEND_GENTLE_REMINDER',
    'WAIT',
  ] as Action[])
    if (eligible.includes(a)) return a;
  return 'SUPPRESS';
}
export function prohibited(eligible: Action[]): Action[] {
  return ACTIONS.filter((a) => !eligible.includes(a));
}
export function isContact(a: Action) {
  return CONTACT.includes(a);
}
