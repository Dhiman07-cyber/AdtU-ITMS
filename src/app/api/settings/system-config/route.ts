import { getSystemConfig,updateSystemConfig } from '@/domains/admin';
import { getUserById } from '@/domains/identity';
import { adminAuth } from '@/lib/firebase-admin';
import { NextRequest,NextResponse } from 'next/server';

// GET: Retrieve system config from PostgreSQL (public — no sensitive data)
export async function GET(req: NextRequest) {
    try {
        const systemConfigResult = await getSystemConfig();
        const { updatedBy: _u, updatedByUid: _uid, ...publicSystemConfig } = (systemConfigResult.data || {}) as Record<string, any>;
        return NextResponse.json(
            { config: publicSystemConfig, updatedAt: systemConfigResult.updatedAt },
            {
                headers: {
                    'Cache-Control': 'public, max-age=60, stale-while-revalidate=600',
                }
            }
        );
    } catch (error: any) {
        console.error('Error fetching system config:', error);
        return NextResponse.json(
            { 
                message: 'Unstable network detected, please try again later',
                error: 'An unexpected error occurred' },
            { status: 503 }
        );
    }
}

// POST: Update system config (Admin only)
export async function POST(req: NextRequest) {
    try {
        const authHeader = req.headers.get('Authorization');
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return NextResponse.json(
                { message: 'Unauthorized' },
                { status: 401 }
            );
        }

        const token = authHeader.split('Bearer ')[1];
        const decodedToken = await adminAuth.verifyIdToken(token);
        const uid = decodedToken.uid;

        // Check if user is admin via PostgreSQL (canonical source of truth)
        const user = await getUserById(uid);
        if (!user || user.role !== 'admin') {
            return NextResponse.json(
                { message: 'Access denied. Admin only.' },
                { status: 403 }
            );
        }

        const { config: rawConfig } = await req.json();

        if (!rawConfig) {
            return NextResponse.json(
                { message: 'Invalid configuration data' },
                { status: 400 }
            );
        }

        // Force mapProvider to 'guwahati'
        rawConfig.mapProvider = 'guwahati';

        const config = rawConfig;

        // Read current config to compare changes
        const oldConfigResult = await getSystemConfig();
        const oldConfig = oldConfigResult.data;

        if (config.busFee && config.busFee.amount !== oldConfig.busFee?.amount) {
            return NextResponse.json(
                { message: 'Fee changes must use the cycle-scoped bus fee revision endpoint.', code: 'CYCLE_FEE_REVISION_REQUIRED' },
                { status: 409 }
            );
        }

        // Prepare updated config object
        const updatedConfig = {
            ...oldConfig,
            ...config,
        };

        // Save non-fee settings only. The database RPC merges this patch while
        // preserving the legacy fee JSON and the separate authoritative ledger.
        const savedConfig = await updateSystemConfig(updatedConfig, uid);

        return NextResponse.json({
            message: 'System configuration updated successfully',
            config: savedConfig
        });

    } catch (error) {
        console.error('Error updating system config:', error);
        return NextResponse.json(
            { message: 'Failed to update system configuration' },
            { status: 500 }
        );
    }
}
