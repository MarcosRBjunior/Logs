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
