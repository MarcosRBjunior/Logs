import { existsSync, readFileSync } from 'node:fs';
import { extractRequirementIds, findUncovered, listTestFiles } from './traceability.js';

const SPEC_PATH = 'docs/specs/log-aggregator.spec.md';
const TEST_ROOTS = ['src', 'test'];

function fail(message: string): never {
  console.error(`check:trace: ${message}`);
  process.exit(1);
}

if (!existsSync(SPEC_PATH)) fail(`spec "${SPEC_PATH}" not found; run check:trace from the repository root`);

let testFiles: string[];
try {
  testFiles = TEST_ROOTS.flatMap(listTestFiles);
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}

const ids = extractRequirementIds(readFileSync(SPEC_PATH, 'utf8'));
const missing = findUncovered(ids, testFiles.map((file) => readFileSync(file, 'utf8')));

if (missing.length > 0) fail(`requirements without tests: ${missing.join(', ')}`);
console.log(`Traceability OK: ${ids.length} requirements covered.`);
