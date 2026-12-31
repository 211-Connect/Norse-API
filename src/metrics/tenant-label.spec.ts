import { CallHandler, ExecutionContext } from '@nestjs/common';
import { register } from '@prometheus-io/client';
import { lastValueFrom, of } from 'rxjs';
import { TenantConfigService } from '../cms-config/tenant-config.service';
import { MetricsInterceptor } from './metrics.interceptor';
import { MetricsService } from './metrics.service';

const KNOWN = '11111111-1111-4111-8111-111111111111';
const UNKNOWN = '22222222-2222-4222-8222-222222222222';

describe('tenant_id label of the HTTP counter', () => {
  let tenants: TenantConfigService;
  let interceptor: MetricsInterceptor;

  beforeEach(() => {
    register.clear();
    const metrics = new MetricsService();
    const redis = {
      get: jest.fn(async (key: string) =>
        key === `search_config:${KNOWN}` ? '{}' : null,
      ),
      mGet: jest.fn(async (keys: string[]) =>
        keys.map((key) => (key === `search_config:${KNOWN}` ? '{}' : null)),
      ),
    };
    tenants = new TenantConfigService(
      redis as never,
      {} as never,
      {} as never,
      metrics,
    );
    interceptor = new MetricsInterceptor(
      metrics,
      { getAllAndOverride: () => false } as never,
      tenants,
    );
  });

  const request = async (tenantId: string, readsConfig = true) => {
    if (readsConfig) await tenants.getSearchConfig(tenantId);
    const context = {
      getClass: () => ({ name: 'FakeController' }),
      getHandler: () => ({ name: 'fakeHandler' }),
      switchToHttp: () => ({
        getRequest: () => ({ method: 'GET', tenantId }),
        getResponse: () => ({ statusCode: 200 }),
      }),
    } as unknown as ExecutionContext;
    const next: CallHandler = { handle: () => of('value') };
    await lastValueFrom(interceptor.intercept(context, next));
  };

  const seriesTenants = async () => {
    const counter = register.getSingleMetric('norse_http_requests_total');
    const { values } = await counter!.get();
    return values.map((value) => value.labels.tenant_id);
  };

  it('adds no series for a tenant id the CMS does not know', async () => {
    await request(UNKNOWN);

    expect(await seriesTenants()).toEqual(['unknown']);
  });

  it('labels a tenant the CMS knows, after the config caches are cleared too', async () => {
    await request(KNOWN);
    tenants.clearCache();

    expect(tenants.isKnownTenant(KNOWN)).toBe(true);
    expect(await seriesTenants()).toEqual([KNOWN]);
  });

  it('labels a tenant on routes that read no tenant config', async () => {
    await request(KNOWN, false);
    await new Promise(setImmediate);
    await request(KNOWN, false);

    expect(await seriesTenants()).toContain(KNOWN);
  });
});
