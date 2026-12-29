import { getDriverById, getUsersByRole, getValidFcmTokensForUsers } from '@/domains/identity';
import { adminDb, messaging } from '@/lib/firebase-admin';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { getSupabaseServer } from '@/lib/supabase-server';
import { NextResponse } from 'next/server';
import { z } from 'zod';

const IssueFieldsSchema = z.object({
  busId: z.string().trim().min(1).max(100),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
  severity: z.enum(['low', 'medium', 'high']).optional().default('medium'),
});

const ReportBusIssueSchema = z.object({
  busId: z.string().min(1).max(100).optional(),
  title: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
  severity: z.enum(['low', 'medium', 'high']).optional(),
  issueData: z.record(z.string(), z.unknown()).optional(),
});

export const POST = withSecurity(
  async (_request, { auth, body }) => {
    const driverUid = auth.uid;

    if (!adminDb) {
      return NextResponse.json({ error: 'Issue reporting unavailable' }, { status: 500 });
    }

    const driverData = await getDriverById(driverUid);
    if (!driverData) {
      return NextResponse.json({ error: 'Driver not found' }, { status: 404 });
    }

    // H4 FIX: Always enforce strict Zod schema validation even when nested under legacy `issueData`
    const rawIssue = (body as any).issueData ?? body;
    const parsedIssue = IssueFieldsSchema.safeParse(rawIssue);
    if (!parsedIssue.success) {
      return NextResponse.json(
        { error: 'Valid busId, title, description, and severity are required' },
        { status: 400 }
      );
    }
    const issueFields = parsedIssue.data;

    // Bus binding: active trip bus, or assigned bus, or valid fleet bus (for reserved drivers)
    const supabase = getSupabaseServer();
    const { data: activeTrip } = await supabase
      .from('active_trips')
      .select('bus_id')
      .eq('driver_id', driverUid)
      .eq('status', 'active')
      .gt('expires_at', new Date().toISOString())
      .maybeSingle();

    if (activeTrip) {
      if (activeTrip.bus_id !== issueFields.busId) {
        return NextResponse.json(
          { error: 'You can only report issues for your active trip bus' },
          { status: 403 }
        );
      }
    } else {
      const assignedBus = driverData.busId || (driverData as any).assignedBusId || null;
      if (assignedBus && assignedBus !== issueFields.busId) {
        return NextResponse.json(
          { error: 'You can only report issues for your assigned bus' },
          { status: 403 }
        );
      }
      const { data: busRow } = await supabase
        .from('buses')
        .select('id')
        .eq('id', issueFields.busId)
        .maybeSingle();
      if (!busRow) {
        return NextResponse.json({ error: 'Bus not found' }, { status: 404 });
      }
    }

    const issueWithDriver = {
      ...issueFields,
      driverUid,
      driverName: driverData.fullName || driverData.name || 'Unknown Driver',
      status: 'reported',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const issueRef = await adminDb.collection('bus_issues').add(issueWithDriver);

    try {
      const moderators = await getUsersByRole('moderator');
      const moderatorIds = moderators.map((m) => m.uid);

      if (moderatorIds.length > 0) {
        const tokenRecords = await getValidFcmTokensForUsers(moderatorIds);
        const moderatorTokens = tokenRecords.map((t) => t.token);

        if (moderatorTokens.length > 0) {
          await messaging.sendEachForMulticast({
            notification: {
              title: 'Bus Issue Reported',
              body: `Driver ${issueWithDriver.driverName} reported an issue with bus ${issueFields.busId}: ${issueFields.title}`,
            },
            tokens: moderatorTokens,
            android: {
              priority: 'high' as const,
              notification: { channelId: 'bus_alerts', sound: 'default' },
            },
            webpush: {
              headers: { Urgency: 'high' },
              notification: {
                title: 'Bus Issue Reported',
                body: `Driver ${issueWithDriver.driverName} reported an issue with bus ${issueFields.busId}: ${issueFields.title}`,
                icon: '/icons/icon-192x192.png',
                badge: '/icons/icon-72x72.png',
              },
              fcmOptions: { link: '/moderator/notifications' },
            },
          });
        }
      }
    } catch (fcmError) {
      console.error('Error sending FCM notifications to moderators:', fcmError);
    }

    return NextResponse.json({
      success: true,
      message: 'Bus issue reported successfully',
      issueId: issueRef.id,
    });
  },
  {
    requiredRoles: ['driver'],
    schema: ReportBusIssueSchema,
    rateLimit: RateLimits.CREATE,
  }
);
