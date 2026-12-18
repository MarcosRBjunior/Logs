export interface Clock {
  now(): Date;
}

export interface IdGenerator {
  next(): string;
}

export interface AppLogger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}
