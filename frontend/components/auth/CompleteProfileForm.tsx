'use client';

import { signalNavigationStart } from '@/components/shared/NavigationProgress';

/**
 * CompleteProfileForm — FEAT-GOOGLE-COMPLETE-PROFILE.
 *
 * Shown at /complete-profile right after a brand-new Google signup
 * (see authController.googleCallback's redirect and
 * ProfileCompletionGate.tsx). Collects exactly the two things a
 * Google signup never provides: a confirmed name (pre-filled from the
 * Google profile, editable) and a city (Google never supplies one at
 * all, unlike local registration where RegisterForm already asks for
 * it — optionally — up front).
 *
 * Deliberately reuses the existing PATCH /users/me (via
 * useUpdateProfile) instead of a dedicated endpoint — the backend
 * clears needsProfileCompletion the moment a city is submitted
 * through that same route (see usersService.updateMe's own comment),
 * so no new backend surface was needed for this form specifically.
 * City is optional (the owner-approved change): the server clears
 * needsProfileCompletion once a non-empty name is saved, so "لاحقًا"
 * saves the name alone and leaves the page.
 */
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/shared/ui/Button';
import { Input } from '@/components/shared/ui/Input';
import { FormField } from '@/components/shared/forms/FormField';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/shared/ui/Select';
import { useAuthStore, selectUser } from '@/store/auth.store';
import { useUpdateProfile } from '@/hooks/mutations/useUpdateProfile';
import { CITIES, ROUTES } from '@/lib/constants';

interface Errors {
  name?: string;
  city?: string;
}

export function CompleteProfileForm() {
  const user = useAuthStore(selectUser);
  const updateProfile = useUpdateProfile();
  const router = useRouter();

  const [name, setName] = useState(user?.name ?? '');
  const [city, setCity] = useState('');
  const [errors, setErrors] = useState<Errors>({});

  // SW-COMPLETE-PROFILE-SYNC-01: seed the name field from the store
  // exactly once, whenever the user object first becomes available.
  //
  // The common flow after a Google signup is: backend redirects to
  // /complete-profile, this component mounts immediately, and
  // AuthHydrationProvider's /auth/refresh hasn't finished yet — so
  // `user` is null on first render and the original
  // `useState(user?.name ?? '')` seeds an empty string. When the
  // refresh resolves and the store populates, the form did not pick up
  // the name. The user's own Google-displayed name was supposed to be
  // pre-filled (per this file's own doc comment) and wasn't — they had
  // to re-type it.
  //
  // A ref (not state) for the "already synced" flag avoids an extra
  // render on the seed. If the user starts typing before the store
  // resolves, the seed still overwrites — that's the correct tradeoff:
  // the user cannot have typed a meaningful name in the 100-500ms
  // before /auth/refresh returns, and the alternative (losing the
  // pre-fill) is the bug we're 
  const didSeedNameRef = useRef(Boolean(user?.name));
  useEffect(() => {
    if (didSeedNameRef.current) return;
    if (!user?.name) return;
    didSeedNameRef.current = true;
    // previously setName(user.name)
    // unconditionally. The file's own comment assumed refresh resolves
    // in 100-500ms, but on a 3G Gaza connection it can take 5-10s —
    // enough for the user to start typing. If they already typed
    // something, keep it; only fill the field when it's still empty.
    setName((current) => (current.trim() === '' ? user.name : current));
  }, [user?.name]);

  function fieldError(field: keyof Errors): string | undefined {
    return errors[field];
  }

  function validate(): boolean {
    const next: Errors = {};
    const trimmedName = name.trim();
    if (trimmedName.length < 2) next.name = 'الاسم يجب أن يكون حرفين على الأقل';
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  function submit(withCity: boolean) {
    if (updateProfile.isPending || !validate()) return;

    // useUpdateProfile already shows a success/error toast — this
    // form only needs to react to success by leaving the page.
    updateProfile.mutate(
      { name: name.trim(), ...(withCity && city ? { city } : {}) },
      { onSuccess: () => { signalNavigationStart(ROUTES.home); router.replace(ROUTES.home); } }
    );
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    submit(true);
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5" noValidate>
      <FormField label="الاسم الكامل" htmlFor="name" error={fieldError('name')} required>
        <Input
          id="name"
          dir="auto"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="اسمك الكامل"
          className="h-12 rounded-2xl border-border"
          autoComplete="name"
        />
      </FormField>

      <FormField label="المدينة (اختياري)" htmlFor="city">
        <Select value={city} onValueChange={setCity}>
          <SelectTrigger id="city" className="h-12 rounded-2xl border-border">
            <SelectValue placeholder="اختر مدينتك" />
          </SelectTrigger>
          <SelectContent>
            {CITIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
          </SelectContent>
        </Select>
      </FormField>

      <Button type="submit" className="h-12 w-full rounded-2xl text-card-title font-bold" disabled={updateProfile.isPending} loading={updateProfile.isPending} loadingText="جارٍ الحفظ...">
        متابعة
      </Button>
      <Button type="button" variant="outline" className="h-12 w-full rounded-2xl" disabled={updateProfile.isPending} onClick={() => submit(false)}>
        متابعة دون حفظ المدينة
      </Button>
    </form>
  );
}
