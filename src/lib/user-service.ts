import { Capacitor } from '@capacitor/core';
import { auth } from '@/lib/firebase';
import {
	GoogleAuthProvider,
	signInWithCredential,
	signInWithPopup,
	signOut
} from 'firebase/auth';

// Export types from the new types file
export type { Driver,Moderator,Student,User } from '@/lib/types';
export type UserRole = 'admin' | 'moderator' | 'driver' | 'student';

/**
 * Safe ID token getter that retries if IndexedDB is in transient closing/hidden state
 */
export async function getSafeIdToken(user: any, forceRefresh = false, retries = 3, delayMs = 300): Promise<string> {
  if (!user || typeof user.getIdToken !== 'function') return '';
  try {
    return await user.getIdToken(forceRefresh);
  } catch (err: any) {
    const msg = (err?.message || '').toLowerCase();
    const isTransient = msg.includes('closing') || msg.includes('hidden') || err?.code === 'auth/internal-error';
    if (isTransient && retries > 0) {
      await new Promise(r => setTimeout(r, delayMs));
      return getSafeIdToken(user, forceRefresh, retries - 1, delayMs * 1.5);
    }
    throw err;
  }
}

/**
 * Check whether the native Capacitor FirebaseAuthentication plugin is available.
 * Guards against SSR, standard web/PWA browsers, and older APKs that do not yet
 * include the native plugin binary (since server.url serves live web code).
 */
function isNativeFirebaseAuthAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    Capacitor.isNativePlatform() &&
    Capacitor.isPluginAvailable('FirebaseAuthentication')
  );
}

function isTransientIndexedDbError(err: any): boolean {
  const msg = (err?.message || '').toLowerCase();
  return msg.includes('closing') || msg.includes('hidden') || err?.code === 'auth/internal-error';
}

function isNativeSignInCancelled(error: unknown): boolean {
  const err = error as { code?: string | number; message?: string } | null;
  const code = String(err?.code ?? '').toLowerCase();
  const message = String(err?.message ?? '').toLowerCase();
  return (
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request' ||
    code === '12501' ||
    code === '16' ||
    code.includes('cancel') ||
    message.includes('cancel')
  );
}

/**
 * Resilient signInWithPopup wrapper that retries on transient IndexedDB lock / pagehide
 */
async function safeSignInWithPopup(authInstance: any, provider: GoogleAuthProvider, retries = 2, delayMs = 400): Promise<any> {
  try {
    return await signInWithPopup(authInstance, provider);
  } catch (err: any) {
    if (isTransientIndexedDbError(err) && retries > 0) {
      await new Promise(r => setTimeout(r, delayMs));
      return safeSignInWithPopup(authInstance, provider, retries - 1, delayMs * 1.5);
    }
    throw err;
  }
}

/**
 * Resilient signInWithCredential wrapper that retries on transient IndexedDB lock / pagehide
 */
async function safeSignInWithCredential(authInstance: any, credential: any, retries = 2, delayMs = 400): Promise<any> {
  try {
    return await signInWithCredential(authInstance, credential);
  } catch (err: any) {
    if (isTransientIndexedDbError(err) && retries > 0) {
      await new Promise(r => setTimeout(r, delayMs));
      return safeSignInWithCredential(authInstance, credential, retries - 1, delayMs * 1.5);
    }
    throw err;
  }
}

