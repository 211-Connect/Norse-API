import { needName } from '../../rules/localize';
import {
  nearNeeds,
  needExplanation,
  needText,
  type NeedExplanation,
} from '../../rules/need-text';
import { SUNE_TIER1, SUNE_TIER2 } from '../../rules/sune-v1-needs';

const NEED_CODE = /^N-[A-Z]{3}(-\d{2})?$/;

/** The name of every need code found as a string value anywhere in `value`. */
export function needNamesOf(
  value: unknown,
  locale?: string,
): Record<string, string> {
  const codes = new Set<string>();
  const walk = (node: unknown): void => {
    if (typeof node === 'string') {
      if (NEED_CODE.test(node)) codes.add(node);
    } else if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (node && typeof node === 'object') {
      Object.values(node).forEach(walk);
    }
  };
  walk(value);
  return Object.fromEntries(
    [...codes].map((code) => [code, needName(code, locale)]),
  );
}

export interface NeedCatalogEntry extends NeedExplanation {
  code: string;
  name: string;
  description?: string;
}

export interface NeedLeafEntry extends NeedCatalogEntry {
  near_needs: string[];
}

export interface NeedAreaEntry extends NeedCatalogEntry {
  needs: NeedLeafEntry[];
}

const entryOf = (code: string, locale?: string): NeedCatalogEntry => {
  const { description } = needText(code, { locale });
  return {
    code,
    name: needName(code, locale),
    ...(description && { description }),
    ...needExplanation(code, { locale }),
  };
};

/** Every need area with its needs, for `GET /v2/needs`. */
export function needCatalog(locale?: string): { needs: NeedAreaEntry[] } {
  return {
    needs: SUNE_TIER1.map((area) => ({
      ...entryOf(area.code, locale),
      needs: SUNE_TIER2.filter((n) => n.tier1 === area.code).map((n) => ({
        ...entryOf(n.code, locale),
        near_needs: nearNeeds(n.code),
      })),
    })),
  };
}
