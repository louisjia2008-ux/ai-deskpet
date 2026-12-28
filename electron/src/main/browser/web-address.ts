import { isIP } from 'node:net';
import { isPrivateAddress } from '../tools/web-reader';

const localName = (host: string): boolean => host === 'localhost' || /\.(?:localhost|local|internal|home|lan)$/u.test(host) || !host.includes('.') && isIP(host) === 0;
/** An encrypted address on the public web, judged by its name alone. */
export const publicWebUrl = (value: string): boolean => {
  try {
    const url = new URL(value), host = url.hostname.replace(/^\[|\]$/gu, '').toLowerCase();
    return ['https:', 'wss:'].includes(url.protocol) && !localName(host) && (isIP(host) === 0 || !isPrivateAddress(host));
  } catch { return false; }
};
