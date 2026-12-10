export function sessionListKey(ownerId: string | undefined) {
  return ownerId ? `sessions:owner:${ownerId}` : 'sessions:signed-out';
}
