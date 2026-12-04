import { describe, it, expect } from 'vitest';
import { sanitizeNotes } from '../src/core/sanitize.js';

// Notes keep the four highlighters and five pen colours, written the same way every time; any other colour,
// and every other style, is dropped.
describe('note colours', () => {
  it('keeps an allowed highlight and pen colour together', () => {
    expect(sanitizeNotes('<span style="background-color: rgb(196, 238, 186); color: rgb(127, 29, 53);">Wine on green</span>'))
      .toBe('<span style="background-color: rgb(196, 238, 186); color: rgb(127, 29, 53);">Wine on green</span>');
  });
  it('keeps the old yellow (hex or mark) as the yellow highlighter', () => {
    expect(sanitizeNotes('<span style="background:#FFF27A">a</span><mark>b</mark>'))
      .toBe('<span style="background-color: rgb(255, 242, 122);">a</span><span style="background-color: rgb(255, 242, 122);">b</span>');
  });
  it('drops colours that aren’t on the list, and anything else in the style', () => {
    expect(sanitizeNotes('<span style="color: red; background: url(x)">x</span><span style="color: rgb(29, 78, 216); position: fixed">y</span>'))
      .toBe('x<span style="color: rgb(29, 78, 216);">y</span>');
  });
});
