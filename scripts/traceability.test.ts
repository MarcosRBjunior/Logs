import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractRequirementIds, findUncovered, listTestFiles } from './traceability.js';

const SPEC = [
  '### FR-01 — Ingestion',
  'free text mentioning FR-99 in the body does not count',
  '### FR-10 — Kibana [manual]',
  '### NFR-04 — Architecture [ci]',
  '### NFR-01 — Auth',
].join('\n');

describe('traceability', () => {
  it('extracts automatable requirement ids from level-3 headings only', () => {
    expect(extractRequirementIds(SPEC)).toEqual(['FR-01', 'NFR-01']);
  });

  it('reports ids that no test title references', () => {
    const tests = ["it('[FR-01] accepts a batch', () => {})"];
    expect(findUncovered(['FR-01', 'NFR-01'], tests)).toEqual(['NFR-01']);
  });

  it('lists *.test.ts files recursively', () => {
    const root = mkdtempSync(join(tmpdir(), 'trace-'));
    mkdirSync(join(root, 'nested'));
    writeFileSync(join(root, 'a.test.ts'), '');
    writeFileSync(join(root, 'a.ts'), '');
    writeFileSync(join(root, 'nested', 'b.int.test.ts'), '');
    expect(listTestFiles(root).sort()).toEqual([join(root, 'a.test.ts'), join(root, 'nested', 'b.int.test.ts')]);
  });

  it('fails with a clear message when a test root is missing', () => {
    expect(() => listTestFiles('does-not-exist')).toThrow('test root "does-not-exist" not found; run check:trace from the repository root');
  });
});
