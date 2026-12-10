import { expect, test } from '@playwright/test';

// None of these open a page, so no browser is needed.
test.describe('Calculator', () => {
  test('adds', { tag: '@fast' }, async () => {
    console.log('adding 2 and 2');
    expect(2 + 2).toBe(4);
  });

  test('fails', async () => {
    expect(2 + 2).toBe(5);
  });

  test.skip('skipped', async () => {});
});

test('reads the environment', async () => {
  await test.step('look it up', async () => {
    expect(process.env.TESTELLIGENT_SAMPLE).toBe('on');
  });
});
