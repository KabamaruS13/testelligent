/** @jest-environment node */
const Note = () => null;
describe.each(['small', 'large'])('%s widget', (size) => {
  it('isn\'t confused by JSX-like text', () => {
    expect(size.length).toBe(5);
  });
});
