export function serviceRequestDetailState(id: string | undefined, owner: string | undefined, token: string | null | undefined, restoring: boolean) {
  const state = !id ? 'invalid' : restoring ? 'loading' : !owner || !token ? 'sign-in' : 'ready';
  return { state, key: JSON.stringify([id, owner]) };
}
