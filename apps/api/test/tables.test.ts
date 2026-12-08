import { describe, it, expect } from 'vitest';
import { sanitizeNotes } from '../src/core/sanitize.js';

// Tables in notes keep rows and cells; a cell keeps its fill, colour, size and alignment (checked, written again);
// words in a table keep any colour and size. Nothing else survives.
describe('note tables', () => {
  it('keeps a table with cell colours, size, alignment and spans', () => {
    expect(sanitizeNotes('<table><tbody><tr><td style="background-color: rgb(255, 255, 0); color: rgb(192, 0, 0); font-size: 20px; text-align: center;" colspan="2">Big</td></tr><tr><th>A</th><td rowspan=3>B</td></tr></tbody></table>'))
      .toBe('<table><tbody><tr><td style="background-color: rgb(255, 255, 0); color: rgb(192, 0, 0); font-size: 20px; text-align: center;" colspan="2">Big</td></tr><tr><th>A</th><td rowspan="3">B</td></tr></tbody></table>');
  });
  it('keeps any colour and size on words inside a table, but not outside one', () => {
    expect(sanitizeNotes('<table><tr><td><span style="color: rgb(1, 2, 3); font-size: 24px">in</span></td></tr></table><span style="color: rgb(1, 2, 3)">out</span>'))
      .toBe('<table><tr><td><span style="color: rgb(1, 2, 3); font-size: 24px;">in</span></td></tr></table>out');
  });
  it('drops everything else on a cell: other styles, bad values, handlers, classes', () => {
    expect(sanitizeNotes('<td style="background: url(javascript:x); color: rgb(300, 0, 0); font-size: 99px; position: fixed; text-align: left" onclick="x" class="xl65" colspan="999" width="9">c</td>'))
      .toBe('<td>c</td>');
    expect(sanitizeNotes('<td style="color: expression(alert(1)); background-color: rgb(1,2,3)">c</td>')).toBe('<td style="background-color: rgb(1, 2, 3);">c</td>');
  });
  it('turns tfoot into tbody and drops col, caption tags and table attributes', () => {
    expect(sanitizeNotes('<table border="1" style="width:900px" onmouseover="x"><colgroup><col width="80"></colgroup><tfoot><tr><td>x</td></tr></tfoot></table>'))
      .toBe('<table><tbody><tr><td>x</td></tr></tbody></table>');
  });
});
