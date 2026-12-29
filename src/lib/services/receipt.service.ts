import { getSystemConfig } from '@/domains/admin';
import {
	buildDocumentPayloadFromPayment,
	DocumentCryptoService,
	generateSecureQRData,
} from '@/lib/security/document-crypto.service';
import { paymentsSupabaseService,type PaymentRecord } from '@/lib/services/payments-supabase';
import fs from 'fs';
import path from 'path';
import puppeteer,{ Browser } from 'puppeteer';
import QRCode from 'qrcode';

export type ReceiptSignatureResult = {
  ok: boolean;
  signature: string | null;
  status: 'valid_existing' | 'created' | 'race_existing' | 'invalid_existing' | 'store_failed' | 'not_completed' | 'signing_failed' | 're_signed';
};

function getApprovedByDisplay(payment: PaymentRecord): string {
  if (payment.method !== 'Offline') {
    return 'ADTU Integrated Transit Management System (ITMS)';
  }

  const approvedBy = payment.approved_by;
  if (!approvedBy) return 'ADTU ITMS System';

  if (typeof approvedBy === 'object') {
    const name = approvedBy.name || 'Staff';
    const role = approvedBy.role || 'Moderator';
    const empId = approvedBy.empId || approvedBy.userId || role;
    return `${name} (${empId})`;
  }

  return String(approvedBy);
}

function getPaymentReference(payment: PaymentRecord): string | undefined {
  return payment.razorpay_payment_id || payment.razorpay_order_id || payment.offline_transaction_id;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function asOptionalStringOrNumber(value: unknown): string | number | undefined {
  return typeof value === 'string' || typeof value === 'number' ? value : undefined;
}

// Output-encode every ledger/DB string interpolated into the Puppeteer HTML.
// student_name and friends are set at application time (pre-approval,
// attacker-influenced) and would otherwise become live markup in the renderer.
function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function getOrCreateReceiptSignature(payment: PaymentRecord): Promise<string | null> {
  const result = await ensureReceiptSignature(payment);
  return result.ok ? result.signature : null;
}

export async function ensureReceiptSignature(payment: PaymentRecord): Promise<ReceiptSignatureResult> {
  if (payment.status !== 'Completed') {
    return { ok: false, signature: null, status: 'not_completed' };
  }

  const documentPayload = buildDocumentPayloadFromPayment(payment);

  if (payment.document_signature) {
    if (DocumentCryptoService.verifyDocumentSignature(documentPayload, payment.document_signature)) {
      return { ok: true, signature: payment.document_signature, status: 'valid_existing' };
    }

    // SECURITY (FAIL-CLOSED): Never silently re-sign and overwrite an existing signature that
    // failed verification — doing so would launder a tampered database record into a valid receipt.
    console.error('[ReceiptService] SECURITY: Stored receipt signature failed verification — refusing to overwrite', {
      paymentId: payment.payment_id,
    });
    return { ok: false, signature: null, status: 'invalid_existing' };
  }

  // First-time signing: insert atomically only if still missing, and handle concurrent download races.
  try {
    const signature = DocumentCryptoService.signDocumentPayload(documentPayload);
    const stored = await paymentsSupabaseService.storeDocumentSignature(payment.payment_id, signature, {
      onlyIfMissing: true,
    });

    if (stored) {
      return { ok: true, signature, status: 'created' };
    }

    // Another concurrent download may have stored a valid signature first — re-fetch and verify it.
    const existingSig = await paymentsSupabaseService.getDocumentSignature(payment.payment_id);
    if (existingSig && DocumentCryptoService.verifyDocumentSignature(documentPayload, existingSig)) {
      return { ok: true, signature: existingSig, status: 'race_existing' };
    }

    console.error('[ReceiptService] Failed to durably store or verify receipt signature:', {
      paymentId: payment.payment_id,
    });
    return { ok: false, signature: null, status: 'store_failed' };
  } catch {
    return { ok: false, signature: null, status: 'signing_failed' };
  }
}

// Singleton browser instance for server-side PDF generation (deduplicated launch promise)
let browserInstance: Browser | null = null;
let browserLaunchPromise: Promise<Browser> | null = null;

async function getBrowser(): Promise<Browser> {
  if (browserInstance && browserInstance.connected) {
    return browserInstance;
  }
  if (!browserLaunchPromise) {
    browserLaunchPromise = puppeteer
      .launch({
        headless: true,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-accelerated-2d-canvas',
          '--disable-gpu',
        ],
      })
      .then((browser) => {
        browserInstance = browser;
        browser.once('disconnected', () => {
          if (browserInstance === browser) browserInstance = null;
        });
        return browser;
      })
      .finally(() => {
        browserLaunchPromise = null;
      });
  }
  return browserLaunchPromise;
}

