import type { HybridSearchService } from '../hybrid-search.service';

type MapParameter = Parameters<HybridSearchService['searchPins']>[0];
type SearchParameter = Parameters<HybridSearchService['searchHybrid']>[0];
type Takes<Parameter, Fields> = Fields extends Parameter ? true : false;
type Where = Pick<SearchParameter, 'headers' | 'query'>;

describe('the kinds of search call', () => {
  it('refuse at compile time a field of another kind', () => {
    const mapTakesTabField: Takes<
      MapParameter,
      Where & { memberNeeds: string[][] }
    > = false;
    const tabTakesCounts: Takes<
      SearchParameter,
      Where & { memberNeeds: string[][]; countCodes: string[] }
    > = false;
    const savedTakesCrisisPins: Takes<
      SearchParameter,
      Where & {
        decided: SearchParameter['decided'];
        crisisPins: SearchParameter['crisisPins'];
      }
    > = false;
    const listTakesEmptyUnder: Takes<
      SearchParameter,
      Where & { countCodes: string[]; emptyUnder: MapParameter['emptyUnder'] }
    > = false;
    const tabTakesCrisisPins: Takes<
      SearchParameter,
      Where & {
        memberNeeds: string[][];
        crisisPins: SearchParameter['crisisPins'];
      }
    > = false;

    expect([
      mapTakesTabField,
      tabTakesCounts,
      savedTakesCrisisPins,
      listTakesEmptyUnder,
      tabTakesCrisisPins,
    ]).not.toContain(true);
  });

  it('take one right call of each kind', () => {
    const list: Takes<
      SearchParameter,
      Where & { countCodes: string[]; withPins: boolean }
    > = true;
    const tab: Takes<
      SearchParameter,
      Where & { memberNeeds: string[][]; decidesAgain: boolean }
    > = true;
    const map: Takes<
      MapParameter,
      Where & { openTab: MapParameter['openTab'] }
    > = true;
    const saved: Takes<
      SearchParameter,
      Where & {
        decided: SearchParameter['decided'];
        memberNeeds: string[][];
      }
    > = true;
    const crisis: Takes<
      SearchParameter,
      Where & { crisisPins: SearchParameter['crisisPins'] }
    > = true;

    expect([list, tab, map, saved, crisis]).not.toContain(false);
  });
});
