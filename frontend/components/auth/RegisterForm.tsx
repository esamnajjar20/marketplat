'use client';

import { useState, useEffect, useRef } from 'react';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { useSearchParams } from 'next/navigation';
import { User, Mail, Lock, LockKeyhole, Phone } from 'lucide-react';
import { useRegister } from '@/hooks/mutations/useAuthMutations';
import { TurnstileWidget, isTurnstileEnabled } from '@/components/auth/TurnstileWidget';
import { parseApiError } from '@/lib/errorParser';
import { getSafeRedirectPath } from '@/lib/cookies';
import { track } from '@/lib/analytics';
import { Button }    from '@/components/shared/ui/Button';
import { Input }     from '@/components/shared/ui/Input';
import { PasswordInput } from '@/components/shared/ui/PasswordInput';
import { FormField } from '@/components/shared/forms/FormField';
import { AuthField } from '@/components/auth/AuthField';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/shared/ui/Select';
import { GoogleAuthButton } from '@/components/auth/GoogleAuthButton';
import { AuthDivider } from '@/components/auth/AuthDivider';
import { ROUTES, CITIES } from '@/lib/constants';
type RegisterFormSchema = (typeof import('@marketplat/contracts'))['registerFormSchema'];

// REG-PW-02 (round 2, approved): a live password-strength meter under
// the password field. Pure client-side heuristics — the shared schema
// stays the only submit authority; this just gives feedback while typing.
function passwordStrengthScore(pw: string): number {
  let score = 0;
  if (pw.length >= 8) score += 1;
  if (pw.length >= 12) score += 1;
  if (/\d/.test(pw) && /[a-zA-Z\u0600-\u06FF]/.test(pw)) score += 1;
  if (/[^\da-zA-Z\u0600-\u06FF\s]/.test(pw)) score += 1;
  return score; // 0..4
}

const STRENGTH_META = {
  weak: { label: 'ضعيفة', bar: 'bg-destructive', text: 'text-destructive' },
  medium: { label: 'متوسطة', bar: 'bg-warning', text: 'text-warning-strong' },
  strong: { label: 'قوية', bar: 'bg-success', text: 'text-success' },
} as const;

interface Errors {
  name?: string; email?: string; password?: string; confirmPassword?: string; phone?: string;
}

