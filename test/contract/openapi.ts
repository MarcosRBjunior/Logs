import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { parse } from 'yaml';

// ajv is CommonJS; createRequire avoids default-export interop issues under NodeNext.
// The type comes from typeof import(...) because NodeNext needs the explicit `.js` extension.
const require = createRequire(import.meta.url);
const Ajv2020 = require('ajv/dist/2020.js') as typeof import('ajv/dist/2020.js').default;

const document = parse(readFileSync(new URL('../../specs/openapi.yaml', import.meta.url), 'utf8')) as Record<string, unknown>;
const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
ajv.addSchema({ ...document, $id: 'openapi' });

export function assertMatchesSchema(schemaName: string, payload: unknown): void {
  const validate = ajv.getSchema(`openapi#/components/schemas/${schemaName}`);
  if (!validate) throw new Error(`Schema ${schemaName} not found in specs/openapi.yaml`);
  if (!validate(payload)) {
    throw new Error(`Payload does not match ${schemaName}: ${ajv.errorsText(validate.errors)}\n${JSON.stringify(payload)}`);
  }
}
