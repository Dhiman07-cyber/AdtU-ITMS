// Import only the Firebase SDKs actually needed at boot (app + auth).
// Firestore, Storage, and Messaging are NOT eagerly bundled here because
// data is served via PostgreSQL/Supabase APIs and FCM is lazily loaded for students only.
import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserPopupRedirectResolver,
  connectAuthEmulator,
  getAuth,
  indexedDBLocalPersistence,
  initializeAuth,
} from 'firebase/auth';
import { validateAuthEmulator } from './firebase-emulator-config';

// Your web app's Firebase configuration
const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
  measurementId: process.env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID,
};

// Initialize Firebase Client SDK (App + Auth only)
let app: ReturnType<typeof getApp>;
let auth: ReturnType<typeof getAuth>;
const db: any = null;
const storage: any = null;
const messaging: any = null;

try {
  if (typeof window !== 'undefined') {
    app = !getApps().length ? initializeApp(firebaseConfig) : getApp();
    try {
      // Use indexedDBLocalPersistence with automatic fallback to browserLocalPersistence (localStorage).
      // This prevents "Database is closing/hidden" errors when browsers background or throttle IndexedDB.
      auth = initializeAuth(app, {
        persistence: [indexedDBLocalPersistence, browserLocalPersistence],
        popupRedirectResolver: browserPopupRedirectResolver,
      });
    } catch {
      auth = getAuth(app);
    }
    const emulatorHost = process.env.NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST;
    if (validateAuthEmulator(emulatorHost, firebaseConfig.projectId, process.env.NODE_ENV) && !auth.emulatorConfig) {
      connectAuthEmulator(auth, `http://${emulatorHost}`);
    }
    auth.useDeviceLanguage();
  } else {
    // Server-side environment: Client SDK services default to null (server uses firebase-admin)
    app = !getApps().length ? initializeApp(firebaseConfig) : getApp();
    auth = getAuth(app);
  }
} catch {
  app = null as any;
  auth = null as any;
}

export { app, auth, db, messaging, storage };

