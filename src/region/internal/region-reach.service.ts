import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Cache } from 'cache-manager';
import { LRUCache } from 'lru-cache';
import { noteDegraded } from '../../common/degraded/degraded-scope';
import {
  CORE_INSET_KM,
  coreGeometry,
  isUsableOutline,
  OutlineGeometry,
  reachGeometry,
} from './region-reach';
import { RegionDetailDto } from './dto';
import { RegionService } from './region.service';

/** Bump when `reachGeometry` changes its output, so old shapes are not read. */
const KEY_VERSION = 'v1';

/** Outlines change only with a Dagster reload, which keeps Region ids. */
const REDIS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const OUTLINE_FAILED = Symbol('outline read failed');

/**
 * Grown outlines are a few KB (tens for a state), cores up to about three
 * times that (a county 3–30 KB, Washington 57 KB), so 500 stay around 10 MB.
 */
const memory = new LRUCache<string, { geometry: OutlineGeometry | null }>({
  max: 500,
  ttl: 60 * 60 * 1000,
});

/**
 * A Region grown by some miles, for area searches with a radius and for
 * drawing it (`GET /regions/:id?distance=`) — see docs/area-search.md. Built
 * once per Region and miles, then read from memory or Redis: a search never
 * waits on Turf after the first.
 */
@Injectable()
export class RegionReachService {
  private readonly logger = new Logger(RegionReachService.name);
  private readonly inFlight = new Map<
    string,
    Promise<OutlineGeometry | null>
  >();
  private readonly outlineReads = new Map<
    string,
    Promise<OutlineGeometry | null | typeof OUTLINE_FAILED>
  >();
  private readonly coreReads = new Map<
    string,
    Promise<OutlineGeometry | null>
  >();

  constructor(
    private readonly regionService: RegionService,
    // Absent in modules without the global CacheModule (tests, OpenAPI
    // generation): shapes are then kept in memory only.
    @Optional() @Inject(CACHE_MANAGER) private readonly cache?: Cache,
  ) {}

  /**
   * The Region grown by `miles`, or `null` for `miles` ≤ 0 or when it cannot
   * be built (logged; the caller searches the outline only). Never throws.
   */
  async reach(id: string, miles: number): Promise<OutlineGeometry | null> {
    if (!(miles > 0)) return null;
    const key = `region_reach:${KEY_VERSION}:${id}:${miles}`;
    const remembered = memory.get(key);
    if (remembered) return remembered.geometry;

    const pending = this.inFlight.get(key);
    if (pending) return pending;
    const loading = this.load(key, id, miles).finally(() =>
      this.inFlight.delete(key),
    );
    this.inFlight.set(key, loading);
    return loading;
  }

  async outline(id: string): Promise<OutlineGeometry | null> {
    const key = `region_outline:${KEY_VERSION}:${id}`;
    const remembered = memory.get(key);
    if (remembered) return remembered.geometry;

    const read = await this.sharedOutlineRead(key, id);
    if (read !== OUTLINE_FAILED) return read;
    noteDegraded();
    return null;
  }

  /**
   * The Region's core (`coreGeometry`: pulled in by 750 m), for the "Area
   * only" service-area test — see docs/area-search.md. `null` when it cannot
   * be built (logged; the caller matches the full outline, as before
   * ISS-2954). Never throws. The key carries the inset, so changing
   * `CORE_INSET_KM` never serves a core built with the old one.
   */
  async core(id: string): Promise<OutlineGeometry | null> {
    const insetM = Math.round(CORE_INSET_KM * 1000);
    const key = `region_core:${KEY_VERSION}:${insetM}:${id}`;
    const remembered = memory.get(key);
    if (remembered) return remembered.geometry;

    const pending = this.coreReads.get(key);
    if (pending) return pending;
    const loading = this.loadCore(key, id).finally(() =>
      this.coreReads.delete(key),
    );
    this.coreReads.set(key, loading);
    return loading;
  }

