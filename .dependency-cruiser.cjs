/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    {
      name: 'domain-is-pure',
      comment: 'NFR-04: domain depends on nothing outside src/domain (no npm, no node core)',
      severity: 'error',
      from: { path: '^src/domain' },
      to: { pathNot: '^src/domain' },
    },
    {
      name: 'application-not-to-outer-rings',
      severity: 'error',
      from: { path: '^src/application' },
      to: { path: '^src/(infrastructure|interfaces)|^src/(main|config)\\.ts$' },
    },
    {
      name: 'infrastructure-not-to-interfaces',
      severity: 'error',
      from: { path: '^src/infrastructure' },
      to: { path: '^src/interfaces|^src/(main|config)\\.ts$' },
    },
    {
      name: 'interfaces-not-to-infrastructure',
      severity: 'error',
      from: { path: '^src/interfaces' },
      to: { path: '^src/infrastructure|^src/(main|config)\\.ts$' },
    },
    {
      name: 'shipper-is-isolated',
      comment: 'FR-11/NFR-04: the shipper talks to the aggregator only through the HTTP contract',
      severity: 'error',
      from: { path: '^src/shipper' },
      to: { path: '^src/(?!shipper/)' },
    },
    {
      name: 'aggregator-not-to-shipper',
      severity: 'error',
      from: { path: '^src/(?!shipper/)' },
      to: { path: '^src/shipper/' },
    },
    {
      name: 'shipper-core-is-pure',
      comment: 'core holds the parsing/batching rules; Docker and HTTP live in adapters',
      severity: 'error',
      from: { path: '^src/shipper/core' },
      to: { path: '^src/shipper/(docker|http)|^src/shipper/(main|config)\\.ts$|^node_modules' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '\\.test\\.ts$' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
  },
};
