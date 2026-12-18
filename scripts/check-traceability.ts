import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { extractRequirementIds, findUncovered } from './traceability.js';

const SPEC_PATH = 'docs/specs/log-aggregator.spec.md';
const TEST_ROOTS = ['src', 'test'];

function listTestFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listTestFiles(path);
    return entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

const ids = extractRequirementIds(readFileSync(SPEC_PATH, 'utf8'));
const sources = TEST_ROOTS.flatMap(listTestFiles).map((file) => readFileSync(file, 'utf8'));
const missing = findUncovered(ids, sources);

if (missing.length > 0) {
  console.error(`Requirements without tests: ${missing.join(', ')}`);
  process.exit(1);
}
console.log(`Traceability OK: ${ids.length} requirements covered.`);
