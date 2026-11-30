import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  EnvValidationError,
  bool,
  custom,
  defineEnv,
  duration,
  int,
  json,
  list,
  num,
  oneOf,
  parseDuration,
  parseEnv,
  port,
  redactConfig,
  safeParseEnv,
  str,
  url,
} from '../src/index.js';

const schema = {
  NODE_ENV: oneOf(['development', 'production', 'test']).default('development'),
  PORT: port().default(3000),
  DATABASE_URL: url({ protocols: ['postgres', 'postgresql'] }).secret(),
  API_KEY: str({ minLength: 8 }).secret(),
  DEBUG: bool().optional(),
  ORIGINS: list().default(() => ['http://localhost']),
  TIMEOUT: duration().default(5000),
};

const good = {
  DATABASE_URL: 'postgres://user:hunter2@db:5432/app',
  API_KEY: 'sk_live_abcdefgh',
  PORT: '8080',
  ORIGINS: 'https://a.example, https://b.example,',
  TIMEOUT: '1m30s',
};

describe('parseEnv', () => {
  it('parses, applies defaults and infers types', () => {
    const cfg = parseEnv(schema, { source: good });
    expect(cfg.PORT).toBe(8080);
    expect(cfg.NODE_ENV).toBe('development');
    expect(cfg.DATABASE_URL.hostname).toBe('db');
    expect(cfg.DEBUG).toBeUndefined();
    expect(cfg.ORIGINS).toEqual(['https://a.example', 'https://b.example']);
    expect(cfg.TIMEOUT).toBe(90_000);
    expectTypeOf(cfg.PORT).toEqualTypeOf<number>();
    expectTypeOf(cfg.NODE_ENV).toEqualTypeOf<'development' | 'production' | 'test'>();
    expectTypeOf(cfg.DEBUG).toEqualTypeOf<boolean | undefined>();
    expectTypeOf(cfg.DATABASE_URL).toEqualTypeOf<URL>();
  });

  it('returns a frozen object', () => {
    const cfg = parseEnv(schema, { source: good });
    expect(Object.isFrozen(cfg)).toBe(true);
    expect(() => {
      (cfg as { PORT: number }).PORT = 1;
    }).toThrow(TypeError);
  });

  it('aggregates every problem and never echoes secrets', () => {
    const err = (() => {
      try {
        parseEnv(schema, { source: { API_KEY: 'short-secret'.slice(0, 5), PORT: '99999', DATABASE_URL: 'mysql://root:topsecret@x/db', NODE_ENV: 'staging' } });
      } catch (e) {
        return e as EnvValidationError;
      }
      throw new Error('expected failure');
    })();
    expect(err).toBeInstanceOf(EnvValidationError);
    expect(err.issues.map((i) => [i.key, i.code])).toEqual([
      ['NODE_ENV', 'invalid'],
      ['PORT', 'invalid'],
      ['DATABASE_URL', 'invalid'],
      ['API_KEY', 'invalid'],
    ]);
    expect(err.message).not.toContain('topsecret');
    expect(err.message).not.toContain('short');
    expect(err.message).toContain('received "staging"');
    expect(err.message).toContain('received "99999"');
  });

  it('reports missing required values', () => {
    const r = safeParseEnv(schema, { source: {} });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.issues.filter((i) => i.code === 'missing').map((i) => i.key)).toEqual(['DATABASE_URL', 'API_KEY']);
  });

  it('treats empty strings as missing unless disabled', () => {
    expect(parseEnv({ A: str().default('x') }, { source: { A: '  ' } }).A).toBe('x');
    expect(parseEnv({ A: str().default('x') }, { source: { A: '' }, emptyAsMissing: false }).A).toBe('');
  });

  it('supports custom parsers, validators and transforms', () => {
    const cfg = parseEnv(
      {
        HEX: custom((raw) => parseInt(raw, 16), 'hex').validate((n) => (Number.isNaN(n) ? 'must be hex' : undefined)),
        WORKERS: int({ min: 1 }).transform((n) => Array.from({ length: n }, (_, i) => `w${i}`)),
        FLAGS: json<{ beta: boolean }>(),
      },
      { source: { HEX: 'ff', WORKERS: '2', FLAGS: '{"beta":true}' } },
    );
    expect(cfg).toEqual({ HEX: 255, WORKERS: ['w0', 'w1'], FLAGS: { beta: true } });
    const r = safeParseEnv({ HEX: custom((raw) => parseInt(raw, 16)).validate((n) => (Number.isNaN(n) ? 'must be hex' : undefined)) }, { source: { HEX: 'zz' } });
    expect(!r.ok && r.issues[0]?.message).toContain('must be hex');
  });

  it('runs cross-field rules after field validation', () => {
    const s = { TLS: bool().default(false), CERT: str().optional() };
    const refine = (c: { TLS: boolean; CERT: string | undefined }) => (c.TLS && !c.CERT ? [{ key: 'CERT', message: 'is required when TLS=true' }] : []);
    expect(() => parseEnv(s, { source: { TLS: 'yes' }, refine })).toThrow(/CERT: is required when TLS=true/);
    expect(parseEnv(s, { source: { TLS: 'yes', CERT: '/c.pem' }, refine }).CERT).toBe('/c.pem');
  });

  it('strict mode reports unknown keys (optionally by prefix)', () => {
    const s = { APP_NAME: str() };
    const r = safeParseEnv(s, { source: { APP_NAME: 'x', APP_NAEM: 'typo', HOME: '/root' }, strict: { prefix: 'APP_' } });
    expect(!r.ok && r.issues).toEqual([{ key: 'APP_NAEM', code: 'unknown', message: 'is not declared in the schema' }]);
    const all = safeParseEnv(s, { source: { APP_NAME: 'x', HOME: '/root' }, strict: true });
    expect(!all.ok && all.issues.map((i) => i.key)).toEqual(['HOME']);
  });

  it('reads process.env only when parse is called', () => {
    const env = defineEnv({ NEG_TEST_VAR: str().optional() });
    process.env.NEG_TEST_VAR = 'late';
    expect(env.parse().NEG_TEST_VAR).toBe('late');
    delete process.env.NEG_TEST_VAR;
  });
});

describe('helpers', () => {
  it('parses booleans, numbers and durations', () => {
    const s = { B: bool(), N: num({ max: 10 }) };
    expect(parseEnv(s, { source: { B: 'ON', N: '1.5e0' } })).toEqual({ B: true, N: 1.5 });
    expect(safeParseEnv(s, { source: { B: 'maybe', N: '12abc' } }).ok).toBe(false);
    expect(parseDuration('250ms')).toBe(250);
    expect(parseDuration('2h')).toBe(7_200_000);
    expect(parseDuration('1500')).toBe(1500);
    expect(() => parseDuration('soon')).toThrow();
  });

  it('redacts secrets for logging', () => {
    const cfg = parseEnv(schema, { source: good });
    const safe = redactConfig(schema, cfg);
    expect(safe.DATABASE_URL).toBe('[REDACTED]');
    expect(safe.API_KEY).toBe('[REDACTED]');
    expect(safe.PORT).toBe(8080);
    expect(JSON.stringify(safe)).not.toContain('hunter2');
  });
});
