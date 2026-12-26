import type { NormalizedFailure } from './types.ts';

type Entry = [
  ownership: NormalizedFailure['ownership'],
  remedy: NormalizedFailure['remedy'],
  /** Sources Razorpay documents for this reason. Any other known source is a contradiction. */
  sources: string[],
];

/**
 * Every failure reason in Razorpay's recurring card error list, and what to do about it.
 * The list is finite, so this is a lookup and not a model. The reasons and sources come
 * from the docs; the remedy for each one is this project's own judgement.
 * Reasons that show a deliberate customer choice, or a risk block, go to a person.
 */
export const FAILURE_REASONS = new Map<string, Entry>(
  Object.entries({
    insufficient_funds: ['customer', 'fund_account', ['customer']],
    bank_account_invalid: ['customer', 'update_method', ['customer']],
    bin_disabled: ['customer', 'update_method', ['internal']],
    card_cvv_invalid: ['customer', 'update_method', ['customer']],
    card_declined: ['customer', 'update_method', ['customer', 'gateway', 'issuer_bank']],
    card_disabled_for_online_payments: ['customer', 'update_method', ['issuer_bank']],
    card_expired: ['customer', 'update_method', ['customer']],
    card_mandate_bin_not_supported: ['customer', 'update_method', ['issuer']],
    card_mandate_cancelled: ['customer', 'update_method', ['customer']],
    card_mandate_card_not_supported: ['customer', 'update_method', ['customer']],
    card_mandate_expired: ['customer', 'update_method', ['customer']],
    card_mandate_not_active: ['customer', 'update_method', ['customer']],
    card_not_enrolled: ['customer', 'update_method', ['customer', 'issuer_bank']],
    card_number_invalid: ['customer', 'update_method', ['customer']],
    card_restricted: ['customer', 'update_method', ['bank']],
    debit_instrument_blocked: ['customer', 'update_method', ['customer']],
    debit_instrument_inactive: ['customer', 'update_method', ['customer']],
    declined_by_bank: ['customer', 'update_method', ['issuer_bank']],
    incorrect_card_details: ['customer', 'update_method', ['customer', 'gateway']],
    incorrect_card_expiry_date: ['customer', 'update_method', ['customer']],
    incorrect_cvv: ['customer', 'update_method', ['customer']],
    issuer_declined: ['customer', 'update_method', ['issuer_bank']],
    token_deleted: ['customer', 'update_method', ['customer']],
    token_expired: ['customer', 'update_method', ['business']],
    transaction_limit_exceeded: ['customer', 'update_method', ['customer']],
    authentication_failed: ['customer', 'retry_checkout', ['customer']],
    customer_action_required: ['customer', 'retry_checkout', ['customer']],
    incorrect_pin: ['customer', 'retry_checkout', ['customer']],
    bank_technical_error: ['issuer_or_gateway', 'wait_for_platform_retry', ['issuer_bank']],
    gateway_technical_error: ['issuer_or_gateway', 'wait_for_platform_retry', ['gateway']],
    internal: ['razorpay', 'wait_for_platform_retry', ['internal']],
    otp_attempts_exceeded: ['customer', 'wait_for_platform_retry', ['customer']],
    payment_timed_out: ['issuer_or_gateway', 'wait_for_platform_retry', ['customer', 'gateway']],
    pin_attempts_exceeded: ['customer', 'wait_for_platform_retry', ['customer']],
    pre_debit_notification_failed: [
      'issuer_or_gateway',
      'wait_for_platform_retry',
      ['customer', 'issuer_bank'],
    ],
    request_timed_out: ['issuer_or_gateway', 'wait_for_platform_retry', ['customer']],
    server_error: ['razorpay', 'wait_for_platform_retry', ['gateway', 'internal']],
    transaction_daily_count_exceeded: ['customer', 'wait_for_platform_retry', ['customer']],
    card_mandate_notification_invalid_debit_date: ['merchant', 'fix_integration', ['business']],
    card_mandate_notification_limit_exceeded: ['merchant', 'fix_integration', ['business']],
    international_transaction_not_allowed: ['merchant', 'fix_integration', ['business']],
    invalid_token: ['merchant', 'fix_integration', ['service_provider']],
    mandate_current_cycle_allowed_debit_exceeds: ['merchant', 'fix_integration', ['business']],
    request_validation_failed: ['merchant', 'fix_integration', ['business']],
    token_not_eligible: ['merchant', 'fix_integration', ['business']],
    transaction_amount_limit_exceeded: ['merchant', 'fix_integration', ['business']],
    card_mandate_paused: ['customer', 'manual_review', ['customer']],
    payment_cancelled: ['customer', 'manual_review', ['customer']],
    payment_declined: ['customer', 'manual_review', ['customer']],
    payment_risk_check_failed: ['issuer_or_gateway', 'manual_review', ['internal', 'issuer_bank']],
    // Razorpay's test card page spells insufficient_funds this way.
    insufficient_fund: ['customer', 'fund_account', ['customer']],
    // Names used by the synthetic fixtures, not by the documented list.
    expired_card: ['customer', 'update_method', ['customer']],
    card_blocked: ['customer', 'update_method', ['customer']],
    mandate_cancelled: ['customer', 'update_method', ['customer']],
    gateway_timeout: ['issuer_or_gateway', 'wait_for_platform_retry', ['gateway']],
    issuer_unavailable: [
      'issuer_or_gateway',
      'wait_for_platform_retry',
      ['gateway', 'issuer_bank'],
    ],
    configuration_error: ['merchant', 'fix_integration', ['business']],
    integration_error: ['merchant', 'fix_integration', ['business']],
  } satisfies Record<string, Entry>),
);

export const KNOWN_SOURCES = new Set([
  'customer',
  'business',
  'gateway',
  'bank',
  'issuer',
  'issuer_bank',
  'internal',
  'service_provider',
  'razorpay',
]);
