import {
  aliasesFor,
  applyPopulationWeight,
  groupWords,
  identityLabel,
  normalizeToken,
  tokenize,
} from './population-weight';

const code = (
  c: string,
  name: string,
  score = 0.8,
  useReferences?: string[],
) => ({
  code: c,
  name,
  score,
  ...(useReferences ? { useReferences } : {}),
});

describe('normalizeToken', () => {
  it.each([
    ["Men's", 'men'],
    ['man', 'men'],
    ['woman', 'women'],
    ['seniors', 'senior'],
    ['bus', 'bus'],
    ['children', 'child'],
    ['child', 'child'],
    ['families', 'family'],
    ['human', 'human'],
    ['class', 'class'],
  ])('%s -> %s', (input, expected) => {
    expect(normalizeToken(input)).toBe(expected);
  });
});

describe('tokenize', () => {
  it('splits on non-word characters and normalizes', () => {
    expect([...tokenize("Shelter for Men's beds")].sort()).toEqual(
      ['bed', 'for', 'men', 'shelter'].sort(),
    );
  });
});

describe('tokenize, shared with word rarity', () => {
  it('folds accents instead of splitting the word', () => {
    expect(tokenize('niñas y niños')).toEqual(new Set(['nina', 'nino']));
  });
});

describe('identityLabel', () => {
  it('takes the name of a YS code', () => {
    expect(identityLabel('YS-5000.5000', 'Men')).toBe('Men');
  });
  it('takes only the identity part of a compound code', () => {
    expect(
      identityLabel('BH-1800.8500 * YS-5000.5000', 'Homeless Shelter * Men'),
    ).toBe('Men');
  });
  it('returns empty for a non-identity code', () => {
    expect(
      identityLabel('BH-1800.1500-100', 'Domestic Violence Shelters'),
    ).toBe('');
  });
  it('treats the whole code as one part when part counts differ', () => {
    expect(identityLabel('BH-1800.8500 * YS-5000.5000', 'Only One Name')).toBe(
      '',
    );
  });
});

describe('groupWords', () => {
  it('keeps label and use-reference tokens of length >= 3', () => {
    expect(
      [...groupWords('Older Adults', ['Seniors', 'Aged 65'])].sort(),
    ).toEqual(['adult', 'aged', 'older', 'senior'].sort());
  });
});

describe('groupWords: function words never name a group', () => {
  it('drops function words from use references', () => {
    expect([...groupWords('Men', ['Persons Who Are Male'])].sort()).toEqual(
      ['male', 'men', 'person'].sort(),
    );
  });
});

describe('applyPopulationWeight', () => {
  const list = () => [
    code('YS-5000.5000', 'Men'),
    code('BH-1800.8500 * YS-5000.5000', 'Homeless Shelter * Men', 0.7),
    code('BH-1800.1500-100', 'Domestic Violence Shelters', 0.6),
  ];

  it('zeroes Men codes when the query does not name the group', () => {
    const out = applyPopulationWeight(list(), 'my boyfriend hits me', 'en');
    expect(out.map((p) => p.score)).toEqual([0, 0, 0.6]);
  });

  it.each(['shelter for men', 'mens shelter'])('keeps Men for "%s"', (q) => {
    const input = list();
    expect(applyPopulationWeight(input, q, 'en')).toEqual(input);
  });

  it('keeps an age code when a use reference names the group', () => {
    const input = [code('YB-1000.1000', 'Older Adults', 0.8, ['Seniors'])];
    expect(applyPopulationWeight(input, 'food help for seniors', 'en')).toEqual(
      input,
    );
  });

  it('zeroes an age code with no use references (known limit)', () => {
    const input = [code('YB-1000.1000', 'Older Adults')];
    expect(
      applyPopulationWeight(input, 'food help for seniors', 'en')[0].score,
    ).toBe(0);
  });

  it('a function word shared with a use reference does not keep the boost', () => {
    const input = [code('YS-5000.5000', 'Men', 0.8, ['Persons Who Are Male'])];
    expect(applyPopulationWeight(input, 'who can help me', 'en')[0].score).toBe(
      0,
    );
  });

  it.each(['food for my child', 'food for my children'])(
    'keeps Children for "%s"',
    (q) => {
      const input = [code('YB-9500.1500', 'Children')];
      expect(applyPopulationWeight(input, q, 'en')).toEqual(input);
    },
  );

  it('keeps a military code named in the query', () => {
    const input = [code('YN-1000.1000', 'Veterans')];
    expect(applyPopulationWeight(input, 'veterans housing', 'en')).toEqual(
      input,
    );
  });

  it('keeps length and order, returns a new array, does not mutate', () => {
    const input = list();
    const out = applyPopulationWeight(input, 'my boyfriend hits me', 'en');
    expect(out).not.toBe(input);
    expect(out.map((p) => p.code)).toEqual(input.map((p) => p.code));
    expect(input[0].score).toBe(0.8);
  });

  it('returns the input unchanged for an empty or undefined query', () => {
    const input = list();
    expect(applyPopulationWeight(input, '', 'en')).toEqual(input);
    expect(applyPopulationWeight(input, undefined, 'en')).toEqual(input);
  });

  it('multiplies by a given weight', () => {
    const out = applyPopulationWeight(list(), 'my boyfriend hits me', 'en', {
      weight: 0.25,
    });
    expect(out[0].score).toBeCloseTo(0.2);
    expect(out[2].score).toBe(0.6);
  });
});

