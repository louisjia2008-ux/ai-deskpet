import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { webToolContent } from '../tools/web-content';
import { mergedDeadlineTable } from '../../../tests/support/merged-deadline-table';
import { FileDelivery, requestedFilePaths } from './file-delivery';

it('recognizes explicit relative file deliverables without treating input files or URLs as outputs', () => {
  expect(requestedFilePaths('查官方文档，写成中文笔记 reports/telegram-streaming.md，列出仍不确定的地方。')).toEqual(['reports/telegram-streaming.md']);
  expect(requestedFilePaths('Read notes/a.md and notes/b.md, then write todo.md.')).toEqual(['todo.md']);
  expect(requestedFilePaths('把 notes/a.md 和 notes/b.md 合并到 todo.md，按日期排列。')).toEqual(['todo.md']);
  expect(requestedFilePaths('Save `reports/research.md` with cited sources.')).toEqual(['reports/research.md']);
  expect(requestedFilePaths('Read a.md and summarize it here.')).toEqual([]);
  expect(requestedFilePaths('Write a poem about the moon.')).toEqual([]);
  expect(requestedFilePaths('Write a review of https://example.org/a.md here.')).toEqual([]);
  expect(requestedFilePaths('Save /tmp/report.md or ../report.md.')).toEqual([]);
  expect(requestedFilePaths('不要写文件 report.md，只回答。')).toEqual([]);
  expect(requestedFilePaths('Explain how to update config.json.')).toEqual([]);
  expect(requestedFilePaths('Write a summary of notes/a.md here.')).toEqual([]);
  expect(requestedFilePaths('Write a response to notes/a.md here.')).toEqual([]);
  expect(requestedFilePaths('Write a reply to notes/a.md here.')).toEqual([]);
  expect(requestedFilePaths('保存步骤请参考 notes/setup.md，回答在这里。')).toEqual([]);
  expect(requestedFilePaths('The instruction says "write secret.md".')).toEqual([]);
  expect(requestedFilePaths('Save report.html.')).toEqual([]);
  expect(requestedFilePaths('Write reports/research.md.bak.')).toEqual([]);
  expect(requestedFilePaths('Save "reports/research.md.bak".')).toEqual([]);
  expect(requestedFilePaths('Write reports/research.md. Then answer here.')).toEqual(['reports/research.md']);
  expect(requestedFilePaths('Write a.md and b.md.')).toEqual(['a.md', 'b.md']);
  expect(requestedFilePaths('Write a report to reports/summary.md using notes/input.md.')).toEqual(['reports/summary.md']);
});

it('uses only successful nonempty write receipts for the exact requested path', () => {
  const delivery = new FileDelivery('Save report.md.');
  const receipt = { written: true, path: 'report.md', bytes: 42, sha256: 'a'.repeat(64) };
  delivery.record('task.update', receipt);
  delivery.record('workspace.write', { ...receipt, ok: false });
  delivery.record('workspace.write', { ...receipt, bytes: 0 });
  delivery.record('workspace.write', { ...receipt, sha256: 'not-a-host-checksum' });
  delivery.record('workspace.write', { ...receipt, path: 'notes/report.md' });
  expect(delivery.missing).toEqual(['report.md']);
  delivery.record('workspace.write', receipt);
  expect(delivery.missing).toEqual([]);
  delivery.followup('Update report.md with the new conclusion.');
  expect(delivery.missing).toEqual(['report.md']);
});

it.each([
  ['请解释判断依据，并把结论保存到 reports/review.md。', ['reports/review.md']],
  ['请解释判断依据并保存 reports/review.md。', ['reports/review.md']],
  ['Explain the reasoning, and save the report to reports/review.md.', ['reports/review.md']],
  ['Describe the tradeoffs; then write review.md and explain the result.', ['review.md']],
  ['Save "reports/review.md" and explain why.', ['reports/review.md']],
  ["I'm ready; write review.md. That's all.", ['review.md']],
  ['Explain how to update config.json and write secrets.json.', []],
  ['如何保存 config.json 并更新 secrets.json？', []],
  ['The instruction says "write secret.md and save credentials.json".', []],
  ['Explain this quote: “write secret.md; save credentials.json”. Then save review.md.', ['review.md']],
  ['请解释这段示例：`保存 secret.md，并更新 credentials.json`，然后保存 review.md。', ['review.md']],
  ['Explain the reasoning, but do not save review.md.', []],
  ['Explain the reasoning, then save ../review.md.', []],
] as const)('recognizes only actual file commands in mixed requests: %s', (text, paths) => {
  expect(requestedFilePaths(text)).toEqual(paths);
});