export function formatReceiptCode(payment: any): string {
  const isOnline = String(payment?.method || '').toLowerCase() === 'online';
  const isRenewal = String(payment?.purpose || '').toLowerCase() === 'renewal' || Boolean(payment?.is_renewal);
  const prefix = isOnline
    ? (isRenewal ? 'ORTN' : 'OADN')
    : (isRenewal ? 'ORTF' : 'OADF');
  const rawDate = payment?.approved_at || payment?.transaction_date || payment?.created_at || Date.now();
  const year = new Date(rawDate).getFullYear() || new Date().getFullYear();
  const rawId = String(payment?.payment_id || payment?.id || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  const shortId = rawId.slice(-6) || '000000';
  return `${prefix}-${year}-${shortId}`;
}

export async function generateReceiptPdf(paymentOrId: string | PaymentRecord): Promise<Buffer | null> {
  try {
    const payment = typeof paymentOrId === 'string'
      ? await paymentsSupabaseService.getPaymentById(paymentOrId)
      : paymentOrId;

    if (!payment || payment.status !== 'Completed') {
      return null;
    }

    const signature = await getOrCreateReceiptSignature(payment);
    if (!signature) return null;

    const documentPayload = buildDocumentPayloadFromPayment(payment);
    const secureQRToken = generateSecureQRData(documentPayload, signature);
    const qrCodeDataUrl = await QRCode.toDataURL(secureQRToken, {
      errorCorrectionLevel: 'M',
      margin: 3,
      width: 200,
      color: { dark: '#000000', light: '#ffffff' },
    });

    // Load Logo
    let logoSvg = "";
    try {
      const logoPath = path.join(process.cwd(), "public", "adtu-new-logo.svg");
      if (fs.existsSync(logoPath)) {
        logoSvg = fs.readFileSync(logoPath, "utf8");
      }
    } catch (err) {
      console.warn("⚠️ Could not load logo SVG:", err);
    }

    // Format Strings
    const transactionDate = payment.transaction_date || payment.created_at || new Date().toISOString();
    const dateStr = new Date(transactionDate).toLocaleDateString("en-IN", {
      day: "2-digit", month: "short", year: "numeric"
    });
    const timeStr = new Date(transactionDate).toLocaleTimeString("en-IN", {
      hour: "2-digit", minute: "2-digit", hour12: true
    });

    const formatValidityDate = (d: string | null) => {
      if (!d) return "N/A";
      return new Date(d).toLocaleDateString("en-IN", {
        day: "2-digit", month: "short", year: "numeric"
      });
    };

    let approvedByDisplay = escapeHtml(getApprovedByDisplay(payment));
    const isOnlinePayment = String(payment.method || '').toLowerCase() === 'online';
    const paymentDetailsHtml = isOnlinePayment
      ? `
        ${payment.razorpay_payment_id ? `
        <div style="margin-top: 8px;">
          <div class="field-label">Payment ID</div>
          <div class="field-value" style="font-family: monospace; font-size: 11px;">${escapeHtml(payment.razorpay_payment_id)}</div>
        </div>` : ''}
        ${payment.razorpay_order_id ? `
        <div style="margin-top: 8px;">
          <div class="field-label">Order ID</div>
          <div class="field-value" style="font-family: monospace; font-size: 11px;">${escapeHtml(payment.razorpay_order_id)}</div>
        </div>` : ''}
        ${!payment.razorpay_payment_id && !payment.razorpay_order_id ? `
        <div style="margin-top: 8px;">
          <div class="field-label">Transaction ID</div>
          <div class="field-value" style="font-family: monospace; font-size: 11px;">${escapeHtml(payment.payment_id || 'N/A')}</div>
        </div>` : ''}
      `
      : `
        <div style="margin-top: 8px;">
          <div class="field-label">Transaction ID</div>
          <div class="field-value" style="font-family: monospace; font-size: 11px;">${escapeHtml(payment.offline_transaction_id || payment.payment_id || 'N/A')}</div>
        </div>
      `;

    let appName = 'AdtU ITMS';
    try {
      const systemConfig = await getSystemConfig();
      const configuredName = systemConfig?.data?.appName;
      if (typeof configuredName === 'string' && configuredName.trim().length > 0) {
        appName = configuredName.trim();
      }
    } catch (err) {
      console.warn('⚠️ Failed to fetch appName from system config for receipt watermark, using fallback:', err);
    }

    const watermarkYear = new Date().getFullYear();
    const watermarkSvg = `<svg xmlns='http://www.w3.org/2000/svg' width='250' height='150'><text x='50%' y='50%' font-family='sans-serif' font-weight='800' font-size='12' text-anchor='middle' alignment-baseline='middle' fill='#64748b' transform='rotate(-30 125 75)'>${escapeHtml(appName)} © ${watermarkYear}</text></svg>`;
    const watermarkDataUri = `data:image/svg+xml,${encodeURIComponent(watermarkSvg)}`;

    // Template HTML (Local fonts, fast rendering)
    const purposeLower = String(payment.purpose || '').toLowerCase();
    const orderTypeLower = String((payment as any).metadata?.order_type || '').toLowerCase();
    const isRenewal =
      purposeLower === 'renewal' ||
      purposeLower.includes('renewal') ||
      orderTypeLower === 'renewal' ||
      Boolean((payment as any).is_renewal);
    const paymentTypeLabel = isRenewal ? 'Renewal' : 'New Registration';
    const studentPhone =
      (payment as any).phone ||
      (payment as any).student_phone ||
      (payment as any).contact ||
      (payment as any).metadata?.phone ||
      'N/A';

    const leftCardPhoneHtml = isOnlinePayment
      ? `
        <div style="margin-top: 8px;">
          <div class="field-label">Phone Number</div>
          <div class="field-value">${escapeHtml(studentPhone)}</div>
        </div>`
      : '';

    const receiptHTML = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; margin: 0; padding: 0; background: #ffffff; color: #1e293b; line-height: 1.5; }
    .container { width: 100%; max-width: 800px; margin: 0 auto; padding: 40px 50px; position: relative; }
    .security-watermark { position: absolute; top: 0; left: 0; width: 100%; height: 100%; z-index: 1; opacity: 0.08; background-image: url("${watermarkDataUri}"); background-repeat: repeat; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; padding-bottom: 25px; border-bottom: 2px solid #f1f5f9; margin-bottom: 35px; position: relative; z-index: 2; }
    .brand { max-width: 280px; }
    .brand svg { height: 50px; width: auto; margin-bottom: 0px; }
    .brand-address { font-size: 10px; color: #64748b; }
    .verification-qr { display: flex; flex-direction: column; align-items: center; }
    .verification-qr img { width: 100px; height: 100px; border-radius: 8px; border: 1px solid #e2e8f0; }
    .receipt-meta { text-align: right; }
    .receipt-label { font-size: 9px; color: #64748b; text-transform: uppercase; font-weight: 700; }
    .receipt-id { font-size: 12px; font-weight: 700; font-family: monospace; }
    .title-text { font-size: 24px; font-weight: 800; margin: 0 0 30px 0; }
    .receipt-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-bottom: 30px; }
    .info-group { padding: 15px; background: #f8fafc; border-radius: 10px; border: 1px solid #e2e8f0; }
    .field-label { font-size: 8px; font-weight: 700; color: #94a3b8; text-transform: uppercase; }
    .field-value { font-size: 12px; font-weight: 600; }
    .progression-section { 
      margin: 20px 0; 
      padding: 18px 20px; 
      background: #f8fafc; 
      border-radius: 10px; 
      border: 1px solid #e2e8f0;
    }
    .progression-title { 
      font-size: 9px; 
      font-weight: 700; 
      color: #64748b; 
      text-transform: uppercase; 
      margin-bottom: 14px; 
      letter-spacing: 0.75px;
    }
    .summary-box { background: #0f172a; color: #ffffff; padding: 20px; border-radius: 12px; display: flex; justify-content: space-between; align-items: center; }
    .amount-value { font-size: 28px; font-weight: 800; }
    .validity-strip { background: #eff6ff; border-radius: 10px; padding: 12px; margin: 20px 0; font-size: 11px; color: #1e40af; border: 1px solid #dbeafe; text-align: center; }
    .footer { border-top: 1px solid #f1f5f9; padding-top: 20px; margin-top: 40px; font-size: 9px; color: #94a3b8; }
  </style>
</head>
<body>
  <div class="container">
    <div class="security-watermark"></div>
    <div class="header">
      <div class="brand">
        ${logoSvg}
        <div class="brand-address">
          Assam down town University,<br />
          Sankar Madhab Path, Gandhi Nagar,<br />
          Panikhaiti, Guwahati, Assam, India,<br />
          Pin – 781026
        </div>
      </div>
      <div class="verification-qr"><img src="${qrCodeDataUrl}" /></div>
      <div class="receipt-meta">
        <div class="receipt-label">Receipt ID</div>
        <div class="receipt-id">${escapeHtml(formatReceiptCode(payment))}</div>
        <div style="margin-top: 10px;">
          <div class="receipt-label">Date</div>
          <div class="field-value">${escapeHtml(dateStr)} | ${escapeHtml(timeStr)}</div>
        </div>
      </div>
    </div>
    <h1 class="title-text">Payment Receipt</h1>
    <div class="receipt-grid">
      <div class="info-group">
        <div class="field-label">Student</div>
        <div class="field-value" style="font-size: 14px;">${escapeHtml(payment.student_name) || 'Student'}</div>
        <div style="margin-top: 8px;">
          <div class="field-label">Enrollment ID</div>
          <div class="field-value">${escapeHtml(payment.student_id) || 'N/A'}</div>
        </div>
        ${leftCardPhoneHtml}
      </div>
      <div class="info-group">
        <div class="field-label">Method</div>
        <div class="field-value">${escapeHtml(payment.method) || 'Offline'}</div>
        ${paymentDetailsHtml}
      </div>
    </div>
    <div class="progression-section">
      <div class="progression-title">Subscription Progression</div>
      <div style="display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 20px;">
        <div>
          <div class="field-label">Payment Period</div>
          <div class="field-value">${escapeHtml(payment.session_start_year) || 'N/A'} - ${escapeHtml(payment.session_end_year) || 'N/A'}</div>
        </div>
        <div>
          <div class="field-label">Session Duration</div>
          <div class="field-value">${escapeHtml(payment.duration_years) || 1} Year(s)</div>
        </div>
        <div>
          <div class="field-label">Payment Type</div>
          <div class="field-value" style="color: #059669; display: flex; align-items: center; gap: 4px;">
            ${paymentTypeLabel}
          </div>
        </div>
      </div>
    </div>
    <div class="validity-strip">
       Service Valid Until: <strong>${formatValidityDate(payment.valid_until || null)}</strong>
    </div>
    <div class="summary-box">
      <div class="field-label" style="color: #94a3b8;">Total Amount Paid</div>
      <div class="amount-value">₹${Number(payment.amount || 0).toLocaleString('en-IN')}</div>
    </div>
    <div class="footer">
      This is a system-verified electronic receipt. © ${new Date().getFullYear()} AdtU Bus Services
    </div>
  </div>
</body>
</html>`;

    // 7. Generate PDF (block all external network requests to prevent SSRF or hangs)
    const browser = await getBrowser();
    const page = await browser.newPage();
    try {
      await page.setRequestInterception(true);
      page.on('request', (req) => {
        const url = req.url();
        if (url.startsWith('data:') || url === 'about:blank') {
          void req.continue();
        } else {
          void req.abort('blockedbyclient');
        }
      });
      await page.setContent(receiptHTML, { waitUntil: 'domcontentloaded' as any, timeout: 15_000 });
      const pdfBuffer = await page.pdf({
        format: 'A4',
        printBackground: true
      });
      return Buffer.from(pdfBuffer);
    } finally {
      await page.close();
    }
  } catch (error) {
    console.error('[ReceiptService] Receipt PDF generation failed:', error instanceof Error ? error.message : error);
    return null;
  }
}
