import { FAILURE_REASONS, KNOWN_SOURCES } from './failure-reasons.ts';
import type { NormalizedFailure, RawFailure } from './types.ts';

export function normalizeFailure(raw: RawFailure = {}): NormalizedFailure {
  const entry = FAILURE_REASONS.get((raw.reason ?? '').toLowerCase());
  const source = (raw.source ?? '').toLowerCase();
  const contradictory = Boolean(entry && KNOWN_SOURCES.has(source) && !entry[2].includes(source));
  if (!entry || contradictory)
    return {
      ownership: 'unknown',
      remedy: 'manual_review',
      confidence: 'low',
      contradictory,
      raw: { ...raw },
    };
  return {
    ownership: entry[0],
    remedy: entry[1],
    confidence: 'high',
    contradictory: false,
    raw: { ...raw },
  };
}