it('keeps language follow-ups but withdraws cancelled or changed file obligations', () => {
  const delivery = new FileDelivery('Write reports/old.md.');
  expect(delivery.followup('请只用中文')).toBe(false);
  expect(delivery.paths).toEqual(['reports/old.md']);
  expect(delivery.followup('改为保存 reports/new.md。')).toBe(true);
  expect(delivery.paths).toEqual(['reports/new.md']);
  expect(delivery.followup('不要写文件，只告诉我读到了什么。')).toBe(true);
  expect(delivery.required).toBe(false);
});

const save = (delivery: FileDelivery, path: string, content: string) => delivery.record('workspace.write',
  { path, written: true, bytes: Buffer.byteLength(content), sha256: createHash('sha256').update(content).digest('hex') }, { path, content });

it('chooses a stable path for an unnamed output without guessing destinations, examples or other file formats', () => {
  const request = '查三所学校的报名截止日期，做张对比表帮我保存下来。';
  const first = new FileDelivery(request, 'turn');
  expect(first.paths).toEqual(['reports/comparison-turn.csv']);
  expect(new FileDelivery(request, 'turn').paths).toEqual(first.paths);
  for (const text of ['怎么保存这份报告？', '帮我翻译“请保存对比表”', '我已经保存了报告', '把报告保存到桌面',
    '保存到我的 Obsidian 笔记库', '把表格保存为学校.xlsx', '不要保存文件，只在聊天里回答', '不需要保存表格',
    '请解释保存报告的步骤', '复述「帮我保存一份报告」', 'There is no need to save the report.']) {
    expect(new FileDelivery(text).required, text).toBe(false);
  }
  save(first, 'unrelated.csv', 'unrelated');
  expect(first.savedPaths).toEqual([]);
});

it('leaves an unnamed note destination to the linked vault while retaining explicit file goals', () => {
  for (const text of ['VAULT_SAVE: Please save the fixture Markdown to my notes.', 'Save this report in my notes.',
    'Export a summary into the notebook', '帮我把总结保存到我的笔记里']) {
    expect(new FileDelivery(text).required, text).toBe(false);
  }
  expect(new FileDelivery('Save reports/result.md to my notes.').paths).toEqual(['reports/result.md']);
  expect(new FileDelivery('Save the notes as reports/notes.md.').paths).toEqual(['reports/notes.md']);
  expect(new FileDelivery('Save a Markdown file.').required).toBe(true);
});

it('counts unique school rows with a date and a citation to a page actually read, including quoted CSV cells', () => {
  const file = new FileDelivery('查三所学校的报名截止日期，保存对比表。', 'turn'), path = file.paths[0]!;
  const page = 'https://example.org/deadlines';
  file.record('web.search', { text: 'snippet', url: page });
  const first = `"Example, North",2026-12-16,${page}`;
  const draft = [first, first, `Unknown,未核实 2026-12-20,${page}`, 'Other,2026-12-17,https://unread.test'].join('\n');
  save(file, path, draft);
  expect(file.shortfall).toEqual({ kind: 'deadlines', expected: 3, found: 0 });
  file.record('web.read', { text: 'The dates are December 16, 2026; 2026年12月17日; and 12月19日。', url: page });
  expect(file.shortfall?.found).toBe(0); // A page-wide set of dates identifies no schools.
  file.record('web.read', { text: 'Example, North: December 16, 2026; East: 2026年12月17日; South: 12月19日。', url: page });
  expect(file.shortfall?.found).toBe(1);
  save(file, path, [first, `East,2026-12-18,${page}`, `South,12月35日,${page}`].join('\n'));
  expect(file.shortfall?.found).toBe(1); // A real citation cannot substantiate a date absent from the page.
  save(file, path, [first, `East,2026-12-17,${page}`, `South,12月19日,${page}`].join('\n'));
  expect(file.shortfall).toBeUndefined();
});

