import { proactiveMode } from './automation';
import type { ProactivePolicy } from './automation';

export const careFrequencies = {
  rare: { cooldownMinutes: 240, dailyLimit: 1 },
  normal: { cooldownMinutes: 120, dailyLimit: 2 },
  often: { cooldownMinutes: 120, dailyLimit: 3 },
} as const;
export type CareFrequency = keyof typeof careFrequencies;
export interface CareFrequencyCommand { kind: 'care-frequency'; frequency: CareFrequency | null }

export function parseCareFrequencyCommand(raw: string): CareFrequencyCommand | null {
  const text = raw.normalize('NFKC').trim();
  if (!text || text.length > 80 || /[\r\n]/u.test(text)) return null;
  const command = /^\/care-frequency(?: +(rare|normal|often))?$/iu.exec(text);
  if (command) return { kind: 'care-frequency', frequency: (command[1]?.toLowerCase() ?? null) as CareFrequency | null };
  if (/^(?:(?:查看|查询)(?:当前|现在的)?|(?:当前|现在的)?)(?:陪伴|主动关心|主动问候)频率(?:是多少|是什么|怎么样)?[?。]?$/u.test(text)) return { kind: 'care-frequency', frequency: null };
  if (/^(?:what (?:is|are) my check-in (?:frequency|settings)|how often (?:do|will) you check in(?: on me)?)\??$/iu.test(text)) return { kind: 'care-frequency', frequency: null };
  const english = /^(?:please )?(?:check in(?: on me)? (less|more) often|(?:set|restore) (?:my )?check-in frequency to (normal))[.!]?$/iu.exec(text);
  if (english) return { kind: 'care-frequency', frequency: english[2] ? 'normal' : english[1]!.toLowerCase() === 'less' ? 'rare' : 'often' };
  const preset = /^(?:请)?(?:把|将)?(?:陪伴|主动关心|主动问候)频率(?:调回|调成|改回|改成|设置为|设为|恢复到|恢复为)(少|较少|正常|多|较多)(?:一点)?[。!]?$/u.exec(text)
    ?? /^(?:请)?(?:恢复|调回)(正常)(?:的)?(?:陪伴|主动关心|主动问候)频率[。!]?$/u.exec(text);
  if (preset) return { kind: 'care-frequency', frequency: preset[1] === '正常' ? 'normal' : preset[1]!.endsWith('少') ? 'rare' : 'often' };
  const casual = /^(?:请)?(?:以后)?(?:你)?(少|多)(?:一点|一些|点)?(?:主动)(?:来)?(?:找我|关心我|问候我|联系我)(?:一点|一些|点)?(?:吧|呀)?[。!]?$/u.exec(text)
    ?? /^(?:请)?(?:以后)?(?:你)?(?:主动)(?:来)?(?:找我|关心我|问候我|联系我)(少|多)(?:一点|一些|点)(?:吧|呀)?[。!]?$/u.exec(text);
  return casual ? { kind: 'care-frequency', frequency: casual[1] === '少' ? 'rare' : 'often' } : null;
}

export function describeCareFrequency(policy: ProactivePolicy, locale: 'en' | 'zh-CN'): string {
  const mode = proactiveMode(policy);
  if (locale === 'en') {
    const status = mode === 'off' ? ' Automatic check-ins are off.' : mode === 'observe' ? ' Observation only. Automatic check-ins are off.' : '';
    return `Check-ins are set to at most ${policy.dailyLimit} per day, at least ${policy.cooldownMinutes} minutes apart.${status}`;
  }
  const status = mode === 'off' ? '主动问候目前已关闭。' : mode === 'observe' ? '目前只观察，暂不发送主动问候。' : '';
  return `主动问候设为每天最多 ${policy.dailyLimit} 次，至少间隔 ${policy.cooldownMinutes} 分钟。${status}`;
}
