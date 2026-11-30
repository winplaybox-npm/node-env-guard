export type Parser<T> = (raw: string) => T;
export type Validator<T> = (value: T) => string | undefined | void;

export interface FieldDef<T> {
  readonly parser: Parser<T>;
  readonly expected: string;
  readonly isOptional: boolean;
  readonly hasDefault: boolean;
  readonly defaultValue?: T | (() => T);
  readonly isSecret: boolean;
  readonly description?: string;
  readonly validators: readonly Validator<T>[];
}

/** A field definition. `R` tracks whether the parsed value is always present. */
export class Field<T, R extends boolean = true> {
  declare readonly _output: R extends true ? T : T | undefined;
  readonly def: FieldDef<T>;

  constructor(def: FieldDef<T>) {
    this.def = def;
  }

  private with<U = T, R2 extends boolean = R>(patch: Partial<FieldDef<U>>): Field<U, R2> {
    return new Field<U, R2>({ ...(this.def as unknown as FieldDef<U>), ...patch });
  }

  /** Missing values become `undefined` instead of an error. */
  optional(): Field<T, false> {
    return this.with<T, false>({ isOptional: true });
  }

  /** Value used when the variable is missing (also used when optional). */
  default(value: T | (() => T)): Field<T, true> {
    return this.with<T, true>({ hasDefault: true, defaultValue: value });
  }

  /** Never print this value in errors or redacted output. */
  secret(): Field<T, R> {
    return this.with({ isSecret: true });
  }

  describe(description: string): Field<T, R> {
    return this.with({ description });
  }

  /** Extra check; return an error message to reject. */
  validate(check: Validator<T>): Field<T, R> {
    return this.with({ validators: [...this.def.validators, check] });
  }

  /** Map the parsed value to another type. Defaults are not transformed. */
  transform<U>(fn: (value: T) => U, expected?: string): Field<U, R> {
    const { parser, validators } = this.def;
    const parse: Parser<U> = (raw) => {
      const v = parser(raw);
      for (const check of validators) {
        const msg = check(v);
        if (msg) throw new TypeError(msg);
      }
      return fn(v);
    };
    return new Field<U, R>({
      parser: parse,
      expected: expected ?? this.def.expected,
      isOptional: this.def.isOptional,
      hasDefault: false,
      isSecret: this.def.isSecret,
      ...(this.def.description !== undefined ? { description: this.def.description } : {}),
      validators: [],
    });
  }
}

function make<T>(parser: Parser<T>, expected: string): Field<T, true> {
  return new Field<T, true>({ parser, expected, isOptional: false, hasDefault: false, isSecret: false, validators: [] });
}

export function custom<T>(parser: Parser<T>, expected = 'a valid value'): Field<T, true> {
  return make(parser, expected);
}

export function str(options: { minLength?: number; maxLength?: number; pattern?: RegExp } = {}): Field<string, true> {
  return make((raw) => {
    if (options.minLength !== undefined && raw.length < options.minLength) throw new TypeError(`must be at least ${options.minLength} characters`);
    if (options.maxLength !== undefined && raw.length > options.maxLength) throw new TypeError(`must be at most ${options.maxLength} characters`);
    if (options.pattern && !options.pattern.test(raw)) throw new TypeError(`must match ${String(options.pattern)}`);
    return raw;
  }, 'a string');
}

export function num(options: { min?: number; max?: number; integer?: boolean } = {}): Field<number, true> {
  const expected = options.integer ? 'an integer' : 'a number';
  return make((raw) => {
    const t = raw.trim();
    if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t)) throw new TypeError(`must be ${expected}`);
    const n = Number(t);
    if (!Number.isFinite(n)) throw new TypeError(`must be ${expected}`);
    if (options.integer && !Number.isInteger(n)) throw new TypeError('must be an integer');
    if (options.min !== undefined && n < options.min) throw new TypeError(`must be >= ${options.min}`);
    if (options.max !== undefined && n > options.max) throw new TypeError(`must be <= ${options.max}`);
    return n;
  }, expected);
}

export function int(options: { min?: number; max?: number } = {}): Field<number, true> {
  return num({ ...options, integer: true });
}

export function port(): Field<number, true> {
  const f = num({ integer: true, min: 1, max: 65535 });
  return new Field({ ...f.def, expected: 'a port number (1-65535)' });
}

const TRUE = new Set(['true', '1', 'yes', 'y', 'on']);
const FALSE = new Set(['false', '0', 'no', 'n', 'off']);

export function bool(): Field<boolean, true> {
  return make((raw) => {
    const v = raw.trim().toLowerCase();
    if (TRUE.has(v)) return true;
    if (FALSE.has(v)) return false;
    throw new TypeError('must be a boolean (true/false, 1/0, yes/no, on/off)');
  }, 'a boolean');
}

export function oneOf<const V extends readonly string[]>(values: V, options: { caseInsensitive?: boolean } = {}): Field<V[number], true> {
  return make((raw) => {
    const hit = options.caseInsensitive ? values.find((v) => v.toLowerCase() === raw.toLowerCase()) : values.find((v) => v === raw);
    if (hit === undefined) throw new TypeError(`must be one of: ${values.join(', ')}`);
    return hit as V[number];
  }, `one of: ${values.join(', ')}`);
}

export function url(options: { protocols?: readonly string[] } = {}): Field<URL, true> {
  return make((raw) => {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      throw new TypeError('must be an absolute URL');
    }
    if (options.protocols && !options.protocols.includes(u.protocol.replace(/:$/, ''))) {
      throw new TypeError(`protocol must be one of: ${options.protocols.join(', ')}`);
    }
    return u;
  }, 'an absolute URL');
}

export function list(options: { separator?: string; allowEmpty?: boolean } = {}): Field<string[], true> {
  const sep = options.separator ?? ',';
  return make((raw) => {
    const items = raw.split(sep).map((s) => s.trim()).filter((s) => s !== '');
    if (!options.allowEmpty && items.length === 0) throw new TypeError('must contain at least one item');
    return items;
  }, `a "${sep}"-separated list`);
}

const UNITS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** Parses '250ms', '5s', '2m', '1h', '1d', '1h30m' or a plain number of milliseconds. */
export function parseDuration(raw: string): number {
  const t = raw.trim().toLowerCase();
  if (/^\d+$/.test(t)) return Number(t);
  if (!/^(\d+(\.\d+)?(ms|s|m|h|d))+$/.test(t)) throw new TypeError('must be a duration like 500ms, 5s, 2m, 1h');
  let total = 0;
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/g)) total += Number(m[1]) * (UNITS[m[2] as string] as number);
  return total;
}

export function duration(): Field<number, true> {
  return make(parseDuration, 'a duration (e.g. 500ms, 5s, 2m, 1h)');
}

export function json<T = unknown>(): Field<T, true> {
  return make((raw) => {
    try {
      return JSON.parse(raw) as T;
    } catch {
      throw new TypeError('must be valid JSON');
    }
  }, 'JSON');
}
