
import { getBusById } from '@/domains/fleet';
import { getDriverById } from '@/domains/identity';
import {
	addFeedback,
	checkDuplicate,
	checkRateLimit, // Changed from writeFeedback
	cleanupOldFeedback,
	FeedbackEntry,
	generateAutoDeleteTimestamp,
	generateFeedbackId,
	readFeedback,
	readFeedbackPaginated,
	sanitizeMessage,
	updateRateLimit,
	validateMessage
} from '@/lib/feedback-utils';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { NextRequest,NextResponse } from 'next/server';

/**
 * POST /api/feedback
 * Submit feedback (student & driver only)
 */
export async function POST(request: NextRequest) {
  try {
    // M3 FIX: Use verifyApiAuth so suspended drivers are rejected fail-closed
    const auth = await verifyApiAuth(request, ['student', 'driver']);
    if (!auth.authenticated) return auth.response;

    const distRl = await applyRateLimit(createRateLimitId(auth.uid, 'feedback-post'), RateLimits.CREATE);
    if (!distRl.allowed) {
      return NextResponse.json({ error: 'Too many requests. Please wait.' }, { status: 429, headers: distRl.headers });
    }

    const body = await request.json();
    const { message } = body;

    const userId = auth.uid;
    const userRole = auth.role;

    const { getByUid } = await import('@/domains/student');
    let userData: any = null;

    // Get user data based on role
    if (userRole === 'student') {
      userData = await getByUid(userId) as Record<string, any> | null;
    } else if (userRole === 'driver') {
      userData = await getDriverById(userId);
    }

    if (!userData) {
      return NextResponse.json(
        { error: 'Only students and drivers can submit feedback' },
        { status: 403 }
      );
    }

    // Validate message
    const validation = validateMessage(message);
    if (!validation.valid) {
      return NextResponse.json(
        { error: validation.error },
        { status: 400 }
      );
    }

    // Check rate limit
    const rateLimit = checkRateLimit(userId);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: `You can send feedback again in ${rateLimit.minutesLeft} minutes.` },
        { status: 429 }
      );
    }

    // Check for duplicate (async check against Firestore)
    const sanitized = sanitizeMessage(message);
    const publicId = userData.enrollmentId || userData.driverId || userData.employeeId || 'N/A';

    const isDuplicate = await checkDuplicate(publicId, sanitized);
    if (isDuplicate) {
      return NextResponse.json(
        { error: 'You have already submitted this feedback recently' },
        { status: 400 }
      );
    }

    // Get bus info if available
    let bus_id = userData.busId || null;
    let bus_plate = null;

    if (bus_id) {
      try {
        const busData = await getBusById(bus_id);
        if (busData) {
          bus_plate = busData.plateNumber || null;
        }
      } catch (e) {
        console.error('Error fetching bus info for feedback:', e);
      }
    }

    // Create new feedback entry
    const newEntry: FeedbackEntry = {
      id: generateFeedbackId(),
      user_id: publicId,
      name: userData.fullName || userData.name || 'Unknown',
      email: userData.email || auth.email || 'N/A',
      role: userRole as 'student' | 'driver',
      message: sanitized,
      created_at: new Date().toISOString(),
      read: false,
      auto_delete_at: generateAutoDeleteTimestamp(),
      profile_url: userData.profilePhotoUrl || userData.profile_url || null,
      bus_id: bus_id,
      bus_plate: bus_plate
    };

    // Add to Firestore
    await addFeedback(newEntry);

    // Update rate limit
    updateRateLimit(auth.uid);

    console.log('✅ Feedback submitted:', {
      id: newEntry.id,
      user_id: publicId,
      role: userRole
    });

    return NextResponse.json(
      {
        success: true,
        data: newEntry
      },
      { status: 201, headers: distRl.headers }
    );

  } catch (error: any) {
    console.error('❌ Error submitting feedback:', error);
    return NextResponse.json(
      { error: 'Failed to submit feedback. Please try again.' },
      { status: 500 }
    );
  }
}

/**
 * GET /api/feedback
 * List feedback (admin & active moderator only)
 */
export async function GET(request: NextRequest) {
  try {
    // M3 FIX: Use verifyApiAuth so suspended moderators are blocked fail-closed
    const auth = await verifyApiAuth(request, ['admin', 'moderator']);
    if (!auth.authenticated) return auth.response;

    const rl = await applyRateLimit(createRateLimitId(auth.uid, 'feedback-list'), RateLimits.READ);
    if (!rl.allowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rl.headers });
    }

    // Read feedback from Firestore (F-ADM-03: clamp page/limit, remove destructive GET cleanup, fix page >= 2 double-slice)
    const { searchParams } = new URL(request.url);
    const rawPage = Number.parseInt(searchParams.get('page') || '1', 10);
    const rawLimit = Number.parseInt(searchParams.get('limit') || '25', 10);
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;
    const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 100) : 25;
    const query = searchParams.get('q') || '';
    const from = searchParams.get('from');
    const to = searchParams.get('to');

    const hasFilters = Boolean(query || from || to);
    let entries: FeedbackEntry[];
    let total: number;

    if (!hasFilters) {
      const result = await readFeedbackPaginated(page, limit);
      entries = result.entries;
      total = result.total;
    } else {
      entries = await readFeedback();
      total = entries.length;
    }

    let filtered = entries;
    if (query) {
      const lowerQuery = query.toLowerCase();
      filtered = filtered.filter(entry =>
        entry.name.toLowerCase().includes(lowerQuery) ||
        entry.email.toLowerCase().includes(lowerQuery) ||
        entry.message.toLowerCase().includes(lowerQuery) ||
        entry.user_id.toLowerCase().includes(lowerQuery)
      );
    }

    if (from) {
      const fromDate = new Date(from);
      filtered = filtered.filter(entry => new Date(entry.created_at) >= fromDate);
    }
    if (to) {
      const toDate = new Date(to);
      toDate.setHours(23, 59, 59, 999);
      filtered = filtered.filter(entry => new Date(entry.created_at) <= toDate);
    }

    filtered.sort((a, b) =>
      new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );

    const paginatedEntries = hasFilters
      ? filtered.slice((page - 1) * limit, page * limit)
      : filtered;

    return NextResponse.json({
      success: true,
      total: hasFilters ? filtered.length : total,
      page,
      limit,
      items: paginatedEntries
    });

  } catch (error: any) {
    console.error('❌ Error fetching feedback:', error);
    return NextResponse.json(
      { error: 'Failed to fetch feedback' },
      { status: 500 }
    );
  }
}
