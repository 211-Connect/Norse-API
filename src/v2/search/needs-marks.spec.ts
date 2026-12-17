import { marksOf } from './needs-marks';

describe('marksOf', () => {
  it('merges the old passed_needs into not_needed once', () => {
    expect(
      marksOf({
        passed_needs: ['N-HOU', 'N-FOD'],
        not_needed: ['N-FOD', 'N-MON'],
      }).notNeeded,
    ).toEqual(['N-FOD', 'N-MON', 'N-HOU']);
  });

  it('reads unanswered and needs as sent', () => {
    const m = marksOf({ needs: ['N-HOU'], unanswered: ['N-FOD'] });
    expect(m.needs).toEqual(['N-HOU']);
    expect(m.unanswered).toEqual(['N-FOD']);
  });

  it('maps the old crisis=declined to no', () => {
    expect(marksOf({ crisis: 'declined' }).crisis).toBe('no');
    expect(marksOf({ crisis: 'no' }).crisis).toBe('no');
    expect(marksOf({ crisis: 'unanswered' }).crisis).toBe('unanswered');
    expect(marksOf({}).crisis).toBeUndefined();
  });

  it('crisis=yes is the hotline urgency U-0, also against another urgency', () => {
    expect(marksOf({ crisis: 'yes' }).urgency).toBe('U-0');
    expect(marksOf({ crisis: 'yes', urgency: 'U-2' }).urgency).toBe('U-0');
  });

  it('keeps a caller urgency otherwise', () => {
    expect(marksOf({ urgency: 'U-2' }).urgency).toBe('U-2');
    expect(marksOf({ crisis: 'no', urgency: 'U-0' }).urgency).toBe('U-0');
    expect(marksOf({}).urgency).toBeUndefined();
  });
});
