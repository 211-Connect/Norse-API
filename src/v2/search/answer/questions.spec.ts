import type {
  ContractQuestion,
  ContractType,
  Placement,
} from '../../rules/contract';
import type { QuestionKind } from '../../rules/types';
import { questionMeaningOf, toAnswerQuestion } from './questions';

const asked = (
  kind: QuestionKind,
  about: string,
  placement: Placement,
  type: ContractType = 'need',
): ContractQuestion => ({
  kind,
  about,
  type,
  placement,
  stem: 'Stem?',
  options: [
    {
      label: 'A',
      parameter: 'needs',
      value: 'N-FOD-02',
      results_count: 3,
      preselected: true,
      secondary: true,
      urgency: 'U-1',
    },
  ],
  multi_select: true,
  allow_other: false,
  none_of_these: true,
  hotlines: [{ label: '988', number: '988' }],
});

describe('kind, about and level of a question', () => {
  it.each<[QuestionKind, string, Placement, string, string | null, number]>([
    ['emergency', '', 'popup', 'emergency', null, 1],
    ['emergency', '', 'with_results', 'emergency', null, 2],
    ['urgency_ask', '', 'with_results', 'urgency', null, 2],
    ['urgency_confirm', '', 'with_results', 'urgency', null, 2],
    ['start', '', 'before_results', 'narrow', null, 2],
    ['start', '', 'with_results', 'narrow', null, 3],
    ['spread', '', 'before_results', 'narrow', null, 2],
    ['no_match', '', 'before_results', 'narrow', null, 2],
    ['area', 'N-FOD', 'before_results', 'narrow', 'N-FOD', 2],
    ['area', 'N-FOD', 'with_results', 'narrow', 'N-FOD', 3],
    ['broaden', 'N-FOD', 'with_results', 'broaden', 'N-FOD', 3],
    ['broaden', '', 'with_results', 'broaden', null, 3],
  ])(
    '%s about "%s", %s: %s, %s, level %i',
    (kind, about, placement, newKind, newAbout, level) => {
      expect(questionMeaningOf(asked(kind, about, placement))).toEqual({
        kind: newKind,
        about: newAbout,
        level,
      });
    },
  );
});

describe('toAnswerQuestion', () => {
  it('replaces kind, about, type and placement and keeps every other field', () => {
    const question = asked('area', 'N-FOD', 'before_results');
    const { type: _type, placement: _placement, ...shown } = question;
    void [_type, _placement];
    expect(toAnswerQuestion(question, 'en')).toEqual({
      ...shown,
      kind: 'narrow',
      about: { code: 'N-FOD', name: 'Food & Water' },
      level: 2,
    });
  });

  it('names the area in the language of the answer', () => {
    const question = asked('area', 'N-FOD', 'before_results');
    expect(toAnswerQuestion(question, 'es').about).toEqual({
      code: 'N-FOD',
      name: 'Comida y agua',
    });
  });
});
