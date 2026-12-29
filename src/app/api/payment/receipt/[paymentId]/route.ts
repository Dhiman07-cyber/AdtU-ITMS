import { verifyApiAuth } from '@/lib/security/api-auth';
import { getModeratorPermissions } from '@/lib/security/moderator-permissions';
import { checkRateLimit,createRateLimitId } from '@/lib/security/rate-limiter';
import { paymentsSupabaseService } from '@/lib/services/payments-supabase';
import { formatReceiptCode, generateReceiptPdf } from '@/lib/services/receipt.service';
import { NextRequest,NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const maxDuration = 30;

function safeFilenamePart(value: string): string {
  return value
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80) || 'Student';
}

async function canModeratorDownloadReceipt(uid: string): Promise<boolean> {
  const permissions = await getModeratorPermissions(uid);
  return Boolean(
    permissions.payments.canApproveOfflinePayment
    || permissions.payments.canRejectOfflinePayment
  );
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ paymentId: string }> }
) {
  const { paymentId } = await params;

  if (!paymentId || paymentId.length > 128) {
    return NextResponse.json({ error: 'Invalid payment id' }, { status: 400 });
  }

  const auth = await verifyApiAuth(request, ['student', 'admin', 'moderator']);
  if (!auth.authenticated) return auth.response;

  const rateLimitId = createRateLimitId(auth.uid, 'receipt-download');
  const rateCheck = checkRateLimit(rateLimitId, 20, 60_000);
  if (!rateCheck.allowed) {
    return NextResponse.json(
      { error: 'Too many receipt download requests. Please wait.' },
      { status: 429 }
    );
  }

  try {
    const payment = await paymentsSupabaseService.getPaymentById(paymentId);
    if (!payment) {
      return NextResponse.json({ error: 'Payment record not found' }, { status: 404 });
    }

    if (auth.role === 'student' && payment.student_uid !== auth.uid) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    if (auth.role === 'moderator' && !(await canModeratorDownloadReceipt(auth.uid))) {
      return NextResponse.json({ error: 'Moderator payment permission not granted' }, { status: 403 });
    }

    if (payment.status !== 'Completed') {
      return NextResponse.json(
        { error: 'Receipt is available only after payment approval' },
        { status: 403 }
      );
    }

    const pdfBuffer = await generateReceiptPdf(payment);
    if (!pdfBuffer) {
      return NextResponse.json({ error: 'Failed to generate receipt' }, { status: 500 });
    }

    const firstName = String(payment.student_name || 'Student').trim().split(/\s+/)[0] || 'Student';
    const receiptCode = formatReceiptCode(payment);
    const safeFilename = `${safeFilenamePart(firstName)}_${safeFilenamePart(receiptCode)}.pdf`;

    return new NextResponse(new Uint8Array(pdfBuffer), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${safeFilename}"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
        Pragma: 'no-cache',
      },
    });
  } catch (err) {
    console.error('[ReceiptDownload] Unexpected error:', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Failed to generate receipt' }, { status: 500 });
  }
}
