import type { CapacitorConfig } from '@capacitor/cli';

const DEFAULT_SERVER_URL = 'https://adtu-itms.vercel.app';
const rawServerUrl = process.env.CAPACITOR_SERVER_URL?.trim();
const serverUrl = rawServerUrl || DEFAULT_SERVER_URL;
const isHttp = serverUrl.startsWith('http://');

const config: CapacitorConfig = {
  appId: 'in.edu.adtu.itms',
  appName: 'COOL ITMS',
  webDir: 'capacitor-web',
  server: {
    url: serverUrl,
    cleartext: isHttp,
    androidScheme: 'https',
    errorPath: 'offline.html',
    allowNavigation: [
      'adtu-itms.vercel.app',
      '*.vercel.app',
      'accounts.google.com',
      '*.firebaseapp.com',
      '*.razorpay.com',
      'api.razorpay.com',
      'checkout.razorpay.com',
    ],
  },
  android: {
    backgroundColor: '#0c101d',
    allowMixedContent: false,
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 1500,
      launchAutoHide: true,
      backgroundColor: '#0c101d',
      showSpinner: false,
      androidScaleType: 'CENTER_CROP',
    },
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#0c101d',
      overlaysWebView: false,
    },
    FirebaseAuthentication: {
      skipNativeAuth: true,
      providers: ['google.com'],
    },
    PushNotifications: {
      presentationOptions: ['badge', 'sound', 'alert'],
    },
  },
};

export default config;
