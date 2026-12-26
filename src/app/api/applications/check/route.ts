import { checkApplication } from '@/domains/application';
import { adminAuth } from '@/lib/firebase-admin';
import { getSupabaseServer } from '@/lib/supabase-server';
import { NextRequest, NextResponse } from 'next/server';

export async function GET(request: NextRequest) {
  try {
    const token = request.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
    if (!token) {
      return NextResponse.json(
        { hasApplication: false, authenticated: false, error: 'Missing auth token' },
        { status: 401 }
      );
    }

    let uid: string;
    try {
      const decodedToken = await adminAuth.verifyIdToken(token);
      uid = decodedToken.uid;
    } catch {
      return NextResponse.json(
        { hasApplication: false, authenticated: false, error: 'Invalid or expired auth token' },
        { status: 401 }
      );
    }

    // FIX 29: Check active student_profiles first to ignore stale fresh application rows
    const supabase = getSupabaseServer();
    const { data: student, error: studentError } = await supabase
      .from('student_profiles')
      .select('uid, status, bus_id')
      .eq('uid', uid)
      .maybeSingle();

    if (studentError) {
      console.error('Error checking student_profiles in /api/applications/check:', studentError);
      return NextResponse.json(
        { hasApplication: false, authenticated: true, error: 'Failed to verify student status' },
        { status: 500 }
      );
    }

    if (student && student.status === 'active') {
      return NextResponse.json({
        hasApplication: false,
        isActiveStudent: true,
        studentStatus: 'active',
        authenticated: true,
      });
    }

    const result = await checkApplication(uid);
    return NextResponse.json({ ...result, authenticated: true });
  } catch (error) {
    console.error('Error in /api/applications/check:', error);
    return NextResponse.json(
      { hasApplication: false, authenticated: false, error: 'Failed to check application status' },
      { status: 500 }
    );
  }
}
