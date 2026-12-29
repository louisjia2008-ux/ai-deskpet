import { expect, it, vi } from 'vitest';
import { ToolFailure } from '../runtime/tool-failure';
import { parseVideoFeed, videoState, VideoFeeds, youTubeReader } from './video-feeds';

const NOW = Date.parse('2027-01-08T12:00:00Z'), ID = 'UCKwGZZMrhNYKzucCtTPY2Nw';
const entry = (id: string, title: string, at: string, path = 'watch?v=') => `<entry><id>yt:video:${id}</id><yt:videoId>${id}</yt:videoId><title>${title}</title>
 <link rel="alternate" href="https://www.youtube.com/${path}${id}"/><published>${at}</published></entry>`;
const feed = `<?xml version="1.0"?><feed><title>PGA Tour</title><published>2006-08-01T15:57:37+00:00</published>${[
  entry('aaaaaaaaaaa', 'Best shots &amp; more', '2027-01-08T06:00:00+00:00'),
  entry('bbbbbbbbbbb', 'Short one', '2027-01-08T07:00:00+00:00', 'shorts/'),
  entry('ccccccccccc', 'Round 2 LIVE', '2027-01-04T07:00:00+00:00'),
  entry('ddddddddddd', 'Round 3 LIVE', '2027-01-04T08:00:00+00:00'),
  entry('eeeeeeeeeee', 'Old recap', '2027-01-03T07:00:00+00:00'),
  entry('bad id', 'Broken', '2027-01-08T07:00:00+00:00')].join('')}</feed>`;
const page = (line: string) => `x"videoPrimaryInfoRenderer":{"title":{},"dateText":{"simpleText":"${line}"}}`;
const pages: Record<string, string> = { aaaaaaaaaaa: page('Jan 8, 2027'), ccccccccccc: page('Started streaming 2 hours ago'), ddddddddddd: page('Scheduled for Jan 9, 2027') };
const reader = (extra: (url: string) => string | undefined = () => undefined) => vi.fn(async (url: string) => {
  const text = extra(url) ?? (url.includes('/feeds/') ? feed : pages[url.slice(-11)]);
  if (text === undefined) throw new ToolFailure('tool.network', 'tool.network', 'web.pageNotFound');
  return text;
});
const signal = new AbortController().signal;

it('reads a feed as plain facts and skips what does not look like a video', () => {
  const { name, entries } = parseVideoFeed(feed);
  expect(name).toBe('PGA Tour');
  expect(entries.map(item => [item.id, item.short])).toEqual([['aaaaaaaaaaa', false], ['bbbbbbbbbbb', true], ['ccccccccccc', false], ['ddddddddddd', false], ['eeeeeeeeeee', false]]);
  expect(entries[0]!.title).toBe('Best shots & more');
});

it('tells live, scheduled, finished and ordinary videos apart by the line YouTube shows', () => {
  expect(videoState(page('Started streaming on Dec 16, 2026'))).toEqual({ kind: 'live now' });
  expect(videoState(page('Scheduled for Jan 9, 2027'))).toEqual({ kind: 'upcoming', when: 'Scheduled for Jan 9, 2027' });
  expect(videoState(page('Streamed live on Dec 21, 2026'))).toEqual({ kind: 'finished stream' });
  expect(videoState(page('Dec 28, 2026'))).toEqual({ kind: 'video' });
  expect(videoState('something else')).toBeNull();
});

it('lists what is new, and a stream announced days ago that is live now, live first and shorts last', async () => {
  const web = reader();
  const result = await new VideoFeeds(web, () => NOW).latest({ channels: ['@PGATOUR'], hours: 24, liveOnly: false }, signal) as { channels: { videos: { url: string; kind: string }[] }[] };
  expect(result.channels[0]!.videos.map(item => [item.url, item.kind])).toEqual([['https://youtu.be/ccccccccccc', 'live now'], ['https://youtu.be/aaaaaaaaaaa', 'video'], ['https://youtu.be/ddddddddddd', 'upcoming'], ['https://youtu.be/bbbbbbbbbbb', 'short']]);
  // A well-known channel needs no page of its own, and an old recap is not opened.
  expect(web.mock.calls.map(call => call[0])).not.toContain('https://www.youtube.com/@pgatour');
  expect(web.mock.calls.some(call => call[0].includes('eeeeeeeeeee'))).toBe(false);
  const live = await new VideoFeeds(web, () => NOW).latest({ channels: [ID], hours: 24, liveOnly: true }, signal) as typeof result;
  expect(live.channels[0]!.videos.map(item => item.kind)).toEqual(['live now', 'upcoming']);
});

it('finds another channel by its page once, and says plainly when there is none', async () => {
  const web = reader(url => url.endsWith('/@SomeClub') ? `<link rel="canonical" href="https://www.youtube.com/channel/${ID}">` : undefined);
  const feeds = new VideoFeeds(web, () => NOW);
  await feeds.latest({ channels: ['https://www.youtube.com/@SomeClub'], hours: 24, liveOnly: false }, signal);
  await feeds.latest({ channels: ['someclub'], hours: 24, liveOnly: false }, signal);
  expect(web.mock.calls.filter(call => call[0].includes('/@'))).toHaveLength(1);
  const missing = await feeds.latest({ channels: ['@nobody', 'https://evil.test/x'], hours: 24, liveOnly: false }, signal) as { channels: { problem?: string }[] };
  expect(missing.channels.every(item => item.problem?.startsWith('No such channel'))).toBe(true);
  expect(web.mock.calls.every(call => call[0].startsWith('https://www.youtube.com/'))).toBe(true);
});

it('does not call something live, or a day empty, when YouTube did not answer', async () => {
  const down = vi.fn(async (): Promise<never> => { throw new ToolFailure('tool.network'); });
  expect(JSON.stringify(await new VideoFeeds(down, () => NOW).latest({ channels: ['@PGATOUR'], hours: 24, liveOnly: false }, signal))).toContain('did not answer');
  const half = reader(url => url.includes('watch') ? '<html></html>' : undefined);
  const result = JSON.stringify(await new VideoFeeds(half, () => NOW).latest({ channels: ['@PGATOUR'], hours: 24, liveOnly: true }, signal));
  expect(result).toContain('could not be checked'); expect(result).not.toContain('live now');
});

it('reads YouTube only, without cookies and within a size', async () => {
  const answer = (url: string, body: string, status = 200) => ({ ok: status === 200, status, url, body: new Response(body).body });
  const fetch = vi.fn(async (url: string) => answer(url, 'page'));
  await expect(youTubeReader(fetch)('https://www.youtube.com/watch?v=a', signal)).resolves.toBe('page');
  expect(fetch.mock.calls[0]![1 as 0]).toMatchObject({ credentials: 'omit' });
  await expect(youTubeReader(async () => answer('https://consent.example/', 'page'))('https://www.youtube.com/', signal)).rejects.toThrow();
  await expect(youTubeReader(async url => answer(url, 'gone', 404))('https://www.youtube.com/@x', signal)).rejects.toMatchObject({ detail: 'web.pageNotFound' });
  await expect(youTubeReader(async url => answer(url, 'x'.repeat(4 * 1024 * 1024 + 1)))('https://www.youtube.com/', signal)).rejects.toMatchObject({ detail: 'web.responseTooLarge' });
});
