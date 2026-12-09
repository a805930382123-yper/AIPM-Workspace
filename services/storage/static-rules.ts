import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

const rules = new Map<string, { stamp: string; text: Promise<string> }>();

export async function readStaticRule(filename: string): Promise<string> {
  const key = path.resolve(filename);
  const { mtimeNs, ctimeNs, size, ino } = await stat(key, { bigint: true });
  const stamp = [mtimeNs, ctimeNs, size, ino].join(':');
  const cached = rules.get(key);
  if (cached?.stamp === stamp) return cached.text;
  const text = readFile(key, 'utf8');
  rules.set(key, { stamp, text });
  try {
    return await text;
  } catch (error) {
    if (rules.get(key)?.text === text) rules.delete(key);
    throw error;
  }
}