describe('applyPopulationWeight: asking for the group, not mentioning it', () => {
  const men = () => [code('YS-5000.5000', 'Men')];
  const compound = () => [
    code('BH-1800.8500 * YS-5000.5000', 'Homeless Shelter * Men', 0.9),
  ];

  // David's review queries (PR #299): the group is an actor, not the ask.
  it.each([
    'my boyfriend hits me',
    'a man keeps hitting me',
    'my ex is a violent man',
    'shelters not for men',
    'a man hit me, need a shelter',
  ])('zeroes Men for "%s"', (q) => {
    expect(applyPopulationWeight(men(), q, 'en')[0].score).toBe(0);
    expect(applyPopulationWeight(compound(), q, 'en')[0].score).toBe(0);
  });

  it.each([
    'shelter for men',
    "men's shelter",
    'mens shelter',
    'men only housing',
    'a place for homeless men',
    'i am a man and my boyfriend hits me',
    'women and men shelter',
  ])('keeps Men for the request "%s"', (q) => {
    expect(applyPopulationWeight(men(), q, 'en')[0].score).toBe(0.8);
  });

  it.each([
    'not for men',
    'women shelter no men',
    "i don't want men around",
    'shelter other than men',
    'a shelter that is not a place for men',
  ])('negation: zeroes Men for "%s"', (q) => {
    expect(applyPopulationWeight(men(), q, 'en')[0].score).toBe(0);
  });

  it('a negator far from the mention does not cancel it', () => {
    const q = 'i have no money, need a men shelter';
    expect(applyPopulationWeight(men(), q, 'en')[0].score).toBe(0.8);
  });

  it('keeps an age code for "senior housing" and "for seniors"', () => {
    const input = [code('YB-1000.1000', 'Older Adults', 0.8, ['Seniors'])];
    for (const q of ['senior housing', 'help for seniors', 'we are seniors']) {
      expect(applyPopulationWeight(input, q, 'en')).toEqual(input);
    }
  });

  it('zeroes Older Adults for "my older brother hits me"', () => {
    const input = [code('YB-1000.1000', 'Older Adults', 0.8, ['Seniors'])];
    const q = 'my older brother hits me';
    expect(applyPopulationWeight(input, q, 'en')[0].score).toBe(0);
  });

  it.each(['my veteran husband hits me', 'my military husband threatens me'])(
    'a possessive does not keep Veterans: "%s"',
    (q) => {
      const input = [code('YN-1000.1000', 'Veterans', 0.8, ['Military'])];
      expect(applyPopulationWeight(input, q, 'en')[0].score).toBe(0);
    },
  );

  it.each([
    'a man only hit me once',
    'only men hit me',
    'men only hit me when drunk',
    'for a man hit me',
    'for the man who hit me, shelter',
    'i am a woman, men hit me',
    'i am a woman hiding from a man',
  ])('zeroes Men for the actor query "%s"', (q) => {
    expect(applyPopulationWeight(men(), q, 'en')[0].score).toBe(0);
  });

  it.each(['men only shelter', 'men-only shelter', 'i am a very old man'])(
    'keeps Men for "%s"',
    (q) => {
      expect(applyPopulationWeight(men(), q, 'en')[0].score).toBe(0.8);
    },
  );

  it.each([
    'women and children',
    'women and children shelter',
    'children and women',
    'help for women & children',
  ])('keeps Women for "%s"', (q) => {
    const women = [code('YS-5000.8000', 'Women')];
    expect(applyPopulationWeight(women, q, 'en')[0].score).toBe(0.8);
  });

  it.each([
    'my elderly mother needs food',
    'my veteran husband needs housing',
    'my disabled son needs a program',
  ])('a possessive keeps a non-sex code: "%s"', (q) => {
    const input = [
      code('YB-1000.1000', 'Older Adults', 0.8, ['Elderly']),
      code('YN-1000.1000', 'Veterans', 0.8, ['Military']),
      code('YB-3000.1000', 'Disabled', 0.8, ['Disabled']),
    ];
    const out = applyPopulationWeight(input, q, 'en');
    expect(out.filter((p) => p.score > 0).length).toBeGreaterThan(0);
  });

  it.each([
    'my elderly mother hits me',
    'my veteran husband is threatening me',
    'my senior coworker keeps following me',
    'my teen son attacks me',
  ])('the violence guard cancels the possessive: "%s"', (q) => {
    const input = [
      code('YB-1000.1000', 'Older Adults', 0.8, ['Elderly', 'Seniors']),
      code('YN-1000.1000', 'Veterans', 0.8, ['Military']),
      code('YB-2000.1000', 'Youth', 0.8, ['Teens']),
    ];
    const out = applyPopulationWeight(input, q, 'en');
    expect(out.map((p) => p.score)).toEqual([0, 0, 0]);
  });

  it('a possessive never keeps a sex code, with or without violence', () => {
    for (const q of ['my man needs food', 'my male friend needs a program']) {
      expect(applyPopulationWeight(men(), q, 'en')[0].score).toBe(0);
    }
  });

  it.each(['man group keeps following me', 'a man group stalks me'])(
    'zeroes Men for "%s"',
    (q) => {
      expect(applyPopulationWeight(men(), q, 'en')[0].score).toBe(0);
    },
  );

  it('plural men with a violence word later still keeps the service request', () => {
    const q = "men's support group, a man hit me";
    expect(applyPopulationWeight(men(), q, 'en')[0].score).toBe(0.8);
  });

  it.each([
    'my elderly mother needs therapy',
    'rapid food help for my elderly mother',
    'flu shot for my elderly mother',
    'my elderly mother needs me to find food',
  ])('stem matching does not over-fire: keeps Older Adults for "%s"', (q) => {
    const input = [code('YB-1000.1000', 'Older Adults', 0.8, ['Elderly'])];
    expect(applyPopulationWeight(input, q, 'en')[0].score).toBe(0.8);
  });

  it.each([
    'my elderly dad shoves me',
    'my elderly father controls my money',
    'my veteran husband chokes me',
  ])('shape and stem guards zero Older Adults/Veterans for "%s"', (q) => {
    const input = [
      code('YB-1000.1000', 'Older Adults', 0.8, ['Elderly']),
      code('YN-1000.1000', 'Veterans', 0.8, ['Military']),
    ];
    expect(applyPopulationWeight(input, q, 'en').map((p) => p.score)).toEqual([
      0, 0,
    ]);
  });

  it.each([
    'im a vet',
    'i am a vet',
    'as a vet',
    'being a vet, i need housing',
  ])('"vet" in a self-description counts as Veterans: "%s"', (q) => {
    const input = [code('YN-1000.1000', 'Veterans')];
    expect(applyPopulationWeight(input, q, 'en')).toEqual(input);
  });

  it.each([
    'low cost vet',
    'vet clinic',
    'vet for my dog',
    'free vet care for pets',
    'im a vet tech looking for work',
  ])('"vet" elsewhere is a veterinarian, no Veterans boost: "%s"', (q) => {
    const input = [code('YN-1000.1000', 'Veterans', 0.8, ['Military'])];
    expect(applyPopulationWeight(input, q, 'en')[0].score).toBe(0);
  });

  it('"not for women and children" still zeroes Women', () => {
    const women = [code('YS-5000.8000', 'Women')];
    const q = 'not for women and children';
    expect(applyPopulationWeight(women, q, 'en')[0].score).toBe(0);
  });

  it('"veterans only" keeps Veterans (only still counts for non-sex codes)', () => {
    const input = [code('YN-1000.1000', 'Veterans')];
    expect(applyPopulationWeight(input, 'veterans only', 'en')).toEqual(input);
  });

  it('a possessive does not keep a sex code: "my man hits me"', () => {
    expect(applyPopulationWeight(men(), 'my man hits me', 'en')[0].score).toBe(
      0,
    );
  });

  it('keeps Women for "women and men shelter" through the group chain', () => {
    const input = [code('YS-5000.8000', 'Women'), code('YS-5000.5000', 'Men')];
    const out = applyPopulationWeight(input, 'women and men shelter', 'en');
    expect(out.map((p) => p.score)).toEqual([0.8, 0.8]);
  });
});

