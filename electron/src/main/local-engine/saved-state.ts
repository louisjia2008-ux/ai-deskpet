import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

const IV = 12, TAG = 16, CHUNK = 4 * 1024 * 1024;

/** What the model has read holds the words of the conversation, so at rest it is encrypted like the profile. */
export const seal = async (from: string, to: string, key: Buffer): Promise<void> => {
  const temporary = `${to}.part`, iv = randomBytes(IV);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    await pipeline(createReadStream(from, { highWaterMark: CHUNK }), async function* (source: AsyncIterable<Buffer>) {
      yield iv;
      for await (const part of source) yield cipher.update(part);
      yield cipher.final();
      yield cipher.getAuthTag();
    }, createWriteStream(temporary, { mode: 0o600, highWaterMark: CHUNK }));
    await rename(temporary, to);
  } finally { await rm(temporary, { force: true }); }
};

/** Leaves nothing at `to` unless the whole file is exactly what was sealed. */
export const unseal = async (from: string, to: string, key: Buffer): Promise<void> => {
  const { size } = await stat(from);
  if (size <= IV + TAG) throw new Error('localEngine.stateInvalid');
  const iv = Buffer.alloc(IV), tag = Buffer.alloc(TAG);
  const file = await open(from, 'r');
  try { await file.read(iv, 0, IV, 0); await file.read(tag, 0, TAG, size - TAG); } finally { await file.close(); }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv); decipher.setAuthTag(tag);
    await pipeline(createReadStream(from, { start: IV, end: size - TAG - 1, highWaterMark: CHUNK }), decipher, createWriteStream(to, { mode: 0o600, highWaterMark: CHUNK }));
  } catch (error) { await rm(to, { force: true }); throw error; }
};

/** Keeps the newest few; the rest are only faster to read again than to keep. */
export const pruneStates = async (directory: string, keep: number): Promise<void> => {
  const files = (await readdir(directory)).filter(name => name.endsWith('.sealed'));
  const dated = await Promise.all(files.map(async name => ({ name, at: (await stat(join(directory, name))).mtimeMs })));
  await Promise.all(dated.sort((a, b) => b.at - a.at).slice(keep).map(({ name }) => rm(join(directory, name), { force: true })));
};
