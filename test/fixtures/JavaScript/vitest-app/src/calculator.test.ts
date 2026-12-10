import { describe, expect, it, test } from 'vitest';

interface Row { a: number; b: number; sum: number }

describe('Calculator', () => {
  it('adds', () => {
    console.log('adding 2 and 2');
    expect(2 + 2).toBe(4);
  });

  it('fails', () => {
    expect(2 + 2).toBe(5);
  });

  it.skip('skipped', () => {});

  it.each<Row>([{ a: 1, b: 2, sum: 3 }, { a: 2, b: 2, sum: 5 }])('adds $a and $b', ({ a, b, sum }) => {
    expect(a + b).toBe(sum);
  });

  describe('nested', () => {
    test('works', { timeout: 1000 }, () => {
      expect(true as boolean).toBe(true);
    });
  });
});

test('reads the environment', () => {
  expect(process.env.TESTELLIGENT_SAMPLE).toBe('on');
});