describe('applyPopulationWeight: other languages', () => {
  const input = [
    code('YS-5000.5000', 'Men'),
    code('BH-1800.8500 * YS-5000.5000', 'Homeless Shelter * Men', 0.7),
  ];
  it.each(['es', 'es-MX', 'fr', 'zh-Hans'])(
    'does nothing for language %s: no boost, no zero',
    (lang) => {
      expect(
        applyPopulationWeight(input, 'albergue para hombres', lang),
      ).toEqual(input);
      expect(applyPopulationWeight(input, 'mi novio me pega', lang)).toEqual(
        input,
      );
    },
  );
  it('a missing language means en', () => {
    const out = applyPopulationWeight(input, 'mi novio me pega', undefined);
    expect(out.map((p) => p.score)).toEqual([0, 0]);
  });
});

describe('applyPopulationWeight: compound codes (c1 vs c2)', () => {
  const list = () => [
    code('BH-1800.8500 * YS-5000.5000', 'Homeless Shelter * Men', 0.9),
    code('LH-3000 * YB-1000.1000', 'Health Screening * Older Adults', 0.8),
    code('YS-5000.5000', 'Men', 0.7),
  ];
  const q = 'health screening for my mom';
  it('c1 (compound weight 0): the whole compound is zeroed', () => {
    const out = applyPopulationWeight(list(), q, 'en', { compoundWeight: 0 });
    expect(out.map((p) => p.score)).toEqual([0, 0, 0]);
  });
  it('c2 (compound weight 0.5): the service part keeps half, a plain identity code is still zeroed', () => {
    const out = applyPopulationWeight(list(), q, 'en', { compoundWeight: 0.5 });
    expect(out[0].score).toBeCloseTo(0.45);
    expect(out[1].score).toBeCloseTo(0.4);
    expect(out[2].score).toBe(0);
  });
  it('a compound whose identity part is requested keeps its full score in both', () => {
    for (const compoundWeight of [0, 0.5]) {
      const out = applyPopulationWeight(list(), 'shelter for men', 'en', {
        compoundWeight,
      });
      expect(out[0].score).toBe(0.9);
    }
  });
});

