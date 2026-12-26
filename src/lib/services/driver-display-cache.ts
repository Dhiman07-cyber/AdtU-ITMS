export interface CachedDriverDisplay {
    uid: string;
    fullName: string;
    phone: string | null;
    profilePhotoUrl: string | null;
    joiningDate?: string | null;
    expiresAtMs: number;
}

const DRIVER_DISPLAY_TTL_MS = 60 * 1000; // 60-second L1 cache
const MAX_DRIVER_CACHE = 200;
const driverDisplayCache = new Map<string, CachedDriverDisplay>();

export function clearDriverDisplayCache(): void {
    driverDisplayCache.clear();
}

export async function getCachedDriverDisplay(driverUid: string, supabase: any): Promise<CachedDriverDisplay | null> {
    const cached = driverDisplayCache.get(driverUid);
    if (cached && Date.now() < cached.expiresAtMs) {
        return cached;
    }

    try {
        const { data: driverRow } = await supabase
            .from('driver_profiles')
            .select('uid, full_name, phone, profile_photo_url, joining_date, status')
            .eq('uid', driverUid)
            .maybeSingle();

        if (driverRow) {
            const entry: CachedDriverDisplay = {
                uid: driverRow.uid,
                fullName: driverRow.full_name || 'Driver',
                phone: driverRow.phone || null,
                profilePhotoUrl: driverRow.profile_photo_url || null,
                joiningDate: driverRow.joining_date || null,
                expiresAtMs: Date.now() + DRIVER_DISPLAY_TTL_MS,
            };

            if (driverDisplayCache.size >= MAX_DRIVER_CACHE) {
                const oldest = driverDisplayCache.keys().next().value;
                if (oldest) driverDisplayCache.delete(oldest);
            }
            driverDisplayCache.set(driverUid, entry);
            return entry;
        }
    } catch (err) {
        console.warn('Failed to query driver_profiles for driver display:', err);
    }

    return null;
}
