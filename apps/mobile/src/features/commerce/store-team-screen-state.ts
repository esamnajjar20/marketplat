export function storeTeamScreenState(ownerId: string | undefined, hasToken: boolean, restoring: boolean, storeId: string | undefined) {
  return {
    state: restoring ? 'loading' : ownerId && hasToken ? 'team' : 'sign-in',
    key: JSON.stringify([ownerId, storeId]),
  };
}
