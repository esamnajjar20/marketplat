/** Backward-compatible root-level facade over the shared validation package. */
export {
  PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_LENGTH,
  PASSWORD_WEAK_MESSAGE,
  PASSWORD_LENGTH_MESSAGE,
  getPasswordPolicyError,
} from '../packages/contracts/src/validation/password-policy';
