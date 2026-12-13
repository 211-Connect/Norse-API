import { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { REFUSAL_REASONS } from 'src/lineage/internal/lineage.types';
import { createInternalLineageOpenApi } from './internal-lineage-openapi';

describe('internal lineage OpenAPI', () => {
  it('describes the provenance route, its statuses and the contract schemas', async () => {
    const doc = await createInternalLineageOpenApi();
    const op = doc.paths['/internal/lineage/provenance']?.post;
    expect(op).toBeDefined();
    expect(op.security).toContainEqual({ 'x-internal-api-key': [] });
    expect(Object.keys(op.responses)).toEqual(
      expect.arrayContaining(['200', '400', '401', '413', '429', '503']),
    );
    // The caller allowlist is gone (#476): no route answers 403.
    expect(Object.keys(op.responses)).not.toContain('403');
    expect(op.parameters).toContainEqual(
      expect.objectContaining({ name: 'x-lineage-lane', in: 'header' }),
    );
    const fields =
      doc.paths['/internal/lineage/writers/{resourceWriterId}/fields']?.get;
    expect(fields).toBeDefined();
    expect(Object.keys(fields.responses)).toEqual(
      expect.arrayContaining(['200', '304', '400', '401', '429', '503']),
    );
    const schemas = doc.components.schemas as Record<string, SchemaObject>;
    expect(schemas.FieldLineageColumnDto.properties.verdict).toMatchObject({
      enum: ['copy', 'id', 'transformed', 'constant', 'untraceable'],
    });
    expect(schemas.RefusalDto.properties.reason).toMatchObject({
      enum: [...REFUSAL_REASONS],
    });
    expect(schemas.RecordRefDto.properties.space).toMatchObject({
      enum: ['staging', 'search'],
    });
    expect(schemas.ProvenanceRequestDto.properties.cells).toMatchObject({
      minItems: 1,
      maxItems: 1000,
    });
    expect(schemas.CellResultDto.properties.eligibility).toHaveProperty(
      'oneOf',
    );
    for (const name of [
      'EligibleDto',
      'RefusedDto',
      'ExplanationDto',
      'CandidateDto',
    ]) {
      expect(schemas[name]).toBeDefined();
    }
  });

  it('keeps the lineage route out of the public document', async () => {
    const { Test } = await import('@nestjs/testing');
    const { ConfigModule } = await import('@nestjs/config');
    const { ProvenanceController } =
      await import('src/lineage/internal/provenance.controller');
    const { ProvenanceService } =
      await import('src/lineage/internal/provenance.service');
    const { createPublicDocument } = await import('./setup-swagger');
    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ ignoreEnvFile: true })],
      controllers: [ProvenanceController],
      providers: [{ provide: ProvenanceService, useValue: {} }],
    }).compile();
    const app = moduleRef.createNestApplication();
    try {
      const doc = createPublicDocument(app);
      expect(
        Object.keys(doc.paths).filter((p) => p.includes('lineage')),
      ).toEqual([]);
      expect(JSON.stringify(doc)).not.toMatch(
        /ProvenanceRequest|CellResult|RefusalDto/,
      );
    } finally {
      await app.close();
    }
  });
});