  private async loadCore(
    key: string,
    id: string,
  ): Promise<OutlineGeometry | null> {
    const stored = await this.fromRedis(key);
    if (stored) return stored.geometry;
    try {
      const region = await this.regionService.get(id);
      const geometry = coreGeometry(region.geometry);
      if (!geometry) {
        this.logger.warn(`Region ${id} has no outline to take a core from`);
      }
      // Remembered even when null, so a Region without a usable outline is
      // not reloaded on every search for the next hour.
      memory.set(key, { geometry });
      if (geometry) await this.store(key, geometry);
      return geometry;
    } catch (error) {
      this.logger.warn(
        `Region ${id} core could not be built: ${(error as Error)?.message}`,
      );
      return null;
    }
  }

  private sharedOutlineRead(
    key: string,
    id: string,
  ): Promise<OutlineGeometry | null | typeof OUTLINE_FAILED> {
    const pending = this.outlineReads.get(key);
    if (pending) return pending;
    const loading = this.loadOutline(key, id).finally(() =>
      this.outlineReads.delete(key),
    );
    this.outlineReads.set(key, loading);
    return loading;
  }

  /**
   * `GET /regions/:id`: the Region and, with `miles` > 0, its outline grown by
   * that many miles. Throws like `RegionService.get` (404 for an unknown id).
   */
  async getWithReach(id: string, miles = 0): Promise<RegionDetailDto> {
    const region = await this.regionService.get(id);
    if (!(miles > 0)) return region;
    const reach = await this.reachOf(id, miles, region.geometry);
    return {
      ...region,
      distance: miles,
      reach_geometry: reach as unknown as Record<string, unknown> | null,
    };
  }

  /** The grown outline from an outline already loaded. Never throws. */
  async reachOf(
    id: string,
    miles: number,
    outline: unknown,
  ): Promise<OutlineGeometry | null> {
    if (!(miles > 0)) return null;
    const key = `region_reach:${KEY_VERSION}:${id}:${miles}`;
    const remembered = memory.get(key) ?? (await this.fromRedis(key));
    if (remembered) return remembered.geometry;
    const geometry = this.build(id, miles, outline);
    memory.set(key, { geometry });
    if (geometry) await this.store(key, geometry);
    return geometry;
  }

  private async load(
    key: string,
    id: string,
    miles: number,
  ): Promise<OutlineGeometry | null> {
    const stored = await this.fromRedis(key);
    if (stored) return stored.geometry;
    try {
      const region = await this.regionService.get(id);
      return await this.reachOf(id, miles, region.geometry);
    } catch (error) {
      this.logger.warn(
        `Region ${id} could not be loaded for a ${miles} mi radius: ${(error as Error)?.message}`,
      );
      return null;
    }
  }

  private async loadOutline(
    key: string,
    id: string,
  ): Promise<OutlineGeometry | null | typeof OUTLINE_FAILED> {
    const stored = await this.fromRedis(key);
    if (stored) return stored.geometry;
    try {
      const region = await this.regionService.get(id);
      const geometry = isUsableOutline(region.geometry)
        ? region.geometry
        : null;
      if (geometry) {
        memory.set(key, { geometry });
        await this.store(key, geometry);
      }
      return geometry;
    } catch (error) {
      this.logger.warn(
        `Region ${id} outline could not be loaded: ${(error as Error)?.message}`,
      );
      return OUTLINE_FAILED;
    }
  }

  private async fromRedis(
    key: string,
  ): Promise<{ geometry: OutlineGeometry } | undefined> {
    const stored = await this.cache
      ?.get<OutlineGeometry>(key)
      .catch(() => undefined);
    if (!isUsableOutline(stored)) return undefined;
    const entry = { geometry: stored };
    memory.set(key, entry);
    return entry;
  }

  private build(
    id: string,
    miles: number,
    outline: unknown,
  ): OutlineGeometry | null {
    try {
      const geometry = reachGeometry(outline, miles);
      if (!geometry) {
        this.logger.warn(`Region ${id} has no outline to grow by ${miles} mi`);
      }
      return geometry;
    } catch (error) {
      this.logger.warn(
        `Region ${id} could not be grown by ${miles} mi: ${(error as Error)?.message}`,
      );
      return null;
    }
  }

  private async store(key: string, geometry: OutlineGeometry): Promise<void> {
    await this.cache?.set(key, geometry, REDIS_TTL_MS).catch(() => undefined);
  }
}