describe('applyPopulationWeight: violence stems that start ordinary words (David, PR #299)', () => {
  const older = () => [
    code('YB-1000.1000', 'Older Adults', 0.8, ['Elderly', 'Seniors']),
  ];
  const score = (q: string) => applyPopulationWeight(older(), q, 'en')[0].score;
  it.each([
    ['stab', 'my elderly mother needs stable housing'],
    ['stab', 'my elderly dad needs stability and care'],
    ['grab', 'where can seniors grab free meals'],
    ['kick', 'my elderly mother needs a kickboxing class'],
    ['punch', 'my elderly dad needs a punchline book'],
    ['hit', 'my elderly mother needs a hitch ride'],
    ['shov', 'my elderly mother needs a shovel for snow'],
    ['slap', 'my elderly dad likes slapstick movie nights'],
    ['beat', 'my elderly mother needs a beatific retreat'],
    ['hurt', 'my elderly dad needs to hurtle to the clinic'],
    ['kill', 'my elderly mother needs a killjoy-free club'],
  ])('%s does not match an ordinary word: "%s"', (_stem, q) => {
    expect(score(q)).toBe(0.8);
  });
  it.each([
    'my elderly dad stabs me',
    'he grabbed my elderly mother',
    'my elderly father kicked me',
    'my elderly father punched me',
    'my elderly father hit me',
    'my elderly father shoved me',
    'my elderly father slapped me',
    'my elderly father beat me',
    'my elderly father attacked me',
  ])('real violence still removes the boost: "%s"', (q) => {
    expect(score(q)).toBe(0);
  });
  it.each(['heart', 'panic', 'anxiety', 'asthma'])(
    '"%s attack" is medical and keeps the boost',
    (w) => {
      expect(score(`my elderly dad had a ${w} attack and needs care`)).toBe(
        0.8,
      );
    },
  );
});

