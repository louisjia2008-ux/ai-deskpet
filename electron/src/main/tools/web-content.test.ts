import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mergedDeadlineTable } from '../../../tests/support/merged-deadline-table';
import { readableHtml, webToolContent } from './web-content';

describe('web tool readable content', () => {
  const html = '<!doctype html><title>Title &amp; facts</title><style>body { color:red }</style><script>steal()</script><main><h1>Heading &lt;1&gt;</h1><p>Before <b>bold</b> after.</p><a href="../guide?q=1&amp;x=2">Read guide</a><img alt="Diagram description"><table><tr><th>A</th><th>B</th></tr><tr><td>12</td><td>34</td></tr></table><pre>if (ok) {\n  print("a  b");\n}</pre><script type="application/ld+json">{"price":29}</script></main><footer>Source note</footer>';
  it('preserves factual text, headings, decoded entities, links, tables, code and structured data', () => {
    const text = readableHtml(html, 'https://example.com/docs/page');
    for (const expected of ['Title: Title & facts', '# Heading <1>', 'Before bold after.', 'Read guide (https://example.com/guide?q=1&x=2)', 'Diagram description', 'A\tB', '12\t34', 'if (ok) {\n  print("a  b");\n}', '{"price":29}', 'Source note']) expect(text).toContain(expected);
    expect(text).not.toContain('steal'); expect(text).not.toContain('color:red');
  });
  it('keeps raw HTML available and leaves plain text and JSON untouched', () => {
    const response = { url: 'https://example.com', contentType: 'text/html', text: html };
    expect(webToolContent(response).text).toBe(readableHtml(html, response.url));
    expect(webToolContent(response, 'html').text).toBe(html);
    for (const contentType of ['text/plain', 'application/json']) expect(webToolContent({ ...response, contentType }).text).toBe(html);
  });
  it('rejects a page with no extracted text while retaining explicitly requested raw HTML', () => {
    const response = { url: 'https://example.com', contentType: 'text/html', text: '<html><script>PRIVATE_SCRIPT</script><style>body{color:red}</style></html>' };
    expect(() => webToolContent(response)).toThrow(expect.objectContaining({ code: 'tool.network', detail: 'web.emptyContent' }));
    expect(webToolContent(response, 'html').text).toBe(response.text);
  });
  it('resolves links using the document base URL', () => {
    expect(readableHtml('<base href="/guide/"><a href="intro">Intro</a>', 'https://example.com/page')).toContain('https://example.com/guide/intro');
  });
  it('preserves significant whitespace inside preformatted code', () => {
    const code = 'text = """a  \n\n\n  b"""';
    expect(readableHtml(`<pre>${code}</pre>`, 'https://example.com')).toContain(code);
  });
  it('preserves table and column-header boundaries through paging without marking row headers as columns', () => {
    const response = { url: 'https://example.com/list', contentType: 'text/html',
      text: '<table><thead><tr><td>Campus</td><td>Open day</td></tr></thead><tbody>' +
        '<tr><th scope="row">Alpha</th><td>21 December 2026</td></tr>'.repeat(12) + '</tbody></table>' +
        '<table><tr><th>Label</th><th>Deadline</th></tr><tr><td>Beta</td><td>22 December 2026</td></tr></table>' };
    const whole = readableHtml(response.text, response.url);
    expect(whole.match(/~~~tsv/gu)).toHaveLength(2);
    expect(whole).toContain('Columns: Campus\tOpen day'); expect(whole).toContain('Columns: Label\tDeadline');
    expect(whole).not.toContain('Columns: Alpha'); expect(whole).toContain('Alpha\t21 December 2026');
    const first = webToolContent(response, 'text', { maxCharacters: 256 });
    const rest = webToolContent(response, 'text', { offset: first.nextOffset! });
    expect(rest.sourceSHA256).toBe(first.sourceSHA256); expect(first.text + rest.text).toBe(whole);
    expect(readableHtml('<table><tr><th></th></tr></table>', response.url)).toBe('');
    expect(readableHtml('<pre>~~~tsv\n\n~~~</pre>', response.url)).toContain('~~~tsv\n\n~~~');
  });
  it('handles malformed and deeply nested input without executing links or dropping their labels', () => {
    const text = readableHtml('<div>'.repeat(2_000) + '<a href="javascript:alert(1)">Label</a><p>Last', 'https://example.com');
    expect(text).toContain('Label'); expect(text).toContain('Last'); expect(text).not.toContain('javascript:');
  });
  it('pages the complete logical grid with stable links, row headers and literal code', () => {
    const code = '~~~tsv-grid\nGrid columns: X\tY\n\n  Table row: a  b  \n~~~';
    const source = mergedDeadlineTable.replace('<td>Alpha University</td>', '<th scope="row"><a href="/alpha">Alpha University</a></th>');
    const response = { url: 'https://example.org/list', contentType: 'text/html',
      text: `<p>Read the table.</p>${source}<pre>${code}</pre><script type="application/ld+json">{"value":42}</script>` };
    const whole = readableHtml(response.text, response.url);
    expect(whole).toContain('Grid columns: School\tOpen day\tApplication deadline');
    expect(whole).toMatch(/Table row:\s*Alpha University \(https:\/\/example.org\/alpha\)/u);
    expect(whole).not.toMatch(/Table header:\s*Alpha University/u);
    expect(whole).toContain('Read the table.'); expect(whole).toContain(code); expect(whole).toContain('{"value":42}');
    const digest = createHash('sha256').update(whole).digest('hex');
    let offset = 0, joined = '';
    do {
      const page = webToolContent(response, 'text', { offset, maxCharacters: 256 });
      expect(page.sourceSHA256).toBe(digest);
      joined += page.text; offset = page.nextOffset ?? whole.length;
    } while (offset < whole.length);
    expect(whole.length).toBeGreaterThan(256); expect(joined).toBe(whole);
  });
  it('does not turn an empty merged table into evidence of a nonempty page', () => {
    const response = { url: 'https://example.org/list', contentType: 'text/html',
      text: '<table><tr><th colspan="2"></th></tr><tr><td></td><td></td></tr></table>' };
    expect(readableHtml(response.text, response.url)).toBe('');
    expect(() => webToolContent(response)).toThrow(expect.objectContaining({ detail: 'web.emptyContent' }));
  });
});