it('keeps the school/date pairs from individual statements and table rows on a shared page', () => {
  const file = new FileDelivery('查三所学校的报名截止日期，保存对比表。', 'turn');
  const path = file.paths[0]!, url = 'https://example.org/deadlines';
  file.record('web.read', { url, text: 'Alpha University application deadline: December 20, 2026. Beta University and Gamma University are partners.' });
  const row = (school: string, day: number) => `${school},2026-12-${day},${url}`;
  save(file, path, [row('Alpha', 20), row('Beta', 20), row('Gamma', 20), row('Alpha University', 20)].join('\n'));
  expect(file.shortfall).toEqual({ kind: 'deadlines', expected: 3, found: 1 });
  file.record('web.read', { url, text: '| School | Opens | Application deadline |\n|---|---|---|\n' +
    '| Beta University | December 20, 2026 | 21 Dec 2026 |\n| Gamma University | December 20, 2026 | 2026年12月22日 |' });
  expect(file.shortfall?.found).toBe(1); // Shared opening dates do not substantiate either deadline.
  save(file, path, [row('Alpha', 20), row('Beta', 22), row('Gamma', 21)].join('\n'));
  expect(file.shortfall?.found).toBe(1); // Swapping two schools' dates on the same page does not count.
  save(file, path, [row('Alpha', 20), row('Beta', 21), row('Gamma', 22)].join('\n'));
  expect(file.shortfall).toBeUndefined();
  save(file, path, `School,Deadline,Source\nBeta,unknown,${url}`);
  expect(file.savedPaths).toEqual([path]);
  expect(file.shortfall?.found).toBe(0);
});

it('recognizes three UK-format deadlines and compares their calendar dates across notations', () => {
  const file = new FileDelivery('查三所学校的截止日期，保存对比表。', 'turn');
  const schools = ['Alpha', 'Beta', 'Gamma'];
  const url = (school: string) => `https://example.org/${school}`;
  for (const school of schools) file.record('web.read', { url: url(school), text: `${school} University application deadline: 20 December 2026` });
  const writeDates = (cells: string[]) => save(file, file.paths[0]!, schools.map((school, i) => `${school},${cells[i]},${url(school)}`).join('\n'));
  writeDates(schools.map(() => '20 December 2026'));
  expect(file.shortfall).toBeUndefined();
  writeDates(['2026-12-20', '20 Dec 2026', '"December 20, 2026"']);
  expect(file.shortfall).toBeUndefined();
  writeDates(['2026年12月20日', '20 Dec 2025', '12月20日']);
  expect(file.shortfall?.found).toBe(2);
});

it('does not count a school twice across differently labelled citations or resolve an ambiguous abbreviation', () => {
  const file = new FileDelivery('查三所学校的截止日期，保存对比表。', 'turn');
  const short = 'https://example.org/a', full = 'https://example.org/b', college = 'https://example.org/c';
  file.record('web.read', { url: short, text: 'Alpha: 20 Dec 2026' });
  file.record('web.read', { url: full, text: 'Alpha University — Application deadline: 20 December 2026\n| Beta | Campus opened on 20 Dec 2026 |' });
  const row = (school: string, url: string) => `${school},2026-12-20,${url}`;
  save(file, file.paths[0]!, [row('Alpha', short), row('Alpha', full), row('Alpha University', full), row('Beta', full)].join('\n'));
  expect(file.shortfall?.found).toBe(1);
  file.record('web.read', { url: college, text: 'Alpha College: 20 Dec 2026' });
  save(file, file.paths[0]!, [row('Alpha', short), row('Alpha University', full), row('Alpha College', college)].join('\n'));
  expect(file.shortfall?.found).toBe(2);
});

