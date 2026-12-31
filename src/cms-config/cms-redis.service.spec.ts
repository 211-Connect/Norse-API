import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AddressInfo, createServer, Server, Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { CmsRedisService } from './cms-redis.service';

const LONGER_THAN_TEN_RETRIES_MS = 9_000;

class RedisStandIn {
  private server: Server;
  private readonly sockets = new Set<Socket>();
  port = 0;

  async start(): Promise<void> {
    this.server = createServer((socket) => {
      this.sockets.add(socket);
      socket.on('data', (data) => {
        for (const command of data.toString().split(/^(?=\*)/m)) {
          socket.write(
            command.includes('GET\r\n') ? '$3\r\noff\r\n' : '+OK\r\n',
          );
        }
      });
    });
    await new Promise<void>((done) => this.server.listen(this.port, done));
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    this.sockets.forEach((socket) => socket.destroy());
    this.sockets.clear();
    if (this.server.listening) {
      await new Promise((done) => this.server.close(done));
    }
  }
}

describe('CmsRedisService during a long Redis outage', () => {
  let redis: RedisStandIn;
  let service: CmsRedisService;

  beforeEach(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    redis = new RedisStandIn();
    await redis.start();
    const config = { get: () => `redis://127.0.0.1:${redis.port}` };
    service = new CmsRedisService(config as unknown as ConfigService);
    await service.onModuleInit();
  });

  afterEach(async () => {
    await service.onModuleDestroy().catch(() => undefined);
    await redis.stop();
    jest.restoreAllMocks();
  });

  it('reads again when Redis comes back', async () => {
    await redis.stop();
    await expect(async () => service.get('key')).rejects.toThrow();
    await sleep(LONGER_THAN_TEN_RETRIES_MS);
    await redis.start();
    await sleep(2_000);

    await expect(service.get('key')).resolves.toBe('off');
  }, 30_000);

  it('shuts down while Redis is away', async () => {
    await redis.stop();
    await sleep(300);

    await expect(service.onModuleDestroy()).resolves.toBeUndefined();
  }, 10_000);
});

describe('CmsRedisService when Redis is away at start', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => jest.restoreAllMocks());

  it('fails the start and does not hang', async () => {
    const redis = new RedisStandIn();
    await redis.start();
    await redis.stop();
    const config = { get: () => `redis://127.0.0.1:${redis.port}` };
    const service = new CmsRedisService(config as unknown as ConfigService);

    await expect(service.onModuleInit()).rejects.toThrow();
  }, 15_000);
});
