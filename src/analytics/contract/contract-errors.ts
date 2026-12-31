import { plainToInstance } from 'class-transformer';
import { validateSync, ValidationError } from 'class-validator';

function flattenErrors(errors: ValidationError[], path = ''): string[] {
  return errors.flatMap((error) => {
    const here = path ? `${path}.${error.property}` : error.property;
    const own = Object.values(error.constraints ?? {}).map(
      (message) => `${here}: ${message}`,
    );
    return [...own, ...flattenErrors(error.children ?? [], here)];
  });
}

/** The contract violations of `event`, one `path: message` string each; empty when it passes. */
export function contractErrors(
  dto: new () => object,
  event: Record<string, unknown>,
): string[] {
  return flattenErrors(
    validateSync(plainToInstance(dto, event), {
      whitelist: true,
      forbidNonWhitelisted: true,
      forbidUnknownValues: true,
    }),
  );
}
