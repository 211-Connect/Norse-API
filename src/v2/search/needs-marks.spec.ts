import { marksOf } from './needs-marks';

describe('marksOf', () => {
  it('reads unanswered and needs as sent', () => {
    const m = marksOf({ needs: ['N-HOU'], unanswered: ['N-FOD'] });
    expect(m.needs).toEqual(['N-HOU']);
    expect(m.unanswered).toEqual(['N-FOD']);
  });

  it('reads crisis as sent', () => {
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
