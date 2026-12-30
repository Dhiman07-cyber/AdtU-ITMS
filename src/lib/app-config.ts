export const isProduction =
    process.env.NODE_ENV === 'production' ||
    process.env.VERCEL_ENV === 'production' ||
    process.env.NEXT_PUBLIC_VERCEL_ENV === 'production';

export const APP_NAME = isProduction ? "ADTU-ITMS" : "ITMS-Dev";
export const APP_ICON = "/adtu-itms-logo.png";

export interface SystemConfig {
    appName: string;
    busFee: {
        amount: number;
        updatedAt?: string;
        updatedBy?: string;
        version?: number;
        history?: any[];
    };
    paymentExport?: {
        startYear: number;
        interval: number;
    };
    academicYearEnd?: string;
    renewalReminder?: string;
    renewalDeadline?: string;
    softBlock?: string;
    hardBlock?: string;
    version?: string;
    [key: string]: any;
}

let cachedConfig: SystemConfig | null = null;
let cacheTimestamp = 0;
let inFlightConfigPromise: Promise<SystemConfig> | null = null;
const CACHE_TTL = 10 * 60 * 1000; // 10 minutes
const SS_CONFIG_KEY = 'adtu_system_config_cache';

export async function fetchSystemConfig(forceRefresh = false): Promise<SystemConfig> {
    if (!forceRefresh && cachedConfig && (Date.now() - cacheTimestamp < CACHE_TTL)) {
        return cachedConfig;
    }

    if (!forceRefresh && typeof window !== 'undefined') {
        try {
            const raw = sessionStorage.getItem(SS_CONFIG_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed?.config && parsed?.ts && (Date.now() - parsed.ts < CACHE_TTL)) {
                    cachedConfig = parsed.config;
                    cacheTimestamp = parsed.ts;
                    return cachedConfig!;
                }
            }
        } catch {}
    }

    if (!forceRefresh && inFlightConfigPromise) {
        return inFlightConfigPromise;
    }

    const promise = (async () => {
        try {
            const res = await fetch('/api/settings/system-config', {
                cache: forceRefresh ? 'no-store' : 'default',
            });
            if (!res.ok) throw new Error('Failed to fetch system config');
            const data = await res.json();
            cachedConfig = data.config;
            cacheTimestamp = Date.now();
            if (typeof window !== 'undefined' && cachedConfig) {
                try {
                    sessionStorage.setItem(SS_CONFIG_KEY, JSON.stringify({ config: cachedConfig, ts: cacheTimestamp }));
                } catch {}
            }
            return cachedConfig!;
        } finally {
            inFlightConfigPromise = null;
        }
    })();

    inFlightConfigPromise = promise;
    return promise;
}

export function getCachedSystemConfig(): SystemConfig | null {
    if (cachedConfig && (Date.now() - cacheTimestamp < CACHE_TTL)) {
        return cachedConfig;
    }
    return null;
}

export function invalidateSystemConfigCache(): void {
    cachedConfig = null;
    cacheTimestamp = 0;
    inFlightConfigPromise = null;
    if (typeof window !== 'undefined') {
        try {
            sessionStorage.removeItem(SS_CONFIG_KEY);
        } catch {}
    }
}

export function updateSystemConfigCache(patch: Partial<SystemConfig>): void {
    if (!cachedConfig) {
        invalidateSystemConfigCache();
        return;
    }
    const next = { ...cachedConfig, ...patch };
    cachedConfig = next;
    cacheTimestamp = Date.now();
    if (typeof window !== 'undefined') {
        try {
            sessionStorage.setItem(SS_CONFIG_KEY, JSON.stringify({ config: next, ts: cacheTimestamp }));
        } catch {}
    }
}
