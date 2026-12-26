/** Codes of 6 digits are quick to say and type. Rooms are short-lived, so a million of them is enough. */
export const validRoom = (code: string): boolean => /^\d{6}$/.test(code);
const FRIEND_CODE = 24;
/** Friends meet in a room of their own whose code nobody ever types, so it can be long enough not to be guessed. */
export const validFriendCode = (code: string): boolean => /^[a-z0-9]{24}$/.test(code);

/** `limit` is the largest multiple of the alphabet's size that fits a byte: values above it would favour the first letters. */
function draw(letters: string, limit: number, length: number): string {
  let out = '';
  while (out.length < length) for (const b of crypto.getRandomValues(new Uint8Array(length))) if (b < limit && out.length < length) out += letters[b % letters.length]!;
  return out;
}
export const randomRoom = (): string => draw('0123456789', 250, 6);
export const randomCode = (length = FRIEND_CODE): string => draw('abcdefghjkmnpqrstuvwxyz23456789', 248, length);

/** The room meant by something typed or pasted: a code with or without gaps, a link, or a message holding either. */
export function findRoom(text: string): string | null {
  const link = /room=([^&\s]*)/.exec(text)?.[1];
  const bare = (link ?? text).replace(/[\s-]/g, '');
  if (validRoom(bare)) return bare;
  return link === undefined ? /(?:^|\D)(\d{6})(?!\d)/.exec(text)?.[1] ?? null : null;
}
/** With gaps, so that screen readers say the digits one by one. */
export const spaced = (code: string): string => [...code].join(' ');
