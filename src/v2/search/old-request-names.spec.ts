import {
  OLD_REQUEST_NAMES,
  oldNameNotices,
  oldNamesSent,
  translateOldNames,
} from './old-request-names';

describe('translateOldNames', () => {
  it('splits coords into lng and lat', () => {
    expect(translateOldNames({ coords: '-88.1,41.8', query: 'x' })).toEqual({
      lng: '-88.1',
      lat: '41.8',
      query: 'x',
    });
  });

  it('is a 400 when coords is not two numbers', () => {
    expect(() => translateOldNames({ coords: '1,2,3' })).toThrow(/coords/);
  });

  it('is a 400 that names lat when coords and lat differ', () => {
    expect(() => translateOldNames({ coords: '-88,41', lat: '40' })).toThrow(
      /coords and lat/,
    );
  });

  it('renames passed_needs to not_needed', () => {
    expect(translateOldNames({ passed_needs: 'N-A', query: 'x' })).toEqual({
      not_needed: 'N-A',
      query: 'x',
    });
  });

  it('turns crisis=declined into crisis=no', () => {
    expect(translateOldNames({ crisis: 'declined' })).toEqual({ crisis: 'no' });
  });

  it('leaves other crisis values alone', () => {
    expect(translateOldNames({ crisis: 'yes' })).toEqual({ crisis: 'yes' });
  });

  it.each([
    ['never', 'emergency_only'],
    ['auto', 'all'],
  ])('turns clarify=%s into questions=%s', (old, now) => {
    expect(translateOldNames({ clarify: old })).toEqual({ questions: now });
    expect(oldNamesSent({ clarify: old }).map((r) => r.old)).toEqual([
      'clarify',
    ]);
  });

  it('leaves an unknown clarify value for validation', () => {
    expect(translateOldNames({ clarify: 'always' })).toEqual({
      clarify: 'always',
    });
  });

  it('drops area_match', () => {
    expect(translateOldNames({ area_match: 'any', query: 'x' })).toEqual({
      query: 'x',
    });
  });

  it('gives the same query for the old and the new form', () => {
    expect(
      translateOldNames({ passed_needs: ['N-A'], crisis: 'declined' }),
    ).toEqual(translateOldNames({ not_needed: ['N-A'], crisis: 'no' }));
  });

  it('accepts the old and new name with the same value', () => {
    expect(
      translateOldNames({
        passed_needs: 'N-A,N-B',
        not_needed: ['N-A', 'N-B'],
      }),
    ).toEqual({ not_needed: ['N-A', 'N-B'] });
  });

  it('is a 400 that names both when the values differ', () => {
    expect.assertions(3);
    try {
      translateOldNames({ passed_needs: 'N-A', not_needed: 'N-B' });
    } catch (error) {
      const body = (error as { getResponse: () => any }).getResponse();
      expect(body.errors[0].parameter).toBe('passed_needs');
      expect(body.errors[0].message).toContain('not_needed');
      expect(body.errors[0].message).toContain('passed_needs');
    }
  });

  it('treats an empty old name as not sent', () => {
    expect(translateOldNames({ passed_needs: '' })).toEqual({
      passed_needs: '',
    });
    expect(oldNamesSent({ passed_needs: '', area_match: '' })).toEqual([]);
  });

  it('does not change its input', () => {
    const input = { passed_needs: 'N-A' };
    translateOldNames(input);
    expect(input).toEqual({ passed_needs: 'N-A' });
  });

  it('passes a non-object through', () => {
    expect(translateOldNames(undefined)).toBeUndefined();
  });
});

describe('oldNamesSent and notices', () => {
  it('lists each old name once', () => {
    expect(
      oldNamesSent({
        passed_needs: 'N-A',
        crisis: 'declined',
        area_match: 'x',
      }).map((row) => row.old),
    ).toEqual(['passed_needs', 'crisis', 'area_match']);
  });

  it('lists nothing for the new forms', () => {
    expect(oldNamesSent({ not_needed: 'N-A', crisis: 'no' })).toEqual([]);
  });

  it('builds one old_parameter notice per old name', () => {
    const notices = oldNameNotices(oldNamesSent({ passed_needs: 'N-A' }));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      code: 'old_parameter',
      parameter: 'passed_needs',
      replaced_by: ['not_needed'],
    });
    expect(notices[0].text).toContain('not_needed');
  });

  it('names the until date when the row has one', () => {
    const row = { ...OLD_REQUEST_NAMES[0], until: '2027-02-01' };
    const [notice] = oldNameNotices([row]);
    expect(notice.until).toBe('2027-02-01');
    expect(notice.text).toContain('2027-02-01');
  });

  it('leaves until out while no date is set', () => {
    const [notice] = oldNameNotices(oldNamesSent({ area_match: 'x' }));
    expect(notice).not.toHaveProperty('until');
  });
});
