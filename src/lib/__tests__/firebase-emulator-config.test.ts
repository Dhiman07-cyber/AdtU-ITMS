import { describe, expect, it } from 'vitest';
import { validateAuthEmulator } from '../firebase-emulator-config';

describe('isolated Firebase auth emulator configuration', () => {
  it('leaves normal authentication intact', () => {
    expect(validateAuthEmulator(undefined, 'real-project', 'production')).toBe(false);
  });
  it('permits a loopback demo project in development', () => {
    expect(validateAuthEmulator('127.0.0.1:9199', 'demo-itms-local', 'development')).toBe(true);
  });
  it.each([
    ['127.0.0.1:9199', 'demo-itms-local', 'production'],
    ['127.0.0.1:9199', 'real-project', 'development'],
    ['example.com:9199', 'demo-itms-local', 'development'],
  ])('rejects unsafe emulator configuration %s %s %s', (host, project, environment) => {
    expect(() => validateAuthEmulator(host, project, environment)).toThrow();
  });
});
