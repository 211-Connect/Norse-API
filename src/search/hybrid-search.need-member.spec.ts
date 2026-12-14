import { needMemberFilter } from './hybrid-search.service';

describe('needMemberFilter', () => {
  it('holds the sent codes of one area, each once', () => {
    expect(needMemberFilter(['N-HOU-01', 'N-HOU-03', 'N-HOU-01'])).toEqual({
      terms: { sune_needs: ['N-HOU-01', 'N-HOU-03'] },
    });
  });
});
