import type { DecidedList } from '../../search/internal/ranking/decided-list';
import { AnswerCacheRequest, listOrderCacheKey } from './answer-cache-key';
import { SavedList, V2AnswerCache } from './v2-answer-cache';

/** The lists of one request: the saved ones it reads and the new ones it keeps. */
export class RequestLists {
  private readonly kept = new Map<string, SavedList>();

  constructor(
    private readonly cache: V2AnswerCache,
    private readonly request: AnswerCacheRequest,
  ) {}

  read(tab: string): Promise<SavedList | undefined> {
    return this.cache.readListOrder(listOrderCacheKey(this.request, tab));
  }

  keep(tab: string, list: DecidedList, weak: boolean): void {
    this.kept.set(tab, { list, weak });
  }

  async save(answer: {
    complete: boolean;
    asksEmergency: boolean;
  }): Promise<void> {
    await Promise.all(
      [...this.kept].map(([tab, saved]) =>
        this.cache.writeListOrder(listOrderCacheKey(this.request, tab), {
          ...saved,
          ...answer,
        }),
      ),
    );
  }
}
