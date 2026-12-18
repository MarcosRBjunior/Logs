export const SOURCE_TYPES = ['web', 'database', 'application'] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

export interface SourceRef {
  readonly type: SourceType;
  readonly name: string;
}

export type AttributeValue = string | number | boolean;
export type StreamName = 'stdout' | 'stderr';

/** Mirrors RawLogInput in specs/openapi.yaml: the shipper only knows the aggregator's HTTP contract. */
export interface ShipperEntry {
  readonly timestamp?: string;
  readonly level: string;
  readonly source: SourceRef;
  readonly message: string;
  readonly traceId?: string;
  readonly attributes?: Readonly<Record<string, AttributeValue>>;
}
