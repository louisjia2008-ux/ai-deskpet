import { createHash, randomUUID } from 'node:crypto';
import { parseArtifactCsv } from '../../shared/artifact-csv';
import { timerNumber } from '../domain/direct-tool-command';
import { BACKGROUND_TASK_TOOL } from '../tools/background-task-tools';
import { chatMcpTool } from '../tools/chat-mcp-tools';
import { SchoolDeadlineEvidence } from './school-deadline-evidence';

/** The owner determines the file goal. Host reads and write receipts supply
 * evidence for completion; their contents cannot grant permission. */
const WRITE_INTENT = /写(?:成|入|到)|保存(?:为|到)?|输出(?:为|到)|合并(?:成|到|为)|生成|更新|\b(?:write|save|export|create|produce|generate|update|edit)\b/giu;
const CANCEL_WRITE = /(?:不要|不需要|不想|不用|不必|无需|用不着|别|停止|取消)[^，,。；;]{0,20}(?:写|存|导出|文件|报告|任务)|(?:暂?不)(?:保存|写文件|导出)|(?:只在聊天里|只在这里|只用文字)(?:回答|回复|告诉我|发给我)|\b(?:do not|don't|no need to|stop|cancel|skip)\b[^.,;]{0,24}\b(?:writ\w*|sav\w*|export\w*|file|report|task)\b|\b(?:just|only) (?:answer|reply) (?:here|in chat)\b/iu;
const EXPLANATORY = /如何|怎么|怎样|解释|说明|示例|例如|举例|提示词|引用|这段|步骤|\b(?:explain|describe|how|example|quote\w*|prompt|instruction|said|says|whether|what|if)\b/iu;
const QUESTION = /^\s*(?:如何|怎么|怎样|请问|请教我|(?:explain\s+)?(?:how|whether|what|if)\b)/iu;
const QUOTED = /`[^`]*`|"[^"]*"|(?<![\p{L}\p{N}])'[^']*'|“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』/gu;
// Match an output at the beginning of the target phrase, never an arbitrary
// filename later in "write a summary of input.md here". Only writable types.
const PATH = /^[\s`"']*((?:[\p{L}\p{N}_][\p{L}\p{N}_.-]*\/)*[\p{L}\p{N}_][\p{L}\p{N}_.-]*\.(?:md|txt|csv|json))(?=$|[\s`"'，。；、,;:：)）!?！？]|\.(?=$|[\s`"'，。；、,;:：)）!?！？]))/iu;

