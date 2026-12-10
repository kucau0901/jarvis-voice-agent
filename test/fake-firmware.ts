/**
 * A file laid out as an ESP-IDF build of the wall panel's firmware is, with
 * made-up bytes: a different `version` is a different build, its id the
 * SHA-256 of that name. The rest is for a file that is not one.
 */
export async function build(o: { version?: string; project?: string; chip?: number; says?: number; hashed?: number; size?: number } = {}): Promise<Uint8Array<ArrayBuffer>> {
  const version = o.version ?? "v1.2.0";
  const b = new Uint8Array(o.size ?? 5_000);
  let x = [...version].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
  for (let i = 0; i < b.length; i++) b[i] = (x = (Math.imul(x, 1_664_525) + 1_013_904_223) >>> 0) >>> 24;
  const ascii = (s: string) => new TextEncoder().encode(s);
  const at = new DataView(b.buffer);
  b[0] = 0xe9;
  at.setUint16(0x0c, o.chip ?? 0x12, true);
  b[0x17] = o.hashed ?? 1;
  at.setUint32(0x20, o.says ?? 0xabcd5432, true);
  for (const [from, text] of [[0x30, version], [0x50, o.project ?? "jarvis_panel"]] as const) {
    b.fill(0, from, from + 32);
    b.set(ascii(text), from);
  }
  b.set(new Uint8Array(await crypto.subtle.digest("SHA-256", ascii(version))), 0xb0);
  b.set(new Uint8Array(await crypto.subtle.digest("SHA-256", b.subarray(0, -32))), b.length - 32);
  return b;
}
