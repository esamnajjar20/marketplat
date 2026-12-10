import { describe, expect, it } from 'vitest';
import { sellerProfileEditorState } from '../seller-profile-editor-state';

const state = { restoring: false, signedIn: true, loading: false, loaded: false, error: false };
describe('seller profile editor', () => {
  it('never treats a failed or unresolved profile lookup as a new profile', () => {
    expect(sellerProfileEditorState({ ...state, error: true })).toBe('error');
    expect(sellerProfileEditorState(state)).toBe('loading');
  });
  it('shows the form after a successful lookup and sign-in after session restore', () => {
    expect(sellerProfileEditorState({ ...state, loaded: true })).toBe('form');
    expect(sellerProfileEditorState({ ...state, signedIn: false, restoring: true })).toBe('loading');
    expect(sellerProfileEditorState({ ...state, signedIn: false })).toBe('sign-in');
  });
});