const canonicalPath = (value: string): string | null => {
  const path = value.replace(/^\.\//u, '');
  if (!path || path.startsWith('/') || path.includes('\\') || path.includes('\0') || path.split('/').some(part => part === '.' || part === '..' || !part)) return null;
  return path;
};

export const requestedFilePaths = (text: string): string[] => {
  if (CANCEL_WRITE.test(text.replace(QUOTED, ' '))) return [];
  const quotes = [...text.matchAll(QUOTED)].map(match => ({ start: match.index!, end: match.index! + match[0].length }));
  const result = new Set<string>();
  for (const part of text.matchAll(/[^\n。；;!?！？]+/gu)) {
    const clause = part[0];
    if (QUESTION.test(clause)) continue;
    for (const intent of clause.matchAll(WRITE_INTENT)) {
      const position = part.index! + intent.index!;
      if (quotes.some(quote => position >= quote.start && position < quote.end)) continue;
      // An explanatory clause does not veto a separate imperative. Keep the
      // guard local to the current command, not the whole owner's request.
      const prefix = clause.slice(0, intent.index).split(/[,，]|\b(?:and|then|but)\b|并(?:且)?|然后|但是/iu).at(-1)!;
      if (EXPLANATORY.test(prefix)) continue;
      let target = clause.slice(intent.index! + intent[0].length).trimStart();
      if (/^[a-z]/iu.test(intent[0])) {
        target = target.replace(/^(?:(?:the|a|an)\s+)?file\s+/iu, '');
        if (!PATH.test(target)) {
          const position = /^(?:(?:the|a|an)\s+)?(?:report|summary|notes?|draft|document|output|results?|data|list|plan|analysis|text|content|table|it|this|that)\s+(?:to|as|into)\s+(?=[`"']?[\p{L}\p{N}_])/iu.exec(target);
          if (!position) continue;
          target = target.slice(position[0].length);
        }
      } else target = target.replace(/^(?:一(?:份|个|篇))?(?:中文|英文)?(?:研究)?(?:报告|笔记|文件|草稿)?\s*/u, '');
      for (let count = 0; count < 5; count += 1) {
        const match = PATH.exec(target);
        if (!match) break;
        const path = canonicalPath(match[1]!);
        if (path) result.add(path);
        const remaining = target.slice(match[0].length).replace(/^[`"']/u, '');
        const separator = /^\s*(?:and\b|和|、|,|，|&)\s*/iu.exec(remaining);
        if (!separator) break;
        target = remaining.slice(separator[0].length);
      }
    }
  }
  return result.size <= 4 ? [...result] : [];
};

function unnamedOutput(text: string): 'csv' | 'md' | 'txt' | 'json' | null {
  const plain = text.replace(QUOTED, ' ');
  if (CANCEL_WRITE.test(plain) || QUESTION.test(plain) || /假设|如果|举例|示例|例如|如何|怎样|怎么|翻译|是否|已经保存|保存(?:过|了)|只(?:在|要|用).*(?:聊天|文字)|\b(?:example|explain|if|translate|saved|exported|without)\b/iu.test(plain)
    || /[\\/]|[\w\p{Script=Han}]\.[a-z]{1,8}\b|Obsidian|知识库|笔记库|日记|提醒|到桌面|PDF|Excel|Word|图片|音频|视频|压缩包|\b(?:vault|desktop|image|video|pdf|excel|word)\b/iu.test(text.replace(/https?:\/\/[^\s，。；<>]+/giu, ' '))) return null;
  if (/\b(?:to|into|in)\s+(?:(?:my|the|our)\s+)?(?:notes|notebook)\b|(?:存到|存进|保存到|保存进|写入)(?:我的|这套)?笔记(?:里|中|$)/iu.test(plain)) return null;
  const save = /保存|存下来|存一下|存成|存到文件|另存|导出|(?:做成|生成).{0,16}文件|\b(?:save|export|create (?:a |an )?(?:markdown |csv |text |json )?file)\b/iu;
  const clauses = plain.split(/[,，;；。]|\b(?:and|then|but)\b|并(?:且)?|然后/iu);
  if (!clauses.some(clause => save.test(clause) && !EXPLANATORY.test(clause) && !/方法|流程|意思|(?:他|她|老师)说|想了解/u.test(clause))) return null;
  if (/对比表|表格|一张表|清单表|\b(?:table|csv)\b/iu.test(plain)) return 'csv';
  if (/\bjson\b/iu.test(plain)) return 'json';
  if (/纯文本|\b(?:txt|plain text)\b/iu.test(plain)) return 'txt';
  return /文件|笔记|草稿|报告|总结|文档|Markdown|\b(?:file|report|notes?|document|draft)\b/iu.test(plain) ? 'md' : null;
}

interface Coverage { kind: 'deadlines' | 'sources'; expected: number; found: number }
const countWords = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
function coverageTarget(text: string, previous?: Coverage['kind']): Omit<Coverage, 'found'> | null {
  const count = `(?<![a-z\\d])([1-9]\\d{0,5}|[一二两三四五六七八九十]{1,3}|${countWords.join('|')})`;
  const schools = /截止|报名时间|deadline/iu.test(text) || previous === 'deadlines'
    ? new RegExp(`${count}\\s*(?:所(?:学校|大学|高校|院校)|schools|universities)`, 'iu').exec(text) : null;
  const sources = new RegExp(`${count}\\s*(?:篇|份|个|条)?\\s*(?:不同的?|distinct )?(?:官方|独立|原始|primary |official )?(?:来源|资料|sources?)`, 'iu').exec(text);
  const raw = (schools ?? sources)?.[1]?.toLowerCase() ?? '';
  const expected = countWords.indexOf(raw) + 1 || timerNumber(raw);
  return expected >= 1 ? { kind: schools ? 'deadlines' : 'sources', expected } : null;
}

function citedPages(body: string, opened: Set<string>): string[] {
  return [...body.matchAll(/https?:\/\/[^\s<>[\]()|,"，。；]+/giu)]
    .map(match => match[0].replace(/[.;:]+$/u, '').split('#')[0]!).filter(url => opened.has(url));
}

export class FileDelivery {
  #paths: string[];
  #implicit: string | null = null;
  #restricted = false;
  #cancelled = false;
  #target: Omit<Coverage, 'found'> | null;
  readonly #sources: Set<string>;
  readonly #deadlines = new SchoolDeadlineEvidence();
  readonly #bodies = new Map<string, string>();
  readonly #written = new Set<string>();
  webFailures = 0;
  sourcesRead = 0;

  constructor(request: string, private readonly id: string = randomUUID(), fixedPath?: string, priorSources: readonly string[] = []) {
    this.#sources = new Set(priorSources.map(url => url.split('#')[0]!));
    this.#target = coverageTarget(request.replace(QUOTED, ' '));
    this.#cancelled = !fixedPath && CANCEL_WRITE.test(request.replace(QUOTED, ' '));
    this.#paths = fixedPath ? [fixedPath] : this.#requested(request);
  }
  #requested(text: string): string[] {
    const paths = requestedFilePaths(text);
    if (paths.length) { this.#implicit = null; return paths; }
    const extension = unnamedOutput(text);
    if (!extension) return [];
    this.#implicit = extension;
    return [`reports/${extension === 'csv' ? 'comparison' : 'result'}-${this.id}.${extension}`];
  }
  get guidance(): string {
    const path = this.#implicit ? `Save the requested file in the workspace at ${this.#paths[0]}. ` : '';
    if (!this.required || !this.#target) return path;
    return path + (this.#target.kind === 'deadlines'
      ? `Include ${this.#target.expected} schools in a CSV or Markdown table, one per row: school first, deadline second, then a source URL. Read the statement or table row that links each named school to its deadline, including on a resumed task. Use the source's school name. Mark unknown dates explicitly.`
      : `Cite ${this.#target.expected} distinct sources actually opened in the saved file. Identify any missing evidence.`);
  }
  get shortfall(): Coverage | undefined {
    if (!this.#target || this.missing.length || !this.required) return undefined;
    const hits = new Set<string>();
    for (const path of this.#paths) {
      const body = this.#bodies.get(path) ?? '';
      if (this.#target.kind === 'sources') {
        for (const url of citedPages(body, this.#sources)) hits.add(url);
      } else {
        let rows: string[][];
        try { rows = path.toLowerCase().endsWith('.csv') ? parseArtifactCsv(body).rows :
          body.split('\n').filter(line => line.includes('|')).map(line => line.trim().replace(/^\||\|$/gu, '').split('|')); }
        catch { continue; }
        // A headerless first row may cite a URL such as /application-deadlines.
        const first = rows[0];
        const deadlineIndex = first && !first.some(cell => /https?:\/\//iu.test(cell))
          ? first.findIndex(cell => /截止|deadline|closing date/iu.test(cell)) : -1;
        for (const row of rows) {
          const school = row[0]?.trim(), dateCell = row[deadlineIndex > 0 ? deadlineIndex : 1];
          if (!school || /^\d+$/u.test(school) || !dateCell || /待核|未核实|未查到|待定|未知|不确定|unverified|unknown|\bTBD\b/iu.test(row.join(' '))) continue;
          const supported = this.#deadlines.supportedSchool(school, dateCell, citedPages(row.join(' '), this.#sources));
          if (supported) hits.add(supported);
        }
      }
    }
    return hits.size < this.#target.expected ? { ...this.#target, found: hits.size } : undefined;
  }
  get paths(): string[] { return [...this.#paths]; }
  get missing(): string[] { return this.#paths.filter(path => !this.#written.has(path)); }
  get savedPaths(): string[] { return this.#paths.filter(path => this.#written.has(path)); }
  get required(): boolean { return this.#paths.length > 0; }

  writeRefusal(path: unknown): string | null {
    if (this.#cancelled) return 'The owner cancelled file delivery. Do not write a file.';
    if ((this.#restricted || this.#implicit) && typeof path === 'string' && !this.#paths.includes(canonicalPath(path) ?? ''))
      return `The current output path is ${this.#paths.join(', ')}. The other write was not executed.`;
    return null;
  }

  followup(text: string): boolean {
    const plain = text.replace(QUOTED, ' ');
    const cancelled = CANCEL_WRITE.test(plain) || this.required && /^(?:算了|取消|不用了|never mind|cancel it)[。.!！]?$/iu.test(plain.trim());
    const replacement = cancelled ? text.match(/(?:改为|改成|instead[, ]+)\s*((?:保存|导出|写成|save|write|export).*)/iu)?.[1] : undefined;
    const next = cancelled && !replacement ? [] : this.#requested(replacement ?? text);
    const target = coverageTarget(replacement ?? plain, this.#target?.kind);
    const dropQuota = /(?:不用|不必|无需|不再)(?:再|查|核对|核实|列出|引用|提供|要求|\s)*(?:来源|资料|截止日期)|\b(?:no need (?:for|to cite)|skip) (?:sources|citations|deadlines)\b/iu.test(plain);
    if (!next.length && !cancelled) {
      if (!this.required || !target && !dropQuota) return false;
      // Re-evaluate an existing write when only the quota changes.
      this.#target = dropQuota ? null : target;
      return true;
    }
    const justRenamed = /(?:文件名|路径|filename|file name|path)/iu.test(plain);
    if (!justRenamed && (cancelled || dropQuota || /改为|改成|换成|instead/iu.test(plain) || next.some(path => !this.#paths.includes(path)))) this.#target = null;
    this.#paths = next;
    this.#cancelled = !next.length;
    this.#restricted = !!next.length;
    if (!next.length) { this.#implicit = null; this.#target = null; }
    if (target && this.required) this.#target = target;
    this.#written.clear();
    this.#bodies.clear();
    return true;
  }

  record(toolId: string, output: unknown, input?: unknown): void {
    if (!output || typeof output !== 'object' || Array.isArray(output)) return;
    const value = output as Record<string, unknown>;
    if (value.ok === false || value.skipped === true) return;
    // The background task writes its own report, so this turn owes no file any more.
    if (toolId === BACKGROUND_TASK_TOOL && value.started === true) { this.#paths = []; this.#implicit = null; this.#target = null; return; }
    if ((toolId === 'web.read' || (chatMcpTool(toolId)?.source && value.source))
      && typeof value.text === 'string' && value.text.trim()) {
      this.sourcesRead += 1;
      const url = toolId === 'web.read' ? value.url : (value.source as { url?: unknown })?.url;
      if (typeof url === 'string') {
        const page = url.split('#')[0]!;
        this.#sources.add(page);
        this.#deadlines.record(page, value.text, value.truncated === true);
      }
    }
    if (toolId !== 'workspace.write' || value.written !== true || typeof value.path !== 'string'
      || typeof value.bytes !== 'number' || value.bytes <= 0 || typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(value.sha256)) return;
    const path = canonicalPath(value.path);
    if (!path) return;
    this.#written.add(path);
    this.#bodies.delete(path);
    if (this.#paths.includes(path) && input && typeof input === 'object' && 'content' in input && typeof input.content === 'string'
      && createHash('sha256').update(input.content).digest('hex') === value.sha256) {
      this.#bodies.set(path, input.content);
    }
  }
}
