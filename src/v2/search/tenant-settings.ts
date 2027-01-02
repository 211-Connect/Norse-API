import type { SearchConfigCache } from 'src/cms-config/types/search-config-cache';
import type { AiClassificationSetting, Hotline } from '../rules/types';

/**
 * Tenant setting "AI classification off" (ADR 0039 Decisions 52, 60), read from
 * the `ai_classification` field of the `search_config:<tenant>` Redis value.
 * v2 has its own field: the v1 `search_engine` (classic or hybrid) must not
 * switch v2 AI off. Only exactly `off` is off; missing, null or unknown is on,
 * so a tenant is never switched off by a gap.
 */
export function tenantAiClassification(
  config: SearchConfigCache | null | undefined,
): AiClassificationSetting {
  return config?.ai_classification === 'off' ? 'off' : 'on';
}

/**
 * Tenant setting "relevance cutoff default" (`cutoff_window` in the
 * `search_config:<tenant>` Redis value). Only exactly `off` is off; missing,
 * null or unknown is on, so a gap never turns the cut off.
 */
export function tenantCutoffWindow(
  config: SearchConfigCache | null | undefined,
): boolean {
  return config?.cutoff_window !== 'off';
}

const MAX_HOTLINES = 4;

/**
 * Tenant hotlines from `search_config:<tenant>` (ADR 0039: shown only in the
 * emergency question). Keeps entries with a non-empty label and number, trimmed,
 * at most 4, in order. Anything malformed gives [], and the rules engine then
 * uses its default hotlines (988 and 911).
 */
export function tenantHotlines(
  config: SearchConfigCache | null | undefined,
): Hotline[] {
  const raw: unknown = config?.hotlines;
  if (!Array.isArray(raw)) return [];
  const out: Hotline[] = [];
  for (const item of raw) {
    const { label, number } = (item ?? {}) as Record<string, unknown>;
    if (typeof label !== 'string' || typeof number !== 'string') continue;
    const l = label.trim();
    const n = number.trim();
    if (l && n) out.push({ label: l, number: n });
    if (out.length === MAX_HOTLINES) break;
  }
  return out;
}
