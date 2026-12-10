import assert from 'node:assert';

describe('Typed', () => {
  it('runs TypeScript', () => {
    const n: number = 1;
    assert.equal(n, 1);
  });
});
