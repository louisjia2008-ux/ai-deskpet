/** The listener refuses anything longer, and anything with a line break. */
const LIMIT = 480;

/** Lines of an app-written message as the single printable line that WeChat delivery accepts. */
export const wechatLine = (text: string): string => {
  const line = text.split(/\r?\n/u).map(part => part.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').replace(/\p{Zs}+/gu, ' ').trim()).filter(Boolean).join(' ｜ ');
  return [...line].length > LIMIT ? `${[...line].slice(0, LIMIT - 1).join('').trimEnd()}…` : line;
};
