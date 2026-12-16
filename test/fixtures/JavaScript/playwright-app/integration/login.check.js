const { test, expect } = require('./fixtures');

test('uses the integration config', async ({ kind }) => {
  expect(kind).toBe('integration');
});

test('fails here too', async () => {
  expect(1 + 1).toBe(3);
});
