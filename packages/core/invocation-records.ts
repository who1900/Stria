export type Call = { path: string; program: string; accounts: string[]; ix: any };

export function orderedCalls(raw: any): Call[] {
  const msg = raw.transaction.message,
    loaded = raw.meta.loadedAddresses;
  const keys = msg.accountKeys.map((k: any) => k.pubkey ?? k);
  if (typeof msg.accountKeys[0] === 'string')
    keys.push(...(loaded?.writable ?? []), ...(loaded?.readonly ?? []));
  const key = (k: number | string): string => (typeof k === 'number' ? keys[k] : k);
  const ordered: Call[] = [];
  const add = (ix: any, path: string) =>
    ordered.push({
      path,
      ix,
      program: key(ix.programId ?? ix.programIdIndex),
      accounts: (ix.accounts ?? []).map(key),
    });
  const groups = new Map<number, any[]>(
    (raw.meta.innerInstructions ?? []).map((g: any) => [g.index, g.instructions]),
  );
  msg.instructions.forEach((ix: any, i: number) => {
    add(ix, String(i));
    groups.get(i)?.forEach((nested, j) => add(nested, i + '.' + j));
  });
  return ordered;
}

// Runtime data and return lines have no instruction index. Match every call
// to the program in order and isolate its own successful frame. A truncated
// log or an unmatched frame cannot independently corroborate an execution.
export function invocationRecords(
  logs: string[],
  calls: Call[],
  action: Pick<Call, 'program' | 'path'>,
) {
  const stack: { program: string; selected: boolean }[] = [],
    data: string[] = [],
    returns: string[] = [];
  const frames = calls.filter((c) => c.program === action.program);
  let index = 0;
  for (const line of logs) {
    const start = /^Program (\w+) invoke \[(\d+)\]$/.exec(line);
    const end = /^Program (\w+) success$/.exec(line);
    if (start) {
      const depth = Number(start[2]);
      let selected = false;
      if (start[1] === action.program) {
        const call = frames[index++];
        if (!call || (call.ix.stackHeight ?? (call.path.includes('.') ? undefined : 1)) !== depth)
          return;
        selected = call.path === action.path;
      }
      if (stack.push({ program: start[1], selected }) !== depth) return;
    } else if (end) {
      if (stack.pop()?.program !== end[1]) return;
    } else if (line === 'Log truncated') return;
    else if (stack.at(-1)?.selected) {
      if (line.startsWith('Program data: ')) data.push(line.slice(14));
      const prefix = 'Program return: ' + action.program + ' ';
      if (line.startsWith(prefix)) returns.push(line.slice(prefix.length));
    }
  }
  if (!stack.length && index === frames.length) return { data, returns };
}
