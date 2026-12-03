import bs58 from 'bs58';
import { createHash } from 'node:crypto';
export interface Descriptor {
  name: string;
  discriminator: number[];
  accounts: any[];
  args: any[];
}
export interface ProgramSpec {
  address: string;
  name: string;
  category: 'dex' | 'bridge';
  mode?: string;
  source: string;
  instructions: Descriptor[];
  types: any[];
}
class Reader {
  pos = 0;
  constructor(
    public bytes: Uint8Array,
    public types: any[],
    private strict = false,
  ) {}
  take(n: number) {
    if (!Number.isSafeInteger(n) || n < 0 || n > 1_000_000 || this.pos + n > this.bytes.length)
      throw new Error('Truncated instruction');
    const b = this.bytes.slice(this.pos, this.pos + n);
    this.pos += n;
    return b;
  }
  uint(n: number) {
    return [...this.take(n)].reverse().reduce((a, b) => (a << 8n) + BigInt(b), 0n);
  }
  flag() {
    const n = this.uint(1);
    if (this.strict && n > 1n) throw new Error('Invalid Borsh flag');
    return n !== 0n;
  }
  read(t: any): any {
    if (!t) throw new Error('Missing IDL type');
    if (typeof t === 'string') {
      if (t === 'pubkey' || t === 'publicKey') return bs58.encode(this.take(32));
      if (t === 'bool') return this.flag();
      if (t === 'string') return new TextDecoder().decode(this.take(Number(this.uint(4))));
      if (t === 'bytes') return Array.from(this.take(Number(this.uint(4))));
      if (/^u(8|16|32|64|128|256)$/.test(t)) return this.uint(Number(t.slice(1)) / 8).toString();
      if (/^i(8|16|32|64|128|256)$/.test(t)) {
        const bits = BigInt(t.slice(1)),
          v = this.uint(Number(bits) / 8);
        return (v & (1n << (bits - 1n)) ? v - (1n << bits) : v).toString();
      }
      throw new Error(`Unsupported IDL type ${t}`);
    }
    if (t.option !== undefined) return this.flag() ? this.read(t.option) : null;
    if (t.array) {
      const n = Number(t.array[1]);
      if (n > 1024) throw new Error('Array too large');
      return Array.from({ length: n }, () => this.read(t.array[0]));
    }
    if (t.vec) {
      const n = Number(this.uint(4));
      if (n > 1024) throw new Error('Vector too large');
      return Array.from({ length: n }, () => this.read(t.vec));
    }
    if (t.defined) {
      const name = typeof t.defined === 'string' ? t.defined : t.defined.name;
      const def = this.types.find((x) => x.name === name);
      if (!def) throw new Error(`Missing IDL ${name}`);
      return this.read(def.type);
    }
    if (t.kind === 'struct')
      return (t.fields ?? []).every((f: any) => f.name !== undefined)
        ? Object.fromEntries((t.fields ?? []).map((f: any) => [f.name, this.read(f.type)]))
        : (t.fields ?? []).map((f: any) => this.read(f));
    if (t.kind === 'enum') {
      const v = t.variants[Number(this.uint(1))];
      if (!v) throw new Error('Unknown enum');
      return { variant: v.name, fields: (v.fields ?? []).map((f: any) => this.read(f.type ?? f)) };
    }
    throw new Error('Unsupported IDL layout');
  }
}
// Unlike best-effort inspection, evidence checks require a complete Borsh record.
export function exactFields(bytes: Uint8Array, types: any[], fields: any[]) {
  const reader = new Reader(bytes, types, true);
  const args = reader.read({ kind: 'struct', fields });
  if (reader.pos !== bytes.length) throw new Error('Trailing instruction bytes');
  return args;
}
const eventTag = [228, 69, 165, 46, 81, 203, 154, 29];
export const isAnchorEvent = (bytes: Uint8Array) => eventTag.every((v, i) => bytes[i] === v);
export function decodeInstruction(spec: ProgramSpec, data: string, accounts: string[]) {
  const bytes = bs58.decode(data);
  const ix = spec.instructions.find((x) => x.discriminator.every((v, i) => bytes[i] === v));
  if (!ix) {
    // Anchor emit_cpi! carries its event discriminator after the 8-byte dispatch tag.
    if (isAnchorEvent(bytes))
      for (const type of spec.types.filter((t) => t.name.endsWith('Event'))) {
        const discriminator = createHash('sha256')
          .update('event:' + type.name)
          .digest()
          .subarray(0, 8);
        if ([...discriminator].every((v, i) => bytes[8 + i] === v)) {
          const r = new Reader(bytes, spec.types);
          r.pos = 16;
          const args: Record<string, unknown> = {};
          let error: string | undefined;
          try {
            for (const f of type.type.fields ?? []) args[f.name] = r.read(f.type);
          } catch (e) {
            error = (e as Error).message;
          }
          return { name: type.name, args, accounts: {}, error };
        }
      }
    return null;
  }
  const r = new Reader(bytes, spec.types);
  r.pos = ix.discriminator.length;
  let error: string | undefined;
  const args: Record<string, unknown> = {};
  try {
    for (const arg of ix.args) args[arg.name] = r.read(arg.type);
  } catch (e) {
    error = (e as Error).message;
  }
  const flatten = (xs: any[]): any[] => xs.flatMap((x) => (x.accounts ? flatten(x.accounts) : [x]));
  return {
    name: ix.name,
    args,
    accounts: Object.fromEntries(flatten(ix.accounts).map((a, i) => [a.name, accounts[i] ?? ''])),
    error,
  };
}
