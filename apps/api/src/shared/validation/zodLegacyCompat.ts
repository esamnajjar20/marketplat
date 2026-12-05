/**
 * Keeps the API's validation output identical after the zod 3 -> 4 upgrade.
 *
 * Two public contracts depend on zod 3 behavior:
 *  1. The default English message of an issue (for fields that have no custom
 *     message), returned in `errors[field][]`.
 *  2. The structured `errorMeta` ({ code, params }) that the web client turns
 *     into Arabic sentences (frontend/lib/i18n/ar/fieldErrors.ts reads
 *     too_small/too_big with `type`, invalid_string with `validation`,
 *     invalid_type with `received`, invalid_enum_value, invalid_literal).
 *
 * zod 4 renamed codes (invalid_string -> invalid_format, invalid_enum_value ->
 * invalid_value), renamed params (type -> origin) and rewrote default texts.
 * `installLegacyZodMessages()` restores the zod 3 texts globally (schema level
 * `message`/`error` still wins), and `toLegacyIssueMeta()` maps a zod 4 issue
 * back to the zod 3 `{ code, params }` shape.
 */
import { z } from 'zod';

type AnyIssue = Record<string, unknown>;

// zod 3 always wrote "(s)" regardless of the count.
function plural(n: unknown, word: string): string {
  return `${String(n)} ${word}(s)`;
}

function receivedOf(input: unknown): string {
  if (input === undefined) return 'undefined';
  if (input === null) return 'null';
  if (Array.isArray(input)) return 'array';
  if (typeof input === 'number' && Number.isNaN(input)) return 'nan';
  return typeof input;
}

function numericCountPhrase(origin: unknown, n: unknown, atLeast: boolean): string {
  const qualifier = atLeast ? 'at least' : 'at most';
  if (origin === 'string') return `String must contain ${qualifier} ${plural(n, 'character')}`;
  if (origin === 'array') return `Array must contain ${qualifier} ${plural(n, 'element')}`;
  if (origin === 'set') return `Set must contain ${qualifier} ${plural(n, 'element')}`;
  return '';
}

/** zod 3 default message for a zod 4 raw issue, or undefined to keep zod 4's text. */
export function legacyMessage(iss: AnyIssue): string | undefined {
  const code = iss.code;
  switch (code) {
    case 'invalid_type': {
      if (iss.input === undefined) return 'Required';
      // zod 3 reported .int() violations as "Expected integer, received float".
      if (iss.expected === 'int') return 'Expected integer, received float';
      return `Expected ${String(iss.expected)}, received ${receivedOf(iss.input)}`;
    }
    case 'too_small': {
      const origin = iss.origin;
      const min = iss.minimum;
      const inclusive = iss.inclusive !== false;
      if (origin === 'number' || origin === 'bigint') {
        return `Number must be greater than${inclusive ? ' or equal to' : ''} ${String(min)}`;
      }
      if (origin === 'date') {
        return `Date must be greater than${inclusive ? ' or equal to' : ''} ${String(min)}`;
      }
      return numericCountPhrase(origin, min, true) || undefined;
    }
    case 'too_big': {
      const origin = iss.origin;
      const max = iss.maximum;
      const inclusive = iss.inclusive !== false;
      if (origin === 'number' || origin === 'bigint') {
        return `Number must be less than${inclusive ? ' or equal to' : ''} ${String(max)}`;
      }
      if (origin === 'date') {
        return `Date must be smaller than${inclusive ? ' or equal to' : ''} ${String(max)}`;
      }
      return numericCountPhrase(origin, max, false) || undefined;
    }
    case 'invalid_format': {
      const format = String(iss.format);
      if (format === 'regex') return 'Invalid';
      if (format === 'email') return 'Invalid email';
      if (format === 'url') return 'Invalid url';
      if (format === 'uuid') return 'Invalid uuid';
      if (format === 'datetime' || format === 'iso_datetime') return 'Invalid datetime';
      return `Invalid ${format}`;
    }
    case 'invalid_value': {
      const values = (iss.values as unknown[]) ?? [];
      if (values.length === 1) {
        return `Invalid literal value, expected ${JSON.stringify(values[0])}`;
      }
      const options = values.map((v) => `'${String(v)}'`).join(' | ');
      return `Invalid enum value. Expected ${options}, received '${String(iss.input)}'`;
    }
    case 'unrecognized_keys': {
      const keys = (iss.keys as string[]) ?? [];
      return `Unrecognized key(s) in object: ${keys.map((k) => `'${k}'`).join(', ')}`;
    }
    case 'not_multiple_of':
      return `Number must be a multiple of ${String(iss.divisor)}`;
    case 'invalid_union':
    case 'custom':
      return 'Invalid input';
    default:
      return undefined;
  }
}

let installed = false;

/** Idempotent. Call once at process start, before the first parse. */
export function installLegacyZodMessages(): void {
  if (installed) return;
  installed = true;
  z.config({
    customError: (iss) => legacyMessage(iss as unknown as AnyIssue),
  });
}

/** Maps one zod 4 issue to the zod 3 `{ code, params }` that clients read. */
export function toLegacyIssueMeta(issue: AnyIssue): {
  code: string;
  params?: Record<string, unknown>;
} {
  const code = String(issue.code);
  const out = (c: string, params: Record<string, unknown>) => ({
    code: c,
    ...(Object.keys(params).length > 0 && { params }),
  });

  switch (code) {
    case 'too_small':
      return out('too_small', {
        minimum: issue.minimum,
        inclusive: issue.inclusive !== false,
        exact: false,
        type: issue.origin,
      });
    case 'too_big':
      return out('too_big', {
        maximum: issue.maximum,
        inclusive: issue.inclusive !== false,
        exact: false,
        type: issue.origin,
      });
    case 'invalid_format':
      return out('invalid_string', { validation: issue.format });
    case 'invalid_type': {
      // zod 4 drops `input` from final issues; recover `received` from our
      // legacy message ("Required" means the value was undefined).
      const msg = String(issue.message ?? '');
      const m = /received (\w+)$/.exec(msg);
      return out('invalid_type', {
        expected: issue.expected === 'int' ? 'integer' : issue.expected,
        received: msg === 'Required' ? 'undefined' : (m?.[1] ?? 'unknown'),
      });
    }
    case 'invalid_value': {
      const values = (issue.values as unknown[]) ?? [];
      return values.length === 1
        ? out('invalid_literal', { expected: values[0] })
        : out('invalid_enum_value', { options: values });
    }
    case 'unrecognized_keys':
      return out('unrecognized_keys', { keys: issue.keys });
    case 'not_multiple_of':
      return out('not_multiple_of', { multipleOf: issue.divisor });
    case 'invalid_union':
      return out('invalid_union', {});
    case 'custom':
      return out('custom', (issue.params as Record<string, unknown>) ?? {});
    default:
      return out(code, {});
  }
}