// Function to sign in a user with Google (client-safe)
export async function signInWithGoogle() {
  try {
    let result: any;

    if (isNativeFirebaseAuthAvailable()) {
      // Use native Android/iOS account picker (Credential Manager on Android)
      // with skipNativeAuth: true so Firebase JS SDK remains the single session owner.
      const { FirebaseAuthentication } = await import('@capacitor-firebase/authentication');
      const nativeResult = await FirebaseAuthentication.signInWithGoogle({
        skipNativeAuth: true,
      });
      const idToken = nativeResult?.credential?.idToken;
      if (!idToken) {
        throw new Error('Native Google Sign-In did not return an ID token.');
      }
      const credential = GoogleAuthProvider.credential(idToken);
      result = await safeSignInWithCredential(auth, credential);
    } else {
      const provider = new GoogleAuthProvider();
      result = await safeSignInWithPopup(auth, provider);
    }

    const user = result.user;

    // Look up user in PostgreSQL via secure API endpoint (client-safe)
    // Fail CLOSED on transient server/network errors so existing provisioned users are
    // NEVER misrouted into /apply/form during a transient 5xx/429/network blip.
    let userData: any = null;
    let verifiedNotProvisioned = false;
    try {
      const token = await getSafeIdToken(user);
      const response = await fetch('/api/auth/user', {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (!response.ok) {
        return {
          success: false,
          error: 'Unable to verify your account right now. Please try again in a moment.',
        };
      }
      const json = await response.json();
      if (json.exists && json.user) {
        userData = json.user;
      } else if (json.exists === false) {
        verifiedNotProvisioned = true;
      } else {
        return {
          success: false,
          error: 'Unable to verify your account status. Please try again.',
        };
      }
    } catch (apiError) {
      console.warn('⚠️ Could not check user status via API:', apiError);
      return {
        success: false,
        error: 'Network error while verifying your account. Please check your connection and try again.',
      };
    }

    // If user found in PostgreSQL, return success
    if (userData) {
      return { success: true, user, userData };
    }

    if (!verifiedNotProvisioned) {
      return { success: false, error: 'Unable to verify account status. Please try again.' };
    }

    // User not found in PostgreSQL - create unauthUser entry for tracking
    try {
      const token = await getSafeIdToken(user);

      const response = await fetch('/api/unauth-users/create', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });

      if (!response.ok) {
        const errorData = await response.json();
        console.error('❌ Failed to create unauthUser entry:', errorData);
      }
    } catch (unauthError: any) {
      console.error('❌ Could not create unauthUser entry:', unauthError);
    }

    // Indicate that the user needs to apply for service
    return { success: true, user, needsApplication: true };
  } catch (error: any) {
    // List of error codes that are expected user behavior (not actual errors)
    const expectedUserCancellations = [
      'auth/popup-closed-by-user',
      'auth/cancelled-popup-request',
      'auth/popup-blocked'
    ];

    // Handle expected user cancellations across both web popup and native Credential Manager
    if (isNativeSignInCancelled(error)) {
      return { success: false, error: 'Sign in was cancelled' };
    }

    // Only log unexpected errors (exclude permission errors and user cancellations)
    if (!error.message?.includes('permission') &&
      error.code !== 'permission-denied' &&
      !expectedUserCancellations.includes(error.code)) {
      console.error('Error signing in with Google:', error);
    }

    // Handle specific Firebase errors
    if (error.code === 'auth/popup-blocked') {
      console.warn('⚠️ Sign-in popup was blocked by browser or ad blocker');
      return { success: false, error: 'Sign-in popup was blocked by your browser or ad blocker. Please allow popups or pause your ad blocker for this site to continue.' };
    } else if (error.code === 'auth/network-request-failed') {
      console.warn('⚠️ Network error during sign-in');
      return { success: false, error: 'Network error. Please check your connection and try again.' };
    } else if (error.code === 'auth/api-key-not-valid' || error.code === 'auth/invalid-api-key' || error.message?.includes('api-key-not-valid')) {
      console.error('❌ Firebase API Key error: The API key configuration is invalid or restricted.');
      return { success: false, error: 'Authentication service is temporarily unavailable. Please contact AdtU IT Support.' };
    }

    return { success: false, error: 'Sign-in could not be completed. Please try again.' };
  }
}

// Function to sign in a user (Google-only)
export async function signInUser() {
  return signInWithGoogle();
}

// Function to sign out a user
export async function signOutUser() {
  try {
    if (isNativeFirebaseAuthAvailable()) {
      try {
        const { FirebaseAuthentication } = await import('@capacitor-firebase/authentication');
        await FirebaseAuthentication.signOut();
      } catch (nativeSignOutError) {
        console.warn('⚠️ Could not clear native Google credential state:', nativeSignOutError);
      }
    }
    await signOut(auth);
    return { success: true };
  } catch (error) {
    console.error('Error signing out:', error);
    return { success: false, error: (error as Error).message };
  }
}