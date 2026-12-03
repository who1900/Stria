import { readFile } from 'node:fs/promises';
import type { ProgramSpec } from '../../packages/core/idl.js';
export const registry: {
  programs: ProgramSpec[];
  tips: string[];
  sources: Record<string, string>;
} = JSON.parse(await readFile('data/registry.json', 'utf8'));
