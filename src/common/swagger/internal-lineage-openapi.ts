import { Controller, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { DECORATORS } from '@nestjs/swagger/dist/constants';
import { ProvenanceController } from 'src/lineage/internal/provenance.controller';
import { ProvenanceService } from 'src/lineage/internal/provenance.service';
import { LineageCallerGuard } from 'src/lineage/internal/lineage-caller.guard';
import { apiVersioningOptions } from 'src/common/versioning/api-version';
import { withoutV1Duplicates } from './setup-swagger';

// Never mounted by AppModule: it inherits the runtime routes and DTO metadata. The runtime
// controller's exclusion from the public document is inherited too, and @ApiExcludeController
// only appends to it, so the subclass's own metadata replaces it.
@Controller('internal/lineage')
class DocumentedProvenanceController extends ProvenanceController {}
Reflect.defineMetadata(
  DECORATORS.API_EXCLUDE_CONTROLLER,
  [false],
  DocumentedProvenanceController,
);

@Module({
  imports: [ConfigModule],
  controllers: [DocumentedProvenanceController],
  providers: [
    LineageCallerGuard,
    // Swagger scans metadata only; nothing is read.
    { provide: ProvenanceService, useValue: {} },
  ],
})
class InternalLineageDocumentationModule {}

/** The standalone internal lineage contract (ADR 0039 decision 12), without external services. */
export async function createInternalLineageOpenApi(): Promise<OpenAPIObject> {
  const app = await NestFactory.create(InternalLineageDocumentationModule, {
    logger: false,
  });
  try {
    app.enableVersioning(apiVersioningOptions);
    const config = new DocumentBuilder()
      .setTitle('Norse API: internal lineage')
      .setDescription(
        'Value Provenance for Dagster and ServiceNet (ADR 0039). Requires the internal API key; a gateway caller must also be on the lineage allowlist.',
      )
      .setVersion('1.0.0')
      .addApiKey(
        { type: 'apiKey', name: 'x-internal-api-key', in: 'header' },
        'x-internal-api-key',
      )
      .build();
    return withoutV1Duplicates(SwaggerModule.createDocument(app, config));
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  createInternalLineageOpenApi()
    .then((document) =>
      process.stdout.write(`${JSON.stringify(document, null, 2)}\n`),
    )
    .catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    });
}
