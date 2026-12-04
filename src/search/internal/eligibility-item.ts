import { Logger } from '@nestjs/common';

export interface CardItem {
  code: string;
  q: number;
}

const MAX_WARNED_ITEMS = 200;
const warnedItems = new Set<string>();
const logger = new Logger('EligibilityDemote');

const warnOnce = (item: string, reason: string): void => {
  if (warnedItems.has(item) || warnedItems.size >= MAX_WARNED_ITEMS) return;
  warnedItems.add(item);
  logger.warn(`Eligibility item q ignored (${reason}); q read as 1`);
};

const Q_FORMAT = /^(?:\d+(?:\.\d*)?|\.\d+)$/;

const readQ = (item: string, text: string): number => {
  if (!Q_FORMAT.test(text)) {
    warnOnce(item, 'malformed');
    return 1;
  }
  const q = Number(text);
  if (q < 0 || q > 1) {
    warnOnce(item, 'out of range');
    return 1;
  }
  return q;
};

export const parseCardItem = (raw: string): CardItem => {
  const at = raw.indexOf('@');
  if (at === -1) return { code: raw, q: 1 };
  return { code: raw.slice(0, at), q: readQ(raw, raw.slice(at + 1)) };
};