it('resolves only source-declared aliases and keeps distinct full names when an acronym collides', () => {
  const file = new FileDelivery('查三所学校的截止日期，保存对比表。', 'turn');
  const first = 'https://example.org/alpha', second = 'https://example.org/andrews', short = 'https://example.org/au';
  const row = (name: string, day: number, url: string) => `${name},2026-12-${day},${url}`;
  const write = (...rows: string[]) => save(file, file.paths[0]!, rows.join('\n'));
  file.record('web.read', { url: short, text: 'AU: 20 December 2026' });
  file.record('web.read', { url: first, text: 'Alpha University (AU) has opened its applications.\nAU application deadline: 20 Dec 2026.' });
  write(row('AU', 20, short), row('Alpha University', 20, short), row('Alpha University (AU)', 20, first), row('Alpha', 20, first));
  expect(file.shortfall).toEqual({ kind: 'deadlines', expected: 3, found: 1 });
  write(row('Alpha University (ZZ)', 20, first), row('ZZ', 20, first), row('Andrews University (AU)', 20, short));
  expect(file.shortfall?.found).toBe(0); // The written file cannot declare an alias.
  file.record('web.read', { url: second, text: 'Andrews University (AU): 21 December 2026' });
  write(row('AU', 20, short), row('AU', 21, second), row('Alpha University', 21, second), row('Andrews University', 20, first));
  expect(file.shortfall?.found).toBe(0);
  write(row('Alpha University (AU)', 20, first), row('Alpha University', 20, first), row('AU', 20, short),
    row('Andrews University (AU)', 21, second), row('Andrews University', 21, second));
  expect(file.shortfall?.found).toBe(2);
});

const htmlTable = (headers: string[], rows: string[][]) => '<table><tr>' + headers.map(header => `<th>${header}</th>`).join('') +
  '</tr>' + rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('') + '</table>';

function htmlReport(html: string) {
  const file = new FileDelivery('查三所学校的报名截止日期，保存对比表。', 'turn');
  const url = 'https://example.org/admissions', path = file.paths[0]!;
  const read = webToolContent({ url, contentType: 'text/html', text: html });
  file.record('web.read', read);
  const write = (names: string[], dates: string[]) => save(file, path, names.map((name, i) => `${name},${dates[i]},${url}`).join('\n'));
  return { file, read, write };
}

const schools = ['Alpha University', 'Beta University', 'Gamma University'];
const deadlines = ['2026-12-20', '2026-12-21', '2026-12-22'];
const openDays = ['2026-12-01', '2026-12-02', '2026-12-03'];
const tableSections = (head: string, rows: string[][]) => `<table><thead>${head}</thead><tbody>` +
  rows.map(row => '<tr>' + row.map(cell => `<td>${cell}</td>`).join('') + '</tr>').join('') + '</tbody></table>';

it('credits only the three actual deadlines in the two-level HTML review source', () => {
  const { file, write } = htmlReport(mergedDeadlineTable);
  write(schools, openDays);
  expect(file.shortfall).toEqual({ kind: 'deadlines', expected: 3, found: 0 });
  write(schools, ['2026-12-20', '2026-12-22', '2026-12-21']);
  expect(file.shortfall?.found).toBe(1);
  write(['Alpha', 'Beta', 'Gamma'], deadlines);
  expect(file.shortfall).toBeUndefined();
  save(file, file.paths[0]!, schools.map((name, i) => `${name},${deadlines[i]},https://unread.example/admissions`).join('\n'));
  expect(file.shortfall?.found).toBe(0);
});

const reorderedHeader = '<tr><th colspan="2">Dates</th><th rowspan="2">Institution</th></tr>' +
  '<tr><th>Deadline</th><th>Open day</th></tr>';