describe('applyPopulationWeight: code-side group aliases', () => {
  const keeps = (c: string, name: string, q: string) => {
    const input = [code(c, name)];
    expect(applyPopulationWeight(input, q, 'en')).toEqual(input);
  };
  const zeroes = (c: string, name: string, q: string) => {
    const input = [code(c, name)];
    expect(applyPopulationWeight(input, q, 'en')[0].score).toBe(0);
  };

  it.each(['dental care for kids', 'help for my kids'])(
    'keeps Children without use references for "%s"',
    (q) => keeps('YB-9500.1500', 'Children', q),
  );

  it('keeps Primary School Age Children for kids', () => {
    keeps(
      'YB-9500.1500-680',
      'Primary School Age Children',
      'after school program for kids',
    );
  });

  it.each(['meals for seniors', 'food help for elderly'])(
    'keeps Older Adults without use references for "%s"',
    (q) => keeps('YB-8000', 'Older Adults', q),
  );

  it('keeps Adolescents and Infants for their aliases', () => {
    keeps('YB-9500.0500', 'Adolescents', 'counseling for teens');
    keeps('YB-9500.3300', 'Infants/Toddlers', 'diapers for babies');
  });

  it('still zeroes when the query names no group', () => {
    zeroes('YB-9500.1500', 'Children', 'dental care');
  });

  it.each(['my boyfriend hits me', 'my older brother hits me'])(
    'still zeroes Older Adults for "%s"',
    (q) => zeroes('YB-8000', 'Older Adults', q),
  );

  it('does not give child aliases to Youth', () => {
    zeroes('YB-9500', 'Youth', 'dental care for kids');
  });

  it('a compound code gets the aliases of its identity part', () => {
    keeps(
      'BH-1800.8500 * YB-8000',
      'Homeless Shelter * Older Adults',
      'homeless shelter for seniors',
    );
  });
});

describe('aliasesFor', () => {
  it('matches the key, key.x and key-x', () => {
    expect(aliasesFor('YB-9500.1500')).toContain('Kids');
    expect(aliasesFor('YB-9500.1500-680')).toContain('Kids');
    expect(aliasesFor('YB-8000.1000')).toContain('Seniors');
  });

  it('does not match without a separator or on a parent code', () => {
    expect(aliasesFor('YB-9500.15000')).toEqual([]);
    expect(aliasesFor('YB-9500')).toEqual([]);
    expect(aliasesFor('YB-80001')).toEqual([]);
  });
});
