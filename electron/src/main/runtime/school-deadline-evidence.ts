import { gridText } from '../tools/html-table-layout';

const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const monthName = 'Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?';
const calendarDate = new RegExp([
  String.raw`(?<!\d)(?<year>\d{4})[-/.年](?<month>\d{1,2})[-/.月](?<day>\d{1,2})(?!\d)[日号]?`,
  String.raw`(?<![\d年/-])(?<shortMonth>\d{1,2})[月/](?<shortDay>\d{1,2})(?![\d/])[日号]?`,
  String.raw`\b(?<monthFirst>${monthName})\.?\s+(?<usDay>\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(?<usYear>\d{4}))?\b`,
  String.raw`\b(?<ukDay>\d{1,2})(?:st|nd|rd|th)?\s+(?<dayFirst>${monthName})\b\.?(?:,?\s+(?<ukYear>\d{4}))?\b`,
].join('|'), 'giu');

function* datesIn(text: string) {
  for (const match of text.matchAll(calendarDate)) {
    const g = match.groups!;
    const named = g.monthFirst ?? g.dayFirst;
    const month = named ? months.indexOf(named.slice(0, 3).toLowerCase()) + 1 : Number(g.month ?? g.shortMonth);
    const day = Number(g.day ?? g.shortDay ?? g.usDay ?? g.ukDay);
    const year = g.year ?? g.usYear ?? g.ukYear;
    const endOfMonth = new Date(0);
    endOfMonth.setUTCFullYear(Number(year ?? 2000), month, 0);
    if (month >= 1 && month <= 12 && day >= 1 && day <= endOfMonth.getUTCDate()) {
      yield { key: `${year ?? ''}/${month}/${day}`, start: match.index, end: match.index + match[0].length };
    }
  }
}

const visibleText = (text: string): string => text.normalize('NFKC')
  .replace(/\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/gu, '$1')
  // readableHtml renders an anchor as “label (absolute URL)”. Strip only
  // the link destination; keep other parentheses and all row delimiters.
  .replace(/ *\((?:https?:\/\/|www\.|mailto:)(?:[^()\s<>|]|\([^()\s<>|]*\))*\)/giu, '')
  .replace(/(?:https?:\/\/|www\.)[^\s<>|，。]+/giu, ' ')
  .replace(/\*\*|__/gu, '');
const schoolLabel = (text: string): string => text.trim().replace(/^(?:[-*•]|\d+[.)])\s+/u, '')
  .replace(/^[\s"“]+|[\s"”:：]+$/gu, '').replace(/’/gu, "'").replace(/\s+/gu, ' ');
