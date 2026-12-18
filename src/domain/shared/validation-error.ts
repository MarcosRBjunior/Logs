export interface ValidationError {
  readonly field: string;
  readonly code: string;
  readonly message: string;
}
