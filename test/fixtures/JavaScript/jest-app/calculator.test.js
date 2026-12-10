describe('Calculator', () => {
  test('adds', () => {
    console.log('adding 2 and 2');
    expect(2 + 2).toBe(4);
  });

  test('fails', () => {
    expect(2 + 2).toBe(5);
  });

  test.skip('skipped', () => {});

  test.each([[1, 2, 3], [2, 2, 5]])('adds %i and %i', (a, b, sum) => {
    expect(a + b).toBe(sum);
  });

  it.each`
    a    | b    | sum
    ${1} | ${1} | ${2}
  `('table row $a plus $b', ({ a, b, sum }) => {
    expect(a + b).toBe(sum);
  });

  describe('when it doesn\'t round (v1.5)', () => {
    it('keeps 1.5', () => expect(1.5).toBe(1.5));
  });
});

test('reads the environment', () => {
  expect(process.env.TESTELLIGENT_SAMPLE).toBe('on');
});

for (const n of [1, 2]) {
  test(`loop ${n}`, () => expect(n).toBeGreaterThan(0));
}

// test('commented out', () => {});
const text = "test('in a string', () => {})";
test.todo('write more');
