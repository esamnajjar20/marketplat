export type LoginMethod = 'password' | 'google';

/** Lock both entry points synchronously, before auth can await or update React state. */
export function createLoginAttempt() {
  let active = false;
  return {
    async run(attempt: () => Promise<void>): Promise<boolean> {
      if (active) return false;
      active = true;
      try {
        await attempt();
        return true;
      } finally {
        active = false;
      }
    },
  };
}
