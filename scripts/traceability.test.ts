import { describe, expect, it } from 'vitest';
import { extractRequirementIds, findUncovered } from './traceability.js';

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
});