const institution = /\b(?:university|college|school|institute|academy|polytechnic)\b|大学|学校|学院/iu;
const explicitAlias = /^(.+?)\s*\(([A-Z][A-Z0-9.]{1,11})\)$/u;
// A source can introduce its name before using just the initials in a
// deadline statement. Don't include a preceding prose phrase in that name.
const introducedName = /^((?:\p{Lu}[\p{L}\p{N}.'’-]*\s+|(?:of|at|the|and|&)\s+)*\p{Lu}[\p{L}\p{N}.'’-]*\s*\([A-Z][A-Z0-9.]{1,11}\))(?=$|[\s,.:–—-])/u;
const clauseBreak = /[。!?！？;；]|(?<!\b(?:St|Ste|Mt|Ft|Dr))\.(?=\s+\p{L})/iu;
const deadlineSuffix = /(?:['’]s)?\s*\b(?:(?:application|admissions?|registration|submission)\s+)*(?:deadlines?|closing date|applications? (?:close[sd]?|(?:are |is )?due))\b(?:\s+(?:is|are|falls|on|by|of|at))*\s*[:：–—-]?$|(?:的)?(?:申请|报名|入学|招生|注册|提交)*(?:截止(?:日期|时间|日)?|最后期限)(?:为|是|于|在|到|至)?\s*[:：–—-]?$/iu;
const schoolColumn = /^(?:(?:school|university|college|institution)(?: name)?|name|(?:学校|院校)(?:名称)?)$/iu;
const columnDivider = /^:?-{3,}:?$/u;
interface TableColumns { school: number; deadline: number; width?: number }
const deadlineColumn = (cell: string) => deadlineSuffix.exec(cell.replace(/^(?:final|priority|early|regular)\s+/iu, ''))?.index === 0;

function headerColumns(cells: string[], marked: boolean, inferHeader: boolean): TableColumns | undefined {
  const deadline = cells.findIndex(deadlineColumn);
  const school = cells.findIndex(cell => schoolColumn.test(cell));
  if (!marked && deadline < 0 && school < 0) {
    if (!inferHeader || cells.filter(cell => /\p{L}/u.test(cell)).length < 2 || cells.some(cell => !datesIn(cell).next().done)) return;
  }
  // An explicit but unrelated header disables the bare-date fallback. When
  // the school column moves, bind the pair by both headings, not position.
  if (school >= 0) return { school, deadline };
  if (deadline === 0) return { school: cells.length === 2 ? 1 : -1, deadline };
  return { school: 0, deadline };
}

function gridColumns(cells: string[]): TableColumns | undefined {
  const isSchool = (cell: string) => schoolColumn.test(cell);
  if (cells.filter(isSchool).length !== 1 || cells.filter(deadlineColumn).length !== 1) return;
  return { school: cells.findIndex(isSchool), deadline: cells.findIndex(deadlineColumn), width: cells.length };
}

function dateSubject(prefix: string, heading: string): string {
  const lead = prefix.trim().replace(/^[,，]\s*/u, '').replace(/^(?:and|while|whereas)\s+/iu, '');
  const forSchool = /^(?:the )?(?:application |admissions? )?(?:deadline|closing date) (?:for|at) (.+?)(?: is(?: on)?| falls on)?\s*[:–—-]?$/iu.exec(lead);
  if (forSchool) return forSchool[1]!;
  const relation = deadlineSuffix.exec(lead);
  if (relation) return lead.slice(0, relation.index).replace(/[\s:：,，–—-]+$/u, '') || heading;
  // A labelled list entry such as “Alpha University: 20 Dec 2026”.
  const label = /^(.+?)\s*[:：,，–—-]$/u.exec(lead);
  return label?.[1] ?? '';
}

type SchoolAliases = Map<string, string | null>;
interface PageEvidence { dates: Map<string, Set<string>>; aliases: SchoolAliases }

function rememberAlias(aliases: SchoolAliases, label: string, full: string): void {
  const previous = aliases.get(label);
  aliases.set(label, previous === undefined || previous === full ? full : null);
}

/** Each cited page indexes dates to the school labels actually paired with
 * them. Resolve aliases at lookup: a later read can disambiguate a short
 * name or reveal that two different schools share it. */
export class SchoolDeadlineEvidence {
  readonly #pages = new Map<string, PageEvidence>();
  readonly #aliases: SchoolAliases = new Map();

  #alias(page: PageEvidence, label: string, full: string): void {
    rememberAlias(page.aliases, label, full);
    rememberAlias(this.#aliases, label, full);
  }

  #sourceSchool(text: string, page: PageEvidence): string {
    const label = schoolLabel(text);
    const alias = explicitAlias.exec(label);
    let full = label.toLowerCase();
    if (alias && institution.test(alias[1]!)) {
      full = alias[1]!.trim().toLowerCase();
      this.#alias(page, label.toLowerCase(), full);
      this.#alias(page, alias[2]!.toLowerCase(), full);
    }
    const short = full.replace(/\s+(?:university|college|school)$/u, '');
    if (short !== full && !institution.test(short)) this.#alias(page, short, full);
    return full;
  }

  #identity(label: string): string | null {
    const full = this.#aliases.get(label);
    return full === undefined ? label : full;
  }

  record(url: string, text: string, partial = false): void {
    const page: PageEvidence = this.#pages.get(url) ?? { dates: new Map(), aliases: new Map() };
    this.#pages.set(url, page);
    const add = (label: string, key: string): void => {
      const school = this.#sourceSchool(label, page);
      if (!school || !/\p{L}/u.test(school)) return;
      // A dated source can also support a yearless table entry.
      for (const date of new Set([key, key.slice(key.indexOf('/'))])) {
        const names = page.dates.get(date) ?? new Set<string>();
        names.add(school);
        page.dates.set(date, names);
      }
    };
    let heading = '', columns: TableColumns | undefined;
    const tables: Array<{ outer: TableColumns | undefined; fence: string }> = [];
    let markdownTable = false, gridCode = false;
    const lines = visibleText(text).split(/\r?\n/u);
    for (const [index, line] of lines.entries()) {
      const trimmed = line.trim();
      if (!trimmed) {
        // A blank line ends a GFM table. Inside HTML, only the actual table
        // boundary resets the layout: the reader also puts blanks between rows.
        if (markdownTable) { columns = undefined; markdownTable = false; }
        continue;
      }
      if (partial && /^\[offset \d+\]$/u.test(trimmed)) {
        // Search excerpts can omit entire tables between two matches.
        tables.length = 0; columns = undefined; markdownTable = false; gridCode = false; heading = '';
        continue;
      }
      const fence = tables.at(-1)?.fence;
      if ((fence === gridText.unmapped || fence === gridText.start) && trimmed === '```') {
        gridCode = !gridCode;
        continue;
      }
      if (gridCode) continue;
      if (trimmed === '~~~tsv' || trimmed === gridText.start || trimmed === gridText.unmapped || trimmed === '~~~') {
        markdownTable = false;
        if (trimmed !== '~~~') {
          tables.push({ outer: tables.length ? columns : undefined, fence: fence === gridText.unmapped ? fence : trimmed });
          columns = undefined;
        } else columns = tables.pop()?.outer;
        heading = '';
        continue;
      }
      if (fence === gridText.unmapped) continue;
      if (fence === gridText.start) {
        if (line.startsWith(gridText.columns)) columns = gridColumns(line.slice(gridText.columns.length).split('\t').map(cell => cell.trim()));
        if (columns?.width && line.startsWith(gridText.row) && !(partial && index === lines.length - 1)) {
          const cells = line.slice(gridText.row.length).split('\t');
          // The DOM row was rectangular. The reader trims trailing empty cells.
          if (cells.length > columns.width) continue;
          const dates = [...datesIn(cells[columns.deadline] ?? '')];
          if (dates.length === 1) add(cells[columns.school] ?? '', dates[0]!.key);
        }
        continue;
      }
      // A slice starting mid-grid has neither the full header geometry nor the
      // scope of its rows. Its physical headings must not become a flat header.
      if (partial && (line.startsWith(gridText.header) || line.startsWith(gridText.columns) || line.startsWith(gridText.row))) continue;
      const markedHeader = line.startsWith('Columns: ') || trimmed === 'Columns:';
      if (markedHeader) columns = { school: -1, deadline: -1 }; // Includes a single merged header cell.
      if (/[|\t]/u.test(line)) {
        heading = '';
        const cells = (line.includes('\t') ? line.replace(/^Columns: /u, '').split('\t') : trimmed.replace(/^\||\|$/gu, '').split('|')).map(cell => cell.trim());
        if (cells.every(cell => columnDivider.test(cell))) continue;
        const markdownHeader = !tables.length && /^\s*\|?\s*:?-{3,}:?\s*\|/u.test(lines[index + 1] ?? '');
        if (markdownHeader) markdownTable = true;
        const header = headerColumns(cells, markedHeader || markdownHeader, !columns || !tables.length && !markdownTable);
        if (header) { columns = header; continue; }
        const cell = cells[columns?.deadline ?? 1] ?? '';
        const dates = [...datesIn(cell)];
        const date = dates[0];
        if (date && dates.length === 1) {
          // Without a header, accept a simple school/date pair, not e.g.
          // “campus opened on <date>” or a row with competing date columns.
          const bareDate = !cell.slice(0, date.start).trim() && !cell.slice(date.end).trim();
          if (columns || !partial && bareDate && [...datesIn(line)].length === 1) add(cells[columns?.school ?? 0] ?? '', date.key);
        }
        continue;
      }
      // A wrapped caption or a cell containing a paragraph cannot turn a
      // table with unrelated headings back into a headerless school/date list.
      if (tables.length) continue;
      columns = undefined;
      markdownTable = false;
      const title = /^#{1,6}\s+(.+)$/u.exec(line.trim());
      for (const clause of line.split(clauseBreak)) {
        // A declaration supplies identity, never a date.
        const introduction = introducedName.exec(clause.trim().replace(/^#{1,6}\s+/u, ''));
        if (introduction) this.#sourceSchool(introduction[1]!, page);
        let start = 0;
        for (const date of datesIn(clause)) {
          const school = dateSubject(clause.slice(start, date.start), heading);
          add(school, date.key);
          start = date.end;
          heading = '';
        }
        heading = '';
      }
      // Only an immediately preceding, explicit Markdown heading can supply
      // the missing subject of a “Deadline: …” line.
      if (title) heading = title[1]!;
    }
  }

  supportedSchool(school: string, dateCell: string, citations: readonly string[]): string | undefined {
    const identity = this.#identity(schoolLabel(visibleText(school)).toLowerCase());
    const claimed = new Set([...datesIn(visibleText(dateCell))].map(date => date.key));
    if (!identity || claimed.size !== 1) return undefined;
    const [date] = claimed;
    for (const url of citations) {
      const page = this.#pages.get(url);
      if (!page) continue;
      for (const name of page.dates.get(date!) ?? []) {
        // A source may explicitly define its own AU even if the unqualified
        // name in a draft would be ambiguous across all pages.
        const local = page.aliases.get(name);
        if ((local === undefined ? this.#identity(name) : local) === identity) return identity;
      }
    }
    return undefined;
  }
}
