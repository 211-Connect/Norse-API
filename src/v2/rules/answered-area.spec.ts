import { decide } from './engine';
import { req, sig } from '../../common/testing/v2-rules-helpers';

const mental = sig({ 'N-MHS': 0.99, 'N-MHS-01': 0.99 });
const broadenIds = (decision: ReturnType<typeof decide>) =>
  decision.candidates
    .map((q) => q.id)
    .filter((id) => id.startsWith('broaden:'));
const idsFor = (needs: string[]) =>
  broadenIds(decide(req({ query: 'mental health', needs }), mental));

describe('an answered area question does not come back', () => {
  it('asks the broaden question while the picks stay in one area', () => {
    expect(idsFor(['N-MHS-01'])).toEqual(['broaden:N-MHS']);
  });
  it('drops it once the picks reach a second area', () => {
    expect(idsFor(['N-MHS-01', 'N-HLT-03'])).toEqual([]);
  });
  it('keeps asking when the model guessed no area', () => {
    const ids = broadenIds(
      decide(req({ query: 'help', needs: ['N-MHS-01', 'N-HLT-03'] }), sig({})),
    );
    expect(ids).toEqual(['broaden:N-HLT']);
  });
});
