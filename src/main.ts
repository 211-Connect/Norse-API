import './tracing';

import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { ConfigService } from '@nestjs/config';
import { Logger } from 'nestjs-pino';
import { HttpExceptionFilter } from './common/filters/global-exception.filter';
import { GlobalValidationPipe } from './common/pipes/global-validation.pipe';
import { setupSwagger } from './common/swagger/setup-swagger';
import { configureHttp } from './common/http/configure-http';
import { useInternalServicesBodyLimit } from './service/internal/internal-services-body';
import { useInternalLineageBodyLimit } from './lineage/internal/lineage-body';
import { useV2JsonBody } from './v2/search/v2-json-body';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
  });
  const config = app.get(ConfigService);

  app.useLogger(app.get(Logger));

  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalPipes(new GlobalValidationPipe());

  useInternalServicesBodyLimit(app);
  useInternalLineageBodyLimit(app);
  useV2JsonBody(app);
  app.use(helmet());
  configureHttp(app);

  setupSwagger(app);

  app.enableShutdownHooks();

  await app.listen(config.get('port'));
}

bootstrap();
