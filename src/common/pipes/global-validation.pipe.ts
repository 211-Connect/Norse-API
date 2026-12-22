import { ArgumentMetadata, ValidationPipe } from '@nestjs/common';

const VALIDATED_BY_ROUTE_PIPE = Symbol('validatedByRoutePipe');

/** For a request DTO whose route pipe names each failed parameter and code; the global pipe leaves it raw. */
export const ValidatedByRoutePipe = (): ClassDecorator => (target) => {
  Reflect.defineMetadata(VALIDATED_BY_ROUTE_PIPE, true, target);
};

export class GlobalValidationPipe extends ValidationPipe {
  constructor() {
    super({
      transform: true,
      // `whitelist` and `forbidNonWhitelisted` should be set to `true` when zod is replaced by class-validator and all DTOs are decorated with validation decorators
      whitelist: false,
      forbidNonWhitelisted: false,
    });
  }

  protected toValidate(metadata: ArgumentMetadata): boolean {
    const { metatype } = metadata;
    const routeValidated =
      !!metatype &&
      Reflect.hasOwnMetadata(VALIDATED_BY_ROUTE_PIPE, metatype as object);
    return !routeValidated && super.toValidate(metadata);
  }
}