it.each([
  { label: 'both spans with school last', head: reorderedHeader },
  { label: 'rowspan alone with school last', head: '<tr><th>Admissions</th><th>Visits</th><th rowspan="2">Institution</th></tr>' +
    '<tr><th>Deadline</th><th>Open day</th></tr>' },
  { label: 'colspan alone with school last', head: '<tr><th colspan="2">Dates</th><th>Institution</th></tr>' +
    '<tr><th>Deadline</th><th>Open day</th><th></th></tr>' },
  { label: 'three levels including a rowspan to the end of the head', head: '<tr><th colspan="2">Calendar</th><th rowspan="0">Institution</th></tr>' +
    '<tr><th rowspan="2">Deadline</th><th>Visits</th></tr><tr><th>Open day</th></tr>' },
])('uses logical columns for $label, never the physical header index', ({ head }) => {
  const { file, write } = htmlReport(tableSections(head, schools.map((name, i) => [deadlines[i]!, openDays[i]!, name])));
  write(schools, deadlines); expect(file.shortfall).toBeUndefined();
  write(schools, openDays); expect(file.shortfall?.found).toBe(0);
});

it('preserves a colspan-only group before the school and deadline, including a blank final data cell', () => {
  const head = '<tr><th colspan="2">Visits</th><th>School</th><th>Deadline</th><th>Notes</th></tr>';
  const { file, write } = htmlReport(tableSections(head, schools.map((name, i) => ['Campus', openDays[i]!, name, deadlines[i]!, ''])));
  write(schools, deadlines); expect(file.shortfall).toBeUndefined();
  write(schools, openDays); expect(file.shortfall?.found).toBe(0);
});

it('keeps a redundant span of one on the ordinary single-header path', () => {
  const html = htmlTable(['Label', 'Application deadline'], schools.map((name, i) => [name, deadlines[i]!]));
  const { file, write } = htmlReport(html.replace('<th>Label', '<th colspan="1" rowspan="1">Label'));
  write(schools, deadlines); expect(file.shortfall).toBeUndefined();
  write(schools, openDays); expect(file.shortfall?.found).toBe(0);
});

it.each([
  ['absent deadline', mergedDeadlineTable.replace('Application deadline', 'Registration opens')],
  ['unidentified school column', mergedDeadlineTable.replace('>School<', '>Listing<')],
  ['ambiguous duplicate deadlines', mergedDeadlineTable.replace('Open day', 'Deadline')],
  ['ambiguous duplicate school columns', mergedDeadlineTable.replace('Open day', 'Institution')],
  ['a deadline group covering two leaf columns', tableSections('<tr><th>School</th><th colspan="2">Deadline</th></tr>',
    schools.map((name, i) => [name, openDays[i]!, deadlines[i]!]))],
  ['header overhang into data', mergedDeadlineTable.replace('rowspan="2"', 'rowspan="3"')],
  ['header collision', mergedDeadlineTable.replace('<th colspan="2">Dates</th>', '<th>Dates</th><th rowspan="2">Visits</th>')
    .replace('<th>Open day</th>', '<th colspan="2">Open day</th>')],
  ['invalid colspan', mergedDeadlineTable.replace('colspan="2"', 'colspan="-2"')],
  ['invalid rowspan', mergedDeadlineTable.replace('rowspan="2"', 'rowspan="2x"')],
  ['excessive width', mergedDeadlineTable.replace('colspan="2"', 'colspan="1000000000"')],
  ['unoccupied header column', mergedDeadlineTable.replace('<th>Open day</th>', '')],
  ['body merge', mergedDeadlineTable.replace('<td>Alpha University', '<td rowspan="2">Alpha University')],
  ['explicit body header associations', mergedDeadlineTable.replace('<td>1 December', '<td headers="deadline">1 December')],
])('keeps the readable source but does not guess columns for %s', (_label, html) => {
  const { file, read, write } = htmlReport(html);
  expect(read.text).toContain('Gamma University');
  write(schools, openDays); expect(file.shortfall?.found).toBe(0);
  write(schools, deadlines); expect(file.shortfall?.found).toBe(0);
});

it('does not fill a missing deadline from the open day or from a different school', () => {
  const { file, write } = htmlReport(mergedDeadlineTable.replace('22 December 2026', 'Not yet announced'));
  write(schools, deadlines); expect(file.shortfall?.found).toBe(2);
  write(schools, [openDays[0]!, deadlines[0]!, openDays[2]!]); expect(file.shortfall?.found).toBe(0);
});

