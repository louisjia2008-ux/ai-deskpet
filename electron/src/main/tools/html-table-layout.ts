import type { DefaultTreeAdapterMap } from 'parse5';

type Element = DefaultTreeAdapterMap['element'];
const elements = (parent: Element) => parent.childNodes.filter((node): node is Element => 'tagName' in node);
const attr = (cell: Element, name: string) => cell.attrs.find(attribute => attribute.name === name)?.value;
const cellsOf = (row: Element) => elements(row).filter(cell => cell.tagName === 'th' || cell.tagName === 'td');
const rowScope = (cell: Element) => /^row(?:group)?$/iu.test(attr(cell, 'scope') ?? '');

export function columnHeadings(row: Element, cells = cellsOf(row)): boolean {
  if (cells.some(rowScope)) return false;
  return row.parentNode?.nodeName === 'thead' || cells.length > 0 && cells.every(cell => cell.tagName === 'th');
}

// A readable TSV row must remain one line. Keep other markup readable in the
// original table, but don't project nested tables or preformatted/block text onto columns.
const inline = new Set('a abbr b bdi bdo cite code del em i img ins label mark s small span strong sub sup time u wbr'.split(' '));
function inlineText(cell: Element): string | undefined {
  const parts: string[] = [], stack = [...cell.childNodes].reverse();
  while (stack.length) {
    const node = stack.pop()!;
    if ('value' in node) parts.push(node.value);
    else if ('tagName' in node) {
      if (!inline.has(node.tagName)) return;
      if (node.tagName === 'img') {
        const alt = attr(node, 'alt') ?? '';
        if (/[\t\r\n]/u.test(alt)) return;
        parts.push(alt);
      }
      for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]!);
    }
  }
  return parts.join('').replace(/\s+/gu, ' ').trim();
}

function span(cell: Element, name: 'rowspan' | 'colspan'): number {
  const value = attr(cell, name)?.trim();
  if (value === undefined) return 1;
  return /^\d+$/u.test(value) ? Number(value) : NaN;
}

export const gridText = {
  start: '~~~tsv-grid', unmapped: '~~~tsv-unmapped', columns: 'Grid columns: ', header: 'Table header: ', row: 'Table row: ',
};

export interface HtmlTableLayout {
  rows: Element[];
  /** Only a validated rectangular header band gets a logical column line. */
  header?: { last: Element; labels: string[] };
}

export function mergedTableLayout(table: Element): HtmlTableLayout | undefined {
  const rows = elements(table).flatMap(group => group.tagName === 'tr' ? [group] :
    /^(?:thead|tbody|tfoot)$/u.test(group.tagName) ? elements(group).filter(row => row.tagName === 'tr') : []);
  const cells = rows.map(cellsOf);
  const headings = rows.map((row, i) => columnHeadings(row, cells[i]));
  if (!headings.some((header, i) => header && headings[i - 1]) &&
    !cells.some(row => row.some(cell => span(cell, 'rowspan') !== 1 || span(cell, 'colspan') !== 1))) return;

  const layout: HtmlTableLayout = { rows };
  const height = headings.indexOf(false);
  if (height < 1 || height > 64 || headings.slice(height).some(Boolean)) return layout;
  const group = rows[0]!.parentNode;
  const grid: Element[][] = Array.from({ length: height }, () => []);
  const labels = new Map<Element, string>();
  for (let y = 0; y < height; y++) {
    if (rows[y]!.parentNode !== group) return layout;
    let x = 0;
    for (const cell of cells[y]!) {
      while (grid[y]![x]) x++;
      const width = span(cell, 'colspan');
      let depth = span(cell, 'rowspan');
      // Zero means the rest of this row group, never the following tbody.
      if (depth === 0 && rows[height]!.parentNode !== group) depth = height - y;
      if (!(width >= 1 && x + width <= 128 && depth >= 1 && y + depth <= height)) return layout;
      const label = inlineText(cell);
      if (label === undefined || attr(cell, 'headers') !== undefined) return layout;
      labels.set(cell, label);
      for (let dy = y; dy < y + depth; dy++) for (let dx = x; dx < x + width; dx++) {
        if (grid[dy]![dx]) return layout; // Overlap is not a new free column.
        grid[dy]![dx] = cell;
      }
      x += width;
    }
  }
  const width = grid[0]!.length;
  if (grid.some(row => row.length !== width || Array.from(row).some(cell => !cell))) return layout;
  // Body spans or explicit header references need their own association model.
  // Do not shift a later school/date into a vacancy or copy a value across rows.
  if (rows[height]!.parentNode?.nodeName === 'thead' || cells.slice(height).some(row => row.length !== width || row.some(cell =>
    span(cell, 'rowspan') !== 1 || span(cell, 'colspan') !== 1 || attr(cell, 'headers') !== undefined ||
    !/^(?:row)?$/iu.test(attr(cell, 'scope') ?? '') || inlineText(cell) === undefined))) return layout;

  const leaves = grid[height - 1]!.map((_, x) => {
    for (let y = height - 1; y >= 0; y--) {
      const row = grid[y]!, cell = row[x]!;
      // A group label alone never identifies one of its child columns.
      if (cell === row[x - 1] || cell === row[x + 1]) break;
      const label = labels.get(cell);
      if (label) return label;
    }
    return '—';
  });
  if (leaves.some(label => label !== '—')) layout.header = { last: rows[height - 1]!, labels: leaves };
  return layout;
}
