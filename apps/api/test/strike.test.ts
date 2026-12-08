import { describe, it, expect } from 'vitest';
import { sanitizeNotes } from '../src/core/sanitize.js';

// Strikethrough (⌘⇧X) is kept, written as <s> however the browser or a paste spells it.
describe('note strikethrough', () => {
  it('keeps <s>, and turns <strike> and <del> into <s>', () => {
    expect(sanitizeNotes('<s>a</s><strike>b</strike><del class="x" onclick="y">c</del>')).toBe('<s>a</s><s>b</s><s>c</s>');
  });
  it('keeps it inside other formatting', () => {
    expect(sanitizeNotes('<p><b><strike>Paid</strike></b> later</p>')).toBe('<p><b><s>Paid</s></b> later</p>');
  });
});
