import { BadRequestException } from '@nestjs/common';
import { V2NeedsController } from './v2-needs.controller';

describe('V2NeedsController', () => {
  const controller = new V2NeedsController();

  it('lists the 16 areas in an object, never a bare array', () => {
    const out = controller.list('en');
    expect(Array.isArray(out)).toBe(false);
    expect(out.needs).toHaveLength(16);
    expect(out.needs[0]).toMatchObject({ code: 'N-HOU', name: 'Housing' });
    expect(out.needs[0].needs[0]).toHaveProperty('code');
  });

  it('answers 400 for a missing locale and for a region tag', () => {
    expect(() => controller.list(undefined)).toThrow(BadRequestException);
    expect(() => controller.list('en-US')).toThrow(BadRequestException);
  });

  it('names every code of every need in the one language', () => {
    const out = controller.list('es');
    for (const area of out.needs) {
      expect(area.name.trim()).not.toBe('');
      for (const need of area.needs) expect(need.name.trim()).not.toBe('');
    }
  });
});
