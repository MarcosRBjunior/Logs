import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const REQUIREMENT_HEADING = /^###\s+((?:FR|NFR)-\d{2})\b(.*)$/gm;
const NON_TEST_MARKERS = ['[manual]', '[ci]'];

export function extractRequirementIds(spec: string): string[] {
  return [...spec.matchAll(REQUIREMENT_HEADING)]
    .filter((match) => !NON_TEST_MARKERS.some((marker) => (match[2] ?? '').includes(marker)))
    .map((match) => match[1] as string);
}

export function findUncovered(ids: readonly string[], testSources: readonly string[]): string[] {
  const corpus = testSources.join('\n');
  return ids.filter((id) => !corpus.includes(`[${id}]`));
}

/** Every *.test.ts file under dir. A missing root is a setup error, reported by name instead of a bare ENOENT. */
export function listTestFiles(dir: string): string[] {
  if (!existsSync(dir)) throw new Error(`test root "${dir}" not found; run check:trace from the repository root`);
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listTestFiles(path);
    return entry.name.endsWith('.test.ts') ? [path] : [];
  });
}