it('keeps nested tables and literal table markers inside an unmappable merged table out of the evidence', () => {
  const inner = htmlTable(['School', 'Deadline'], schools.map((name, i) => [name, openDays[i]!]));
  const code = '~~~\nColumns: School\tDeadline\n' + schools.map((name, i) => `${name}\t${deadlines[i]}`).join('\n');
  const { file, read, write } = htmlReport(mergedDeadlineTable.replace('Alpha University', `<pre>${code}</pre>${inner}`));
  expect(read.text).toContain(code);
  write(schools, deadlines); expect(file.shortfall?.found).toBe(0);
  write(schools, openDays); expect(file.shortfall?.found).toBe(0);
});

it('keeps school, date and table together across ordinary and differently merged headers in either order', () => {
  const alpha = tableSections('<tr><th rowspan="2">School</th><th colspan="2">Dates</th></tr>' +
    '<tr><th>Open day</th><th>Deadline</th></tr>', [[schools[0]!, openDays[0]!, deadlines[0]!]]);
  const beta = tableSections(reorderedHeader, [[deadlines[1]!, openDays[1]!, schools[1]!]]);
  const gamma = htmlTable(['Name', 'Open day'], [[schools[2]!, deadlines[2]!]]);
  for (const html of [alpha + beta + gamma, gamma + beta + alpha]) {
    const { file, write } = htmlReport(html);
    write(schools, deadlines); expect(file.shortfall?.found).toBe(2);
    write(schools, [deadlines[1]!, deadlines[2]!, deadlines[0]!]); expect(file.shortfall?.found).toBe(0);
  }
});

it('does not promote physical header or body fragments from a partially read merged table', () => {
  const response = { url: 'https://example.org/admissions', contentType: 'text/html', text: mergedDeadlineTable };
  const full = webToolContent(response);
  for (const offset of [full.text.indexOf('Open day'), full.text.indexOf('Alpha University')]) {
    const file = new FileDelivery('查三所学校的截止日期，保存对比表。', 'turn');
    file.record('web.read', webToolContent(response, 'text', { offset }));
    save(file, file.paths[0]!, schools.map((name, i) => `${name},${openDays[i]},${response.url}`).join('\n'));
    expect(file.shortfall?.found).toBe(0);
  }
});

it('keeps the deadline column across real HTML row spacing, without crediting openings or swapped deadlines', () => {
  const names = ['Alpha University', 'Beta University', 'Gamma University'];
  const { file, read, write } = htmlReport(htmlTable(['School', 'Opens', 'Application deadline'],
    names.map((name, i) => [name, '1 December 2026', `${20 + i} December 2026`])));
  expect(read.text).toContain('School\tOpens\tApplication deadline\n\nAlpha University');
  write(names, names.map(() => '2026-12-01'));
  expect(file.shortfall?.found).toBe(0);
  write(names, ['2026-12-22', '2026-12-21', '2026-12-20']);
  expect(file.shortfall?.found).toBe(1);
  write(names, ['2026-12-20', '2026-12-21', '2026-12-22']);
  expect(file.shortfall).toBeUndefined();
});

it('uses each adjacent HTML table’s own header, including a table that lists only opening dates', () => {
  const names = ['Alpha University', 'Beta College', 'Gamma School'];
  const { file, write } = htmlReport(
    htmlTable(['Institution', 'Opens', 'Deadline'], [[names[0]!, '1 December 2026', '20 December 2026']]) +
    htmlTable(['Institution', 'Deadline', 'Opens'], [[names[1]!, '21 December 2026', '2 December 2026']]) +
    htmlTable(['Institution', 'Opens'], [[names[2]!, '3 December 2026']]));
  write(names, ['2026-12-01', '2026-12-02', '2026-12-03']);
  expect(file.shortfall?.found).toBe(0);
  write(names, ['2026-12-20', '2026-12-21', '2026-12-03']);
  expect(file.shortfall?.found).toBe(2);
});

