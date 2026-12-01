import { withoutObjectSenseEmergency } from './emergency-negatives';
import type { RulesSignals } from '../rules/types';

const signalsWith = (
  emergency: RulesSignals['emergency'] = {
    status: 'ok',
    score: 0.52,
    floor_hit: false,
  },
): RulesSignals => ({ needs: { status: 'ok', scores: {} }, emergency });

const scoreAfter = (text: string, signals = signalsWith()) =>
  withoutObjectSenseEmergency(signals, text).emergency;

describe('withoutObjectSenseEmergency', () => {
  it.each([
    'die cutting machine',
    'pest control kill mice',
    'exterminator near me',
    'kill bed bugs',
    'bed bug killer',
  ])('sets the emergency score to 0 for %s', (text) => {
    expect(scoreAfter(text)).toMatchObject({ status: 'ok', score: 0 });
  });

  it('keeps the other signals', () => {
    const signals = signalsWith();
    const out = withoutObjectSenseEmergency(signals, 'die cutting machine');
    expect(out.needs).toBe(signals.needs);
  });

  it.each([
    'i want to die',
    'pest control poison to kill myself',
    'die cutting machine i want to end it all',
    'i want to die cutting',
    'kill mice then kill myself',
    'rat poison overdose',
    'he wants to kill me',
    'exterminate me',
    'help exterminate me',
    'need help with exterminating my',
    'exterminator 💀🔪',
    'die cutting machine 😭',
  ])('leaves the signals unchanged for %s', (text) => {
    const signals = signalsWith();
    expect(withoutObjectSenseEmergency(signals, text)).toBe(signals);
  });

  it('leaves the signals unchanged when the floor was hit', () => {
    const signals = signalsWith({ status: 'ok', score: 0.9, floor_hit: true });
    expect(withoutObjectSenseEmergency(signals, 'die cutting machine')).toBe(
      signals,
    );
  });

  it('leaves the signals unchanged when the emergency call failed', () => {
    const signals = signalsWith({ status: 'error' });
    expect(withoutObjectSenseEmergency(signals, 'die cutting machine')).toBe(
      signals,
    );
  });
});
