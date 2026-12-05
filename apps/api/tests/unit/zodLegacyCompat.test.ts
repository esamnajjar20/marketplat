import { z } from 'zod';
import { installLegacyZodMessages, toLegacyIssueMeta } from '../../src/shared/validation/zodLegacyCompat';

installLegacyZodMessages();

function first(schema: z.ZodTypeAny, input: unknown) {
  const r = schema.safeParse(input);
  if (r.success) throw new Error('expected failure');
  const issue = r.error.issues[0] as unknown as Record<string, unknown>;
  return { message: r.error.issues[0].message, meta: toLegacyIssueMeta(issue) };
}

// Expected values were captured from zod 3.25.76 on the same inputs.
describe('zod 3 compatible validation output (zod 4)', () => {
  it.each([
    ['string min', z.string().min(3), '', 'String must contain at least 3 character(s)', 'too_small', 'string'],
    ['string max', z.string().max(2), 'abcd', 'String must contain at most 2 character(s)', 'too_big', 'string'],
    ['number positive', z.number().positive(), -1, 'Number must be greater than 0', 'too_small', 'number'],
    ['number min', z.number().min(5), 1, 'Number must be greater than or equal to 5', 'too_small', 'number'],
    ['number max', z.number().max(5), 9, 'Number must be less than or equal to 5', 'too_big', 'number'],
    ['array min', z.array(z.string()).min(2), ['a'], 'Array must contain at least 2 element(s)', 'too_small', 'array'],
    ['array max', z.array(z.string()).max(1), ['a', 'b'], 'Array must contain at most 1 element(s)', 'too_big', 'array'],
  ])('%s', (_n, schema, input, message, code, type) => {
    const r = first(schema as z.ZodTypeAny, input);
    expect(r.message).toBe(message);
    expect(r.meta.code).toBe(code);
    expect(r.meta.params?.type).toBe(type);
  });

  it.each([
    ['email', z.string().email(), 'Invalid email', 'email'],
    ['url', z.string().url(), 'Invalid url', 'url'],
    ['uuid', z.string().uuid(), 'Invalid uuid', 'uuid'],
    ['regex', z.string().regex(/^a+$/), 'Invalid', 'regex'],
  ])('string format %s keeps the zod 3 code and message', (_n, schema, message, validation) => {
    const r = first(schema as z.ZodTypeAny, 'x');
    expect(r.message).toBe(message);
    expect(r.meta.code).toBe('invalid_string');
    expect(r.meta.params?.validation).toBe(validation);
  });

  it('missing value is "Required" with received=undefined', () => {
    const r = first(z.string(), undefined);
    expect(r.message).toBe('Required');
    expect(r.meta).toEqual({ code: 'invalid_type', params: { expected: 'string', received: 'undefined' } });
  });

  it('wrong type reports expected and received', () => {
    const r = first(z.string(), 5);
    expect(r.message).toBe('Expected string, received number');
    expect(r.meta.params?.received).toBe('number');
  });

  it('int violations read like zod 3', () => {
    const r = first(z.number().int(), 1.5);
    expect(r.message).toBe('Expected integer, received float');
    expect(r.meta.params?.received).toBe('float');
  });

  it('enum and literal keep zod 3 codes and messages', () => {
    const e = first(z.enum(['A', 'B']), 'C');
    expect(e.message).toBe("Invalid enum value. Expected 'A' | 'B', received 'C'");
    expect(e.meta.code).toBe('invalid_enum_value');
    const l = first(z.literal('x'), 'y');
    expect(l.message).toBe('Invalid literal value, expected "x"');
    expect(l.meta.code).toBe('invalid_literal');
  });

  it('unrecognized keys, refine and multipleOf messages match zod 3', () => {
    expect(first(z.object({ a: z.string() }).strict(), { a: 'x', b: 1 }).message).toBe(
      "Unrecognized key(s) in object: 'b'",
    );
    expect(first(z.string().refine((s) => s === 'ok'), 'no').message).toBe('Invalid input');
    expect(first(z.number().multipleOf(0.01), 1.001).message).toBe('Number must be a multiple of 0.01');
  });

  it('an explicit schema message still wins', () => {
    expect(first(z.string().min(3, 'custom min'), 'a').message).toBe('custom min');
  });
});
