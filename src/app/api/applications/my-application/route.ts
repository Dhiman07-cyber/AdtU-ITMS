import { getLatestRejectedApplication, getMyApplication } from '@/domains/application';
import { adminAuth } from '@/lib/firebase-admin';
import { NextRequest,NextResponse } from 'next/server';

export async function GET(request: NextRequest) {
  try {
    const token = request.headers.get('Authorization')?.replace('Bearer ', '');
    if (!token) {
      return NextResponse.json({ application: null, rejectedApplication: null, authenticated: false });
    }

    const decodedToken = await adminAuth.verifyIdToken(token);
    const uid = decodedToken.uid;

    const application = await getMyApplication(uid);
    const rejectedApplication = application ? null : await getLatestRejectedApplication(uid);

    return NextResponse.json({ application, rejectedApplication, authenticated: true });
  } catch (error: any) {
    return NextResponse.json({ application: null, rejectedApplication: null, authenticated: false });
  }
}