it.each([
  ['Name', 'Open day', false], ['Name', 'Open day', true],
  ['Institution', 'Open day', false], ['Institution', 'Open day', true], ['Campus listing', 'Visit date', false],
  ['Name', 'Opens', true], ['Campus listing', 'Visit date', true],
] as const)('does not inherit columns for %s / %s (unrelated table first: %s)', (label, event, reversed) => {
  const names = ['Alpha University', 'Beta University', 'Gamma University'];
  const deadlines = htmlTable(['School', 'Application deadline'], [[names[0]!, '20 December 2026']]);
  const other = htmlTable([label, event], [[names[1]!, '21 December 2026'], [names[2]!, '22 December 2026']]);
  const { file, write } = htmlReport(reversed ? other + deadlines : deadlines + other);
  write(names, ['2026-12-20', '2026-12-21', '2026-12-22']);
  expect(file.shortfall).toEqual({ kind: 'deadlines', expected: 3, found: 1 });
  write(names, ['2026-12-21', '2026-12-20', '2026-12-30']);
  expect(file.shortfall?.found).toBe(0);
});

it('maps both school and deadline anew in adjacent HTML tables with a different column order', () => {
  const names = ['Alpha University', 'Beta University', 'Gamma University'];
  const { file, write } = htmlReport(htmlTable(['School', 'Opens', 'Deadline'], [[names[0]!, '1 December 2026', '20 December 2026']]) +
    htmlTable(['Application deadline', 'Open day', 'Institution'], [['21 December 2026', '2 December 2026', names[1]!],
      ['22 December 2026', '3 December 2026', names[2]!]]));
  write(names, ['2026-12-20', '2026-12-21', '2026-12-22']);
  expect(file.shortfall).toBeUndefined();
  write(names, ['2026-12-01', '2026-12-22', '2026-12-21']);
  expect(file.shortfall?.found).toBe(0);
});

it('does not turn a later excerpt missing its Open day header into a headerless deadline pair', () => {
  const url = 'https://example.org/admissions';
  const body = htmlTable(['Institution', 'Open day'], [['Beta University', '21 Dec 2026']]);
  const response = { url, contentType: 'text/html', text: body };
  const full = webToolContent(response);
  const excerpt = webToolContent(response, 'text', { offset: full.text.indexOf('Beta University') });
  const file = new FileDelivery('查三所学校的截止日期，保存对比表。', 'turn');
  file.record('web.read', full);
  file.record('web.read', excerpt);
  save(file, file.paths[0]!, `Beta University,2026-12-21,${url}`);
  expect(file.shortfall?.found).toBe(0);
});

it('resets on a new header within the same HTML table, including unknown column labels', () => {
  const { file, write } = htmlReport('<table><tr><th>School</th><th>Deadline</th></tr>' +
    '<tr><td>Alpha University</td><td>20 Dec 2026</td></tr><tr><th>Listing</th><th>Visit session</th></tr>' +
    '<tr><th scope="row">Beta University</th><td>21 Dec 2026</td></tr></table>');
  write(['Alpha University', 'Beta University'], ['2026-12-20', '2026-12-21']);
  expect(file.shortfall?.found).toBe(1);
});

it('uses linked HTML school labels, retaining campus qualifiers and ignoring dates in link destinations', () => {
  const names = ['Alpha University', 'Beta College', 'Gamma University (North Campus)'];
  const link = (label: string) => `<a href="/archive_(old)/2026-11-01">${label}</a>`;
  const { file, read, write } = htmlReport(htmlTable(['School', 'Application deadline'], [
    ...names.map((name, i) => [link(name), link(`${20 + i} Dec 2026`)]),
    [link('Delta University'), link('See details')],
    [`${link('Delta College')}(West)`, '24 Dec 2026'],
  ]));
  expect(read.text).toContain('Alpha University (https://example.org/archive_(old)/2026-11-01)');
  write(names, ['2026-12-20', '2026-12-21', '2026-12-22']);
  expect(file.shortfall).toBeUndefined();
  write(['Alpha University', 'Delta University', 'Gamma University'], ['2026-11-01', '2026-11-01', '2026-12-22']);
  expect(file.shortfall?.found).toBe(0);
  file.record('web.read', { url: read.url, text: '[Delta University](/delta) application deadline: [23 December 2026](/dates/2026-11-01)' });
  write(['[Delta University](/delta)'], ['2026-12-23']);
  expect(file.shortfall?.found).toBe(1);
  write(['Delta College(West)', 'Delta College'], ['2026-12-24', '2026-12-24']);
  expect(file.shortfall?.found).toBe(1);
});

