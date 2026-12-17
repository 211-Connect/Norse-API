import type { LoggerService } from '@nestjs/common';

/** Logs `event` on one line at debug level. Never throws. */
export function logAnalyticsEvent(
  logger: LoggerService,
  event: Record<string, unknown>,
): void {
  try {
    logger.debug?.(`[analytics-event] ${JSON.stringify(event)}`);
  } catch (error) {
    logger.warn(`[analytics-event] could not log an event: ${String(error)}`);
  }
}
