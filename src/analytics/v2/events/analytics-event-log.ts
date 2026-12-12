import type { LoggerService } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync, ValidationError } from 'class-validator';

function flatten(errors: ValidationError[], path = ''): string[] {
  return errors.flatMap((error) => {
    const here = path ? `${path}.${error.property}` : error.property;
    const own = Object.values(error.constraints ?? {}).map(
      (message) => `${here}: ${message}`,
    );
    return [...own, ...flatten(error.children ?? [], here)];
  });
}

/** The contract violations of `event`, one `path: message` per line; empty when it passes. */
export function contractErrors(
  dto: new () => object,
  event: Record<string, unknown>,
): string[] {
  return flatten(
    validateSync(plainToInstance(dto, event), {
      whitelist: true,
      forbidNonWhitelisted: true,
      forbidUnknownValues: true,
    }),
  );
}

/**
 * Logs `event` on one line at debug level, plus a warning with the failing
 * fields when it breaks its contract class. Until the queue (ISS-2920) exists,
 * this is where events end. Never throws.
 */
export function logAnalyticsEvent(
  logger: LoggerService,
  dto: new () => object,
  event: Record<string, unknown>,
): void {
  try {
    const errors = contractErrors(dto, event);
    logger.debug?.(`[analytics-event] ${JSON.stringify(event)}`);
    if (errors.length > 0) {
      logger.warn(
        `[analytics-event] ${String(event.event)} breaks the contract: ${errors.join('; ')}`,
      );
    }
  } catch (error) {
    logger.warn(`[analytics-event] could not log an event: ${String(error)}`);
  }
}
