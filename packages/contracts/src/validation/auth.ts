import { z } from 'zod';
import { displayNameSchema, emailSchema, phoneE164Schema } from './core';
import { getPasswordPolicyError } from './password-policy';

// Re-exported so the barrel API is unchanged; the policy itself lives in the
// zod-free ./password-policy module so forms can use it without pulling zod.
export {
  PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_LENGTH,
  PASSWORD_WEAK_MESSAGE,
  PASSWORD_LENGTH_MESSAGE,
  getPasswordPolicyError,
} from './password-policy';


export const passwordSchema = z.string().superRefine((password, context) => {
  const message = getPasswordPolicyError(password);
  if (message) context.addIssue({ code: z.ZodIssueCode.custom, message });
});

export const loginCredentialsSchema = z.object({
  email: emailSchema,
  // Existing accounts may have older passwords; login deliberately checks only presence.
  password: z.string().min(1, 'كلمة المرور مطلوبة'),
});

/** Request-body schema used by Express registration. Empty optional fields are not accepted. */
export const registerBodySchema = z.object({
  name: displayNameSchema,
  email: emailSchema,
  password: passwordSchema,
  phone: phoneE164Schema.optional(),
  city: z.string().max(100).optional(),
});

/** Form schema allows blank optional phone/city controls before omission at submit time. */
export const registerFormSchema = z.object({
  name: displayNameSchema,
  email: emailSchema,
  password: passwordSchema,
  phone: z.union([phoneE164Schema, z.literal('')]).optional(),
  city: z.string().trim().max(100).optional().or(z.literal('')),
  confirmPassword: z.string().optional(),
}).superRefine((value, context) => {
  if (value.confirmPassword !== undefined && value.confirmPassword !== value.password) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'كلمتا المرور غير متطابقتين', path: ['confirmPassword'] });
  }
});
