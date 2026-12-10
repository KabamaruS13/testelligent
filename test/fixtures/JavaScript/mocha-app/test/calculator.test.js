const assert = require('node:assert');

describe('Calculator', function () {
  it('adds', function () {
    console.log('adding 2 and 2');
    assert.strictEqual(2 + 2, 4);
  });

  it('fails', function () {
    assert.strictEqual(2 + 2, 5);
  });

  it.skip('skipped', function () {});

  for (const [a, b, sum] of [[1, 2, 3], [2, 2, 5]]) {
    it(`adds ${a} and ${b}`, function () {
      assert.strictEqual(a + b, sum);
    });
  }

  context('with a broken hook', function () {
    beforeEach(function () { throw new Error('hook broke'); });
    it('never runs', function () {});
  });
});

it('reads the environment', function () {
  assert.strictEqual(process.env.TESTELLIGENT_SAMPLE, 'on');
});