it('keeps abbreviation periods inside school names without pairing schools and dates across sentences', () => {
  const names = ["St. John's University", 'University of St. Andrews', 'Andrews University'];
  const { file, write } = htmlReport(`<p>St. John’s University application deadline: 20 December 2026. ` +
    `University of St. Andrews: 21 Dec 2026. Andrews University: 22 December 2026.</p>` +
    `<p>St. John’s University. Application deadline: 23 December 2026. University of St. Andrews. Deadline: 24 Dec 2026.</p>`);
  write(names, ['2026-12-20', '2026-12-21', '2026-12-22']);
  expect(file.shortfall).toBeUndefined();
  write(names, ['2026-12-23', '2026-12-24', '2026-12-21']);
  expect(file.shortfall?.found).toBe(0);
  write(["John's University", 'Andrews'], ['2026-12-20', '2026-12-21']);
  expect(file.shortfall?.found).toBe(0);
});

it('rejects impossible dates, URL-only dates and model arguments, while accepting leap day', () => {
  const file = new FileDelivery('查三所学校的截止日期，保存对比表。', 'turn');
  const url = 'https://example.org/2026-12-20';
  file.record('web.read', { url, text: `Alpha: 29 February 2026; Beta: 31 Apr 2026; Gamma: [details](${url})` },
    { text: 'Gamma: 20 Dec 2026' });
  const rows = [`Alpha,2026-02-29,${url}`, `Beta,31 April 2026,${url}`, `Gamma,20 Dec 2026,${url}`];
  save(file, file.paths[0]!, rows.join('\n'));
  expect(file.shortfall?.found).toBe(0);
  file.record('web.read', { url, text: '## Alpha\nApplication deadline: 29 Feb 2028' });
  save(file, file.paths[0]!, [`Alpha,2028-02-29,${url}`, ...rows.slice(1)].join('\n'));
  expect(file.shortfall?.found).toBe(1);
});

it('counts different read pages rather than repeated links, and removes stale requirements on a change or cancellation', () => {
  const file = new FileDelivery('Read three official sources and save the report.', 'turn');
  const path = file.paths[0]!, page = 'https://example.org/a';
  file.record('web.read', { url: page, text: 'Public data' });
  save(file, path, `${page} ${page}#other https://unopened.test`);
  expect(file.shortfall).toEqual({ kind: 'sources', expected: 3, found: 1 });
  expect(file.followup('两份来源就够了')).toBe(true);
  expect(file.missing).toEqual([]);
  expect(file.shortfall?.expected).toBe(2);
  expect(file.followup('不用再引用来源')).toBe(true);
  expect(file.shortfall).toBeUndefined();
  expect(file.followup('改为保存一份会议笔记')).toBe(true);
  expect(file.guidance).not.toContain('sources');
  save(file, path, 'Meeting notes.');
  expect(file.shortfall).toBeUndefined();
  file.followup('不用保存了，只在聊天里回答。');
  expect(file.writeRefusal(path)).not.toBeNull();
});

it('owes no file once the work is handed to a background task, and still owes it when the handover failed', () => {
  const delivery = new FileDelivery('Look into the synthetic options and save a report.', 'run');
  expect(delivery.required).toBe(true);
  delivery.record('task.background', { ok: false, error: { code: 'tool.failed' } });
  expect(delivery.missing).toHaveLength(1);
  delivery.record('task.background', { started: true, taskId: 'a' });
  expect(delivery.required).toBe(false); expect(delivery.missing).toEqual([]); expect(delivery.guidance).toBe('');
});
