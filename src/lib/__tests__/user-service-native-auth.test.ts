import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockIsNativePlatform = vi.fn(() => false);
const mockIsPluginAvailable = vi.fn((_name: string) => false);
const mockNativeSignInWithGoogle = vi.fn();
const mockNativeSignOut = vi.fn();
const mockSignInWithPopup = vi.fn();
const mockSignInWithCredential = vi.fn();
const mockSignOut = vi.fn();
const mockCredential = vi.fn((idToken: string) => ({ providerId: 'google.com', idToken }));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => mockIsNativePlatform(),
    isPluginAvailable: (name: string) => mockIsPluginAvailable(name),
  },
}));

vi.mock('@capacitor-firebase/authentication', () => ({
  FirebaseAuthentication: {
    signInWithGoogle: (...args: unknown[]) => mockNativeSignInWithGoogle(...args),
    signOut: (...args: unknown[]) => mockNativeSignOut(...args),
  },
}));

vi.mock('@/lib/firebase', () => ({
  auth: { currentUser: null },
}));

vi.mock('firebase/auth', () => {
  class GoogleAuthProvider {
    static credential = (idToken: string) => mockCredential(idToken);
  }
  return {
    GoogleAuthProvider,
    signInWithPopup: (...args: unknown[]) => mockSignInWithPopup(...args),
    signInWithCredential: (...args: unknown[]) => mockSignInWithCredential(...args),
    signOut: (...args: unknown[]) => mockSignOut(...args),
  };
});

import { signInWithGoogle, signOutUser } from '../user-service';

const mockUser = {
  uid: 'uid-123',
  email: 'student@adtu.in',
  getIdToken: vi.fn(async () => 'firebase-id-token'),
};

describe('user-service native Android Google Sign-In', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('window', {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ exists: true, user: { uid: 'uid-123', role: 'student' } }),
      }))
    );
    mockSignInWithPopup.mockResolvedValue({ user: mockUser });
    mockSignInWithCredential.mockResolvedValue({ user: mockUser });
    mockSignOut.mockResolvedValue(undefined);
    mockNativeSignOut.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses signInWithPopup on standard web browsers', async () => {
    mockIsNativePlatform.mockReturnValue(false);
    mockIsPluginAvailable.mockReturnValue(true);

    const res = await signInWithGoogle();

    expect(res.success).toBe(true);
    expect(mockSignInWithPopup).toHaveBeenCalledTimes(1);
    expect(mockNativeSignInWithGoogle).not.toHaveBeenCalled();
    expect(mockSignInWithCredential).not.toHaveBeenCalled();
  });

  it('falls back to signInWithPopup on older APKs without the native plugin', async () => {
    mockIsNativePlatform.mockReturnValue(true);
    mockIsPluginAvailable.mockReturnValue(false);

    const res = await signInWithGoogle();

    expect(res.success).toBe(true);
    expect(mockIsPluginAvailable).toHaveBeenCalledWith('FirebaseAuthentication');
    expect(mockSignInWithPopup).toHaveBeenCalledTimes(1);
    expect(mockNativeSignInWithGoogle).not.toHaveBeenCalled();
  });

  it('uses native Credential Manager with skipNativeAuth on supported APKs', async () => {
    mockIsNativePlatform.mockReturnValue(true);
    mockIsPluginAvailable.mockReturnValue(true);
    mockNativeSignInWithGoogle.mockResolvedValue({
      credential: { idToken: 'google-native-id-token' },
    });

    const res = await signInWithGoogle();

    expect(res.success).toBe(true);
    expect(mockNativeSignInWithGoogle).toHaveBeenCalledWith({ skipNativeAuth: true });
    expect(mockCredential).toHaveBeenCalledWith('google-native-id-token');
    expect(mockSignInWithCredential).toHaveBeenCalledTimes(1);
    expect(mockSignInWithPopup).not.toHaveBeenCalled();
  });

  it('treats native account-picker cancellation as a quiet cancellation', async () => {
    mockIsNativePlatform.mockReturnValue(true);
    mockIsPluginAvailable.mockReturnValue(true);
    mockNativeSignInWithGoogle.mockRejectedValue(
      Object.assign(new Error('activity is cancelled by the user.'), { code: '16' })
    );

    const res = await signInWithGoogle();

    expect(res).toEqual({ success: false, error: 'Sign in was cancelled' });
    expect(mockSignInWithCredential).not.toHaveBeenCalled();
  });

  it('clears native credential state on signOutUser when plugin is available', async () => {
    mockIsNativePlatform.mockReturnValue(true);
    mockIsPluginAvailable.mockReturnValue(true);

    const res = await signOutUser();

    expect(res).toEqual({ success: true });
    expect(mockNativeSignOut).toHaveBeenCalledTimes(1);
    expect(mockSignOut).toHaveBeenCalledTimes(1);
  });
});
