import type { Field } from './fields.js';

export * from './fields.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type EnvSchema = Record<string, Field<any, boolean>>;
export type EnvConfig<S extends EnvSchema> = { readonly [K in keyof S]: S[K]['_output'] };

export type IssueCode = 'missing' | 'invalid' | 'unknown' | 'refine';

export interface EnvIssue {
  key: string;
  code: IssueCode;
  message: string;
  expected?: string;
}

export class EnvValidationError extends Error {
  readonly issues: readonly EnvIssue[];
  constructor(issues: EnvIssue[]) {
    super(formatIssues(issues));
    this.name = 'EnvValidationError';
    this.issues = issues;
  }
}

export function formatIssues(issues: readonly EnvIssue[]): string {
  const lines = issues.map((i) => `  - ${i.key}: ${i.message}`);
  return `Invalid environment configuration (${issues.length} problem${issues.length === 1 ? '' : 's'}):\n${lines.join('\n')}`;
}

export interface ParseOptions<S extends EnvSchema> {
  /** Variables to read. Defaults to `process.env`, read only when parse runs. */
  source?: Readonly<Record<string, string | undefined>>;
  /** Report unknown keys: `true` checks every key in `source`, `{ prefix }` only keys with that prefix. */
  strict?: boolean | { prefix: string };
  /** Treat empty strings as missing. Default true. */
  emptyAsMissing?: boolean;
  /** Cross-field checks on the parsed config; return issues (or messages keyed by variable). */
  refine?: (config: EnvConfig<S>) => ReadonlyArray<{ key: string; message: string }> | void;
}

export const REDACTED = '[REDACTED]';

function readProcessEnv(): Record<string, string | undefined> {
  const p = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return p?.env ?? {};
}

function describeValue(raw: string, secret: boolean): string {
  if (secret) return '';
  const shown = raw.length > 40 ? `${raw.slice(0, 37)}...` : raw;
  return ` (received ${JSON.stringify(shown)})`;
}

/** Parse and validate in one pass; throws EnvValidationError with every problem at once. */
export function parseEnv<S extends EnvSchema>(schema: S, options: ParseOptions<S> = {}): EnvConfig<S> {
  const result = safeParseEnv(schema, options);
  if (!result.ok) throw new EnvValidationError(result.issues);
  return result.config;
}

export type SafeParseResult<S extends EnvSchema> =
  | { ok: true; config: EnvConfig<S> }
  | { ok: false; issues: EnvIssue[] };

export function safeParseEnv<S extends EnvSchema>(schema: S, options: ParseOptions<S> = {}): SafeParseResult<S> {
  const source = options.source ?? readProcessEnv();
  const emptyAsMissing = options.emptyAsMissing ?? true;
  const issues: EnvIssue[] = [];
  const out: Record<string, unknown> = {};

  for (const key of Object.keys(schema)) {
    const { def } = schema[key] as Field<unknown, boolean>;
    const raw = Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;
    const missing = raw === undefined || (emptyAsMissing && raw.trim() === '');
    if (missing) {
      if (def.hasDefault) {
        const d = def.defaultValue;
        out[key] = typeof d === 'function' ? (d as () => unknown)() : d;
      } else if (def.isOptional) {
        out[key] = undefined;
      } else {
        issues.push({ key, code: 'missing', message: `is required (expected ${def.expected})`, expected: def.expected });
      }
      continue;
    }
    try {
      const value = def.parser(raw as string);
      let failed: string | undefined;
      for (const check of def.validators) {
        const msg = check(value);
        if (msg) {
          failed = msg;
          break;
        }
      }
      if (failed) {
        issues.push({ key, code: 'invalid', message: `${failed}${describeValue(raw as string, def.isSecret)}`, expected: def.expected });
      } else {
        out[key] = value;
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : `must be ${def.expected}`;
      issues.push({ key, code: 'invalid', message: `${reason}${describeValue(raw as string, def.isSecret)}`, expected: def.expected });
    }
  }

  if (options.strict) {
    const prefix = typeof options.strict === 'object' ? options.strict.prefix : '';
    for (const key of Object.keys(source).sort()) {
      if (key.startsWith(prefix) && !(key in schema)) {
        issues.push({ key, code: 'unknown', message: 'is not declared in the schema' });
      }
    }
  }

  if (issues.length === 0 && options.refine) {
    const extra = options.refine(Object.freeze({ ...out }) as EnvConfig<S>) ?? [];
    for (const e of extra) issues.push({ key: e.key, code: 'refine', message: e.message });
  }

  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, config: Object.freeze(out) as EnvConfig<S> };
}

/** A copy of the config that is safe to log: secret fields become "[REDACTED]", URLs are stringified. */
export function redactConfig<S extends EnvSchema>(schema: S, config: EnvConfig<S>): Record<keyof S, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(schema)) {
    const value = (config as Record<string, unknown>)[key];
    if ((schema[key] as Field<unknown, boolean>).def.isSecret && value !== undefined) out[key] = REDACTED;
    else out[key] = value instanceof URL ? value.toString() : value;
  }
  return out as Record<keyof S, unknown>;
}

/** Bundles a schema with its parse/redact helpers. Nothing is read until `parse()` is called. */
export function defineEnv<S extends EnvSchema>(schema: S) {
  return {
    schema,
    parse: (options?: ParseOptions<S>) => parseEnv(schema, options),
    safeParse: (options?: ParseOptions<S>) => safeParseEnv(schema, options),
    redact: (config: EnvConfig<S>) => redactConfig(schema, config),
  };
}