export function RegisterForm() {
  const searchParams = useSearchParams();
  const { mutate: register, isPending } = useRegister();
  const formRef = useRef<HTMLFormElement>(null);
  // TURNSTILE-01: token + remount counter (a token is single-use, so a failed submit needs a new one).
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);

  // AUDIT-FIX auth#1: RegisterForm previously never read `from` at all,
  // so a visitor who arrived here via /login?from=X → "إنشاء حساب" (or
  // directly at /register?from=X) always landed on /dashboard after a
  // successful signup instead of the page they originally wanted.
  // Mirrors LoginForm's own from-handling exactly.
  // PERF: load the shared schema (and the zod runtime with it) after
  // hydration instead of at module scope — keeps ~96 KB gzip off the
  // /register first-load bundle. Until it arrives the submit button
  // stays disabled, so no submit can bypass validation.
  //
  // TBT-REGISTER-01: a mount-time useEffect still fired the ~485 KB
  // contracts chunk inside Lighthouse's bootup window (it was the
  // largest page-specific chunk on /register, ~130 ms of main-thread
  // work). Now the import starts on the FIRST field interaction
  // (focus/pointer) or on requestIdleCallback, whichever comes first —
  // real users touch a field within seconds, and idle time absorbs the
  // load for everyone else, so the schema is still there long before a
  // submit while the parse/eval cost leaves the TBT window entirely.
  const [schema, setSchema] = useState<RegisterFormSchema | null>(null);
  useEffect(() => {
    let live = true;
    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      import('@marketplat/contracts').then((m) => {
        if (live) setSchema(() => m.registerFormSchema);
      });
    };
    const form = formRef.current;
    form?.addEventListener('focusin', start, { once: true });
    form?.addEventListener('pointerdown', start, { once: true });
    const idle = window.requestIdleCallback?.(start, { timeout: 4000 });
    const fallback = idle == null ? window.setTimeout(start, 4000) : undefined;
    return () => {
      live = false;
      form?.removeEventListener('focusin', start);
      form?.removeEventListener('pointerdown', start);
      if (idle != null) window.cancelIdleCallback?.(idle);
      if (fallback != null) window.clearTimeout(fallback);
    };
  }, []);

  const from = searchParams.get('from');
  const loginHref = from ? `${ROUTES.login}?from=${encodeURIComponent(from)}` : ROUTES.login;

  const [name,     setName]     = useState('');
  const [email,    setEmail]    = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [phone,    setPhone]    = useState('');
  const [city,     setCity]     = useState('');
  const [errors,   setErrors]   = useState<Errors>({});
  // FIX P1-12: same touched/hasSubmitted pattern as AdForm — see that
  // file's comment. Previously the submit button was just disabled
  // with no visible reason until a full submit attempt.
  const [touched, setTouched] = useState<Partial<Record<keyof Errors, boolean>>>({});
  const [hasSubmitted, setHasSubmitted] = useState(false);
  // FIX M-1: field-level errors from the backend (e.g. 409 email-taken,
  // or a Zod validation edge case the client-side checks below don't
  // catch, like a backend-side uniqueness or format rule).
  const [serverErrors, setServerErrors] = useState<Record<string, string[]> | undefined>();

  const strengthScore = password ? passwordStrengthScore(password) : 0;
  const strength = password
    ? STRENGTH_META[strengthScore <= 1 ? 'weak' : strengthScore <= 3 ? 'medium' : 'strong']
    : null;

  // Gap #7 (product analytics): fires once on mount — "started signup"
  // is defined as landing on this form, paired with SIGNUP_COMPLETED in
  // useAuthMutations.ts's useRegister onSuccess. Empty dependency array
  // is deliberate: a visitor re-typing/correcting fields on the same
  // visit is still one signup attempt, not a new one per render.
  useEffect(() => {
    track('SIGNUP_STARTED');
  }, []);

  function fieldError(field: keyof Errors): string | undefined {
    // FIX P1-12: see AdForm's matching comment — only show once the
    // user has left this field or attempted a submit.
    if (!touched[field] && !hasSubmitted) return undefined;
    return errors[field] ?? serverErrors?.[field]?.[0];
  }

  function computeErrors(): Errors {
    if (!schema) return {};
    const result = schema.safeParse({ name, email, password, phone, city, confirmPassword });
    const errors: Errors = {};
    if (!result.success) {
      for (const issue of result.error.issues) {
        const field = issue.path[0];
        if (
          field === 'name' || field === 'email' || field === 'password' ||
          field === 'phone' || field === 'confirmPassword'
        ) {
          errors[field] ??= issue.message;
        }
      }
    }
    if (!confirmPassword) errors.confirmPassword = 'تأكيد كلمة المرور مطلوب';
    return errors;
  }

  function handleBlur(field: keyof Errors) {
    setTouched((t) => ({ ...t, [field]: true }));
    setErrors(computeErrors());
  }

  function validate() {
    const e = computeErrors();
    setHasSubmitted(true);
    setErrors(e);
    setServerErrors(undefined);
    return Object.keys(e).length === 0;
  }

  // Keep the submit affordance aligned with the shared schema without
  // mutating form state. Phone and city are optional; non-empty values
  // still have to satisfy the same shared constraints as the API.
  const isFormIncomplete =
    !schema ||
    !schema.safeParse({ name, email, password, phone, city, confirmPassword }).success ||
    !confirmPassword;

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!validate()) return;
    const redirectTo = getSafeRedirectPath(from, ROUTES.dashboard);
    register(
      { name: name.trim(), email: email.trim(), password, phone: phone || undefined, city: city || undefined, redirectTo, ...(turnstileToken ? { turnstileToken } : {}) },
      {
        // UX-FIX P-REG-2: "email already in use" / "phone already in
        // use" arrive as a plain BadRequestError (400, general
        // `message`, not Zod field-level `errors`) — auth.service.ts's
        // register() throws before it ever gets to Zod, so
        // parsed.fieldErrors is empty for this case and the field-level
        // FormFields below stayed blank. useRegister's own onError still
        // shows the toast (same pattern as useCreateAd + AdForm — the
        // toast is the immediate signal, the field message is where to
        // actually look). This just additionally points at the specific
        // input so the user doesn't have to guess which of email/phone
        // was the duplicate.
        //
        // Switches on parsed.code (EMAIL_ALREADY_EXISTS /
        // PHONE_ALREADY_EXISTS — see errorCodes.ts), not on the Arabic
        // message text: this used to compare
        // parsed.message.includes('البريد الإلكتروني'), which could never
        // match because auth.service.ts's register() sent an English
        // message ('Email already in use') that errorParser.ts only
        // translated to Arabic starting from a status-code fallback —
        // never containing that exact Arabic substring. The field-specific
        // error silently never fired; only the generic toast did.
        onError: (err) => {
          if (isTurnstileEnabled) {
            setTurnstileToken(null);
            setTurnstileResetKey((k) => k + 1);
          }
          const parsed = parseApiError(err);
          setServerErrors(parsed.fieldErrors);
          if (parsed.code === 'EMAIL_ALREADY_EXISTS') {
            setErrors((prev) => ({ ...prev, email: parsed.message }));
          } else if (parsed.code === 'PHONE_ALREADY_EXISTS') {
            setErrors((prev) => ({ ...prev, phone: parsed.message }));
          }
        },
      },
    );
  }

  return (
    <form ref={formRef} onSubmit={handleSubmit} noValidate className="space-y-5">
      <AuthField label="الاسم الكامل" htmlFor="name" icon={User} required error={fieldError('name')}>
        <Input id="name" autoComplete="name" value={name}
          onChange={(e) => setName(e.target.value)} onBlur={() => handleBlur('name')} placeholder="أحمد محمد" />
      </AuthField>

      <AuthField label="البريد الإلكتروني" htmlFor="email" icon={Mail} required error={fieldError('email')}>
        <Input id="email" type="email" autoComplete="email" dir="ltr" value={email}
          onChange={(e) => setEmail(e.target.value)} onBlur={() => handleBlur('email')} placeholder="example@email.com" />
      </AuthField>

      <div className="space-y-2">
        <AuthField label="كلمة المرور" htmlFor="password" icon={Lock} iconOnLeft required error={fieldError('password')}
          hint="8 أحرف على الأقل">
          <PasswordInput id="password" autoComplete="new-password" dir="ltr" value={password}
            onChange={(e) => setPassword(e.target.value)} onBlur={() => handleBlur('password')} placeholder="••••••••" />
        </AuthField>
        {strength && (
          <div className="space-y-1" aria-live="polite">
            <div
              role="meter"
              aria-valuemin={0}
              aria-valuemax={4}
              aria-valuenow={strengthScore}
              aria-label="قوة كلمة المرور"
              className="flex gap-1"
            >
              {[0, 1, 2, 3].map((i) => (
                <span
                  key={i}
                  aria-hidden="true"
                  className={`h-1.5 flex-1 rounded-full transition-colors ${
                    i < Math.max(strengthScore, 1) ? strength.bar : 'bg-muted'
                  }`}
                />
              ))}
            </div>
            <p className={`text-xs ${strength.text}`}>قوة كلمة المرور: {strength.label}</p>
          </div>
        )}
      </div>

      <AuthField label="تأكيد كلمة المرور" htmlFor="confirmPassword" icon={LockKeyhole} iconOnLeft required error={fieldError('confirmPassword')}>
        <PasswordInput id="confirmPassword" autoComplete="new-password" dir="ltr" value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)} onBlur={() => handleBlur('confirmPassword')} placeholder="••••••••" />
      </AuthField>

      <AuthField label="رقم الهاتف" htmlFor="phone" icon={Phone} error={fieldError('phone')} hint="اختياري">
        <Input id="phone" type="tel" autoComplete="tel" dir="ltr" value={phone}
          onChange={(e) => setPhone(e.target.value)} onBlur={() => handleBlur('phone')} placeholder="05xxxxxxxx" />
      </AuthField>

      {/*
        AUDIT-FIX auth#5: was a raw <select> with hand-rolled Tailwind
        classes — visually close but not identical to the other 4
        FormField/Input fields in this same form, and skipped FormField
        entirely (no aria-describedby wiring). Every other <select> in
        the app already goes through this same shadcn Select
        (ProductForm, ServiceListingForm, BecomeStoreOwnerCard, ...);
        this was the one native holdout.
      */}
      {/* Kept on plain FormField (not AuthField): the reference design
          has no city field to match, and a select's trigger isn't a
          text input the icon-in-field treatment was designed around
          (no separate leading-icon slot to align with a floating
          label the same way). Height/radius still matched to the rest
          of the form so it doesn't look out of place beside them. */}
      <FormField label="المدينة" htmlFor="city" hint="اختياري">
        <Select value={city} onValueChange={setCity}>
          <SelectTrigger id="city" className="h-12 rounded-2xl border-[var(--color-border)]">
            <SelectValue placeholder="اختر مدينتك" />
          </SelectTrigger>
          <SelectContent>
            {CITIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
          </SelectContent>
        </Select>
      </FormField>

      <TurnstileWidget key={turnstileResetKey} onToken={setTurnstileToken} />

      <p className="text-center text-xs leading-relaxed text-[var(--color-text-muted)]">
        بإنشاء حساب (بالبريد أو عبر Google) فأنت توافق على{' '}
        <IntentPrefetchLink href={ROUTES.terms} className="font-semibold underline underline-offset-2" prefetch={false}>شروط الاستخدام</IntentPrefetchLink>
        {' '}و{' '}
        <IntentPrefetchLink href={ROUTES.privacy} className="font-semibold underline underline-offset-2" prefetch={false}>سياسة الخصوصية</IntentPrefetchLink>.
      </p>

      {/*
        REG-UX-01: while the validation schema chunk is still loading
        (up to ~4s on first visit - see the TBT-REGISTER-01 comment
        above) the submit button was simply disabled with no visible
        reason. Show it in its loading state instead so the disabled
        window reads as "preparing", not "broken".
      */}
      <Button type="submit" size="lg" className="mt-2 h-12 w-full rounded-2xl text-card-title font-bold" disabled={isFormIncomplete || isPending || (isTurnstileEnabled && !turnstileToken)} loading={!schema || isPending} loadingText={isPending ? 'جارٍ التسجيل...' : 'جارٍ التجهيز...'}>
        إنشاء الحساب
      </Button>

      <AuthDivider />

      <GoogleAuthButton label="التسجيل باستخدام Google" />

      <p className="text-center text-sm-tight text-[var(--color-text-muted)]">
        لديك حساب بالفعل؟{' '}
        <IntentPrefetchLink href={loginHref} className="font-bold text-[var(--color-primary-strong)] hover:underline" prefetch={false}>تسجيل الدخول</IntentPrefetchLink>
      </p>
    </form>
  );
}
