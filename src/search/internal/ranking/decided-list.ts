import { ServiceUnavailableException } from '@nestjs/common';
import type { RelevanceCutoffDto } from '../../dto/search-response.dto';
import type { OtherLocations } from '../../hybrid-search.service';
import type { NameClaim } from '../name-match/name-match';
import type { ResultList } from '../relevance-cutoff/fused-cut';

export interface ListedService {
  groupId: string;
  shownId: string;
  followers: string[];
}

export interface ServiceCopiesGroup {
  groupId: string;
  ids: string[];
}

export interface ListFacts {
  /** Absent when the list was not cut by the scores. */
  list?: ResultList;
  cutoff?: RelevanceCutoffDto;
  nearby?: 'some' | 'none';
  nameClaim?: Omit<NameClaim, 'leadingServiceIds'>;
}

export interface DecidedList {
  /** The kept services of the whole list, in their final order. */
  services: readonly ListedService[];
  /**
   * The locations of every service the filter counts read. Absent: they are
   * the leader and followers of `services`.
   */
  copies?: readonly ServiceCopiesGroup[];
  /** The page order when the list is not grouped by service. */
  locations?: readonly string[];
  facts: ListFacts;
}

/**
 * No card of the page is in the index any more: a full publish gives every
 * document a new id. The list must be decided again.
 */
export class ListGoneError extends ServiceUnavailableException {
  constructor() {
    super('The services of this list were just updated. Try again.');
  }
}

const unique = (ids: Iterable<string>): string[] => [...new Set(ids)];

const groupsOfServices = (
  services: readonly ListedService[],
): ServiceCopiesGroup[] => {
  const byGroup = new Map<string, string[]>();
  for (const { groupId, shownId, followers } of services) {
    byGroup.set(
      groupId,
      unique([...(byGroup.get(groupId) ?? []), shownId, ...followers]),
    );
  }
  return [...byGroup].map(([groupId, ids]) => ({ groupId, ids }));
};

const sameGroups = (
  a: readonly ServiceCopiesGroup[],
  b: readonly ServiceCopiesGroup[],
): boolean => {
  const idsOf = new Map(b.map(({ groupId, ids }) => [groupId, new Set(ids)]));
  return (
    a.length === b.length &&
    a.every(({ groupId, ids }) => {
      const other = idsOf.get(groupId);
      return other?.size === ids.length && ids.every((id) => other.has(id));
    })
  );
};

export const decidedListFrom = ({
  ids,
  keyOf,
  publicId,
  followersByKey,
  locationsByKey,
  locations,
  facts,
}: {
  ids: readonly string[];
  keyOf: (id: string) => string;
  publicId: (key: string) => string;
  followersByKey: ReadonlyMap<string, readonly string[]>;
  locationsByKey: Iterable<readonly [string, readonly string[]]>;
  locations?: readonly string[];
  facts: ListFacts;
}): DecidedList => {
  const services = ids.map((shownId) => {
    const key = keyOf(shownId);
    return {
      groupId: publicId(key),
      shownId,
      followers: [...(followersByKey.get(key) ?? [])],
    };
  });
  const copies = [...locationsByKey]
    .filter(([, copyIds]) => copyIds.length > 0)
    .map(([key, copyIds]) => ({
      groupId: publicId(key),
      ids: unique(copyIds),
    }));
  return {
    services,
    ...(!sameGroups(copies, groupsOfServices(services)) && { copies }),
    ...(locations && { locations }),
    facts,
  };
};

export const copiesOf = (list: DecidedList): readonly ServiceCopiesGroup[] =>
  list.copies ?? groupsOfServices(list.services);

export const pageOf = (
  list: DecidedList,
  page: number,
  limit: number | undefined,
): { ids: string[]; total: number } => {
  const all = list.locations ?? list.services.map(({ shownId }) => shownId);
  const size = limit || 25;
  const start = (page - 1) * size;
  return { ids: all.slice(start, start + size), total: all.length };
};

/** Every location of the list, to the public id of its service. */
export const groupIdOfDocs = (list: DecidedList): Map<string, string> =>
  new Map(
    [...copiesOf(list), ...groupsOfServices(list.services)].flatMap(
      ({ groupId, ids }) => ids.map((id) => [id, groupId] as const),
    ),
  );

/** All locations of the kept services. */
export const keptLocationsOf = (list: DecidedList): string[] => {
  const copies = new Map(
    copiesOf(list).map(({ groupId, ids }) => [groupId, ids]),
  );
  return unique(
    list.services.flatMap(({ groupId, shownId }) => [
      shownId,
      ...(copies.get(groupId) ?? []),
    ]),
  );
};

/** What the fold of one page reads. Its keys are already public ids. */
export const foldInfoOf = (
  list: DecidedList,
  pageIds: string[],
  cap: number,
  copiesFailed = false,
): OtherLocations => {
  const followers = new Map(
    list.services.map((service) => [service.groupId, service.followers]),
  );
  return {
    keyOfDoc: groupIdOfDocs(list),
    followersByKey: followers,
    locationsByKey: new Map(
      copiesOf(list).map(({ groupId, ids }) => [groupId, ids]),
    ),
    alsoAtByKey: new Map(
      [...followers].map(([groupId, ids]) => [groupId, ids.length]),
    ),
    takeByKey: new Map([...followers.keys()].map((groupId) => [groupId, cap])),
    windowShownLocations: pageIds,
    publicKey: (key) => key,
    degraded: copiesFailed,
  };
};
