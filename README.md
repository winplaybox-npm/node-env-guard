# @winplaybox/node-env-guard

[![CI](https://github.com/winplaybox-npm/node-env-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/winplaybox-npm/node-env-guard/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@winplaybox/node-env-guard.svg)](https://www.npmjs.com/package/@winplaybox/node-env-guard)

Validated, typed, immutable environment configuration for Node.js, with secret redaction. Zero dependencies. Reports **every** problem at once and never prints secret values.

## Install

```sh
npm install @winplaybox/node-env-guard
```

## Usage

```ts
import { defineEnv, oneOf, port, url, str, bool, list, duration } from '@winplaybox/node-env-guard';

const env = defineEnv({
  NODE_ENV: oneOf(['development', 'production', 'test']).default('development'),
  PORT: port().default(3000),
  DATABASE_URL: url({ protocols: ['postgres'] }).secret(),
  API_KEY: str({ minLength: 16 }).secret(),
  DEBUG: bool().optional(),
  CORS_ORIGINS: list().default([]),
  REQUEST_TIMEOUT: duration().default(5000),
});

export const config = env.parse();      // frozen, fully typed
console.log(env.redact(config));        // secrets -> "[REDACTED]"
```

On failure `parse()` throws `EnvValidationError`:

```
Invalid environment configuration (2 problems):
  - PORT: must be <= 65535 (received "99999")
  - DATABASE_URL: protocol must be one of: postgres
```

`error.issues` holds `{ key, code: 'missing' | 'invalid' | 'unknown' | 'refine', message, expected }`. Use `safeParse()` to get `{ ok, config | issues }` instead of throwing.

## Fields

| Builder | Type | Accepts |
| --- | --- | --- |
| `str({ minLength, maxLength, pattern })` | `string` | any string |
| `num({ min, max, integer })`, `int()` | `number` | decimal numbers only (no `0x`, no `12abc`) |
| `port()` | `number` | integer 1-65535 |
| `bool()` | `boolean` | `true/false`, `1/0`, `yes/no`, `y/n`, `on/off` (case-insensitive) |
| `oneOf(['a', 'b'])` | `'a' \| 'b'` | exact match (option `caseInsensitive`) |
| `url({ protocols })` | `URL` | absolute URLs |
| `list({ separator })` | `string[]` | comma-separated, trimmed, empty items dropped |
| `duration()` | `number` (ms) | `500ms`, `5s`, `2m`, `1h`, `1d`, `1h30m`, or plain ms |
| `json<T>()` | `T` | JSON text |
| `custom(parse, expected)` | your type | throw from `parse` to reject |

Modifiers (immutable, chainable): `.optional()`, `.default(value | () => value)`, `.secret()`, `.describe(text)`, `.validate(v => message | undefined)`, `.transform(fn)`.

## Options

```ts
env.parse({
  source: process.env,          // default; read lazily when parse() runs
  strict: { prefix: 'APP_' },   // report undeclared APP_* keys (catches typos); `true` checks all keys
  emptyAsMissing: true,         // default: "" counts as missing
  refine: (c) => (c.NODE_ENV === 'production' && c.DEBUG ? [{ key: 'DEBUG', message: 'must be off in production' }] : []),
});
```

## Notes

- Importing the package never reads `process.env`; nothing happens until `parse()`.
- Loading `.env` files is out of scope: use `node --env-file=.env` or `dotenv` before calling `parse()`.
- Values of `.secret()` fields are never included in error messages or redacted output. Non-secret values are shown truncated to 40 characters to help debugging; mark anything sensitive as secret.

## License

MIT
