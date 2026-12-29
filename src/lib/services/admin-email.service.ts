/**
 * Admin Email Service
 * 
 * Handles email notifications through the configured email provider.
 * 
 * This service is used for:
 * - Notifying admins when moderators add students
 * - Sending payment receipts
 * - Important system notifications
 */

import { getUsersByRole } from '@/domains/identity';
import { getSystemConfig } from '@/domains/admin';
import { isOriginAllowed } from '@/lib/security/api-security';
import { Resend, type Attachment } from 'resend';
import nodemailer, { type Transporter } from 'nodemailer';

const DEFAULT_PRODUCTION_APP_URL = 'https://adtu-itms.vercel.app';
const DEFAULT_APP_NAME = 'AdtU Bus Services';

/**
 * Escape HTML special characters for safe interpolation inside email templates.
 */
function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isLocalhostUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '0.0.0.0' ||
      parsed.hostname.endsWith('.local')
    );
  } catch {
    return true;
  }
}

function normalizeHttpUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

function sanitizeSubjectHeader(value: string): string {
  return String(value ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim();
}

/**
 * Resolve a public, phone-reachable base URL for links inside emails.
 * Never returns localhost or unapproved attacker-supplied X-Forwarded-Host origins.
 */
export function resolveEmailAppBaseUrl(requestOrigin?: string | null): string {
  const normalizedReqOrigin = normalizeHttpUrl(requestOrigin);
  const trustedReqOrigin =
    normalizedReqOrigin && !isLocalhostUrl(normalizedReqOrigin) && isOriginAllowed(normalizedReqOrigin)
      ? normalizedReqOrigin
      : null;

  const candidates: Array<string | null | undefined> = [
    trustedReqOrigin,
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : null,
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null,
  ];

  for (const candidate of candidates) {
    const normalized = normalizeHttpUrl(candidate);
    if (normalized && !isLocalhostUrl(normalized)) {
      return normalized;
    }
  }

  return DEFAULT_PRODUCTION_APP_URL;
}

/**
 * Fetch the admin-configured application display name from Supabase system_settings.
 */
async function resolveAppDisplayName(providedName?: string): Promise<string> {
  const trimmedProvided = providedName?.trim();
  if (trimmedProvided) return trimmedProvided;

  try {
    const systemConfig = await getSystemConfig();
    const configuredName = systemConfig?.data?.appName;
    if (typeof configuredName === 'string' && configuredName.trim().length > 0) {
      return configuredName.trim();
    }
  } catch (err) {
    console.warn('⚠️ Failed to fetch appName from system config, using fallback:', err);
  }

  return DEFAULT_APP_NAME;
}

// Environment variables
const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
const GMAIL_PASS = process.env.GMAIL_PASS;
const RESEND_API_KEY = process.env.RESEND_API_KEY;
const EMAIL_FROM = process.env.EMAIL_FROM || process.env.RESEND_FROM_EMAIL;
const EMAIL_REPLY_TO = process.env.EMAIL_REPLY_TO || 'noreply@adtu.ac.in';

let resendClient: Resend | null = null;
let gmailTransporter: Transporter | null = null;

// Check if any email provider is configured (Resend or Gmail SMTP)
const isEmailConfigured = (): boolean => {
  return !!((RESEND_API_KEY && EMAIL_FROM) || (ADMIN_EMAIL && GMAIL_PASS));
};

const getResendClient = () => {
  if (!RESEND_API_KEY || !EMAIL_FROM) {
    return null;
  }

  if (!resendClient) {
    resendClient = new Resend(RESEND_API_KEY);
  }

  return resendClient;
};

const getGmailTransporter = () => {
  if (!ADMIN_EMAIL || !GMAIL_PASS) {
    return null;
  }

  if (!gmailTransporter) {
    gmailTransporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: ADMIN_EMAIL,
        pass: GMAIL_PASS,
      },
    });
  }

  return gmailTransporter;
};

// Fallback email sending method (logs to console in development)
const sendEmailFallback = async (options: {
  to: string[];
  subject: string;
  html: string;
}) => {
  console.log('[EMAIL SERVICE] No active email provider configured (neither Resend nor Gmail SMTP). Email logged to console.');
  console.log('   Recipient count:', options.to.length);
  console.log('   Subject:', options.subject);
  console.log('   To enable real emails, configure RESEND_API_KEY or GMAIL_PASS in environment.');
  return { success: true, fallback: true };
};

const sendEmail = async (options: {
  to: string | string[];
  subject: string;
  html: string;
  attachments?: Attachment[];
}): Promise<{ success: boolean; error?: string; messageId?: string }> => {
  const recipients = Array.isArray(options.to) ? options.to : [options.to];

  // 1. Primary Strategy: Resend API
  const resend = getResendClient();
  if (resend && EMAIL_FROM) {
    try {
      const { data, error } = await resend.emails.send({
        from: EMAIL_FROM,
        to: options.to,
        replyTo: EMAIL_REPLY_TO,
        subject: options.subject,
        html: options.html,
        attachments: options.attachments,
      });

      if (error) {
        console.warn('[EMAIL SERVICE] Resend rejected send request, attempting Gmail SMTP fallback:', error.message);
      } else {
        return { success: true, messageId: data?.id };
      }
    } catch (resendErr: any) {
      console.warn('[EMAIL SERVICE] Resend threw an error, attempting Gmail SMTP fallback:', resendErr?.message);
    }
  }

  // 2. Secondary Strategy: Gmail SMTP Fallback
  const gmail = getGmailTransporter();
  if (gmail) {
    try {
      const mailOptions: any = {
        from: EMAIL_FROM || ADMIN_EMAIL,
        to: Array.isArray(options.to) ? options.to.join(', ') : options.to,
        replyTo: EMAIL_REPLY_TO || ADMIN_EMAIL,
        subject: options.subject,
        html: options.html,
      };

      if (options.attachments && options.attachments.length > 0) {
        mailOptions.attachments = options.attachments.map(att => ({
          filename: att.filename || undefined,
          content: att.content,
          path: att.path,
        }));
      }

      const info = await gmail.sendMail(mailOptions);
      return { success: true, messageId: info.messageId };
    } catch (smtpErr: any) {
      console.error('[EMAIL SERVICE] Gmail SMTP failed to send:', smtpErr);
      return { success: false, error: smtpErr?.message || 'Gmail SMTP failed to send email' };
    }
  }

  // 3. Tertiary Fallback: Development console logger
  return sendEmailFallback({
    to: recipients,
    subject: options.subject,
    html: options.html,
  });
};

export interface StudentAddedEmailData {
  // Student Details
  studentName: string;
  studentEmail: string;
  studentPhone: string;
  enrollmentId: string;
  faculty: string;
  department: string;
  semester: string;
  // Bus & Route Details
  shift: string;
  routeName: string;
  busName: string;
  pickupPoint: string;
  // Session Details
  sessionStartYear: number;
  sessionEndYear: number;
  validUntil: string;
  durationYears: number;
  // Payment Details
  paymentAmount: number;
  transactionId: string;
  // Added By
  addedBy: {
    name: string;
    employeeId: string;
    role: 'moderator' | 'admin';
  };
  // Timestamp
  addedAt: string;
}

export interface AdminEmailRecipient {
  email: string;
  name: string;
}

export interface ApplicationRejectedEmailData {
  studentName: string;
  studentEmail: string;
  reason: string;
  rejectedBy: string;
  appBaseUrl?: string;
  appName?: string;
}

export interface ApplicationApprovedEmailData {
  studentName: string;
  studentEmail: string;
  busNumber: string;
  routeName: string;
  shift: string;
  validUntil: string;
  appBaseUrl?: string;
  appName?: string;
}

/**
 * Get all admin emails from PostgreSQL
 */
export async function getAdminEmailRecipients(): Promise<AdminEmailRecipient[]> {
  try {
    const adminUsers = await getUsersByRole('admin');
    const adminRecipients: AdminEmailRecipient[] = adminUsers
      .filter((u: any) => u.email)
      .map((u: any) => ({
        email: u.email,
        name: u.name || u.fullName || 'Admin'
      }));

    // Fallback to ADMIN_EMAIL from env if no admins found
    if (adminRecipients.length === 0 && ADMIN_EMAIL) {
      adminRecipients.push({
        email: ADMIN_EMAIL,
        name: 'System Admin'
      });
    }

    return adminRecipients;
  } catch (error) {
    console.error('❌ Error fetching admin emails:', error);
    // Return env email as final fallback
    if (ADMIN_EMAIL) {
      return [{ email: ADMIN_EMAIL, name: 'System Admin' }];
    }
    return [];
  }
}

/**
 * Send email notification to admins when a moderator adds a student
 */
export async function sendStudentAddedNotification(
  adminsOrNull: AdminEmailRecipient[] | null,
  studentData: StudentAddedEmailData,
  attachment?: { content: Buffer; filename: string }
): Promise<{ success: boolean; error?: string }> {

  // If no admins provided, fetch them automatically
  let recipients = adminsOrNull;
  if (!recipients || recipients.length === 0) {
    recipients = await getAdminEmailRecipients();
  }

  if (!recipients || recipients.length === 0) {
    console.warn('⚠️ No admin recipients found for student added notification');
    return { success: false, error: 'No admin recipients' };
  }

  const adminEmails = recipients.map(a => a.email);

  // Generate the email HTML
  const emailHtml = generateStudentAddedEmailHtml(studentData);
  const subject = sanitizeSubjectHeader(`🎓 New Student Added: ${studentData.studentName} - By ${studentData.addedBy.name}`);

  try {
    const attachments: Attachment[] = attachment
      ? [{
        filename: attachment.filename,
        content: attachment.content,
        contentType: 'application/pdf',
      }]
      : [];

    const result = await sendEmail({
      to: adminEmails,
      subject,
      html: emailHtml,
      attachments,
    });

    if (!result.success) {
      return { success: false, error: result.error };
    }

    console.log('Admin notification email sent:', result.messageId || 'provider accepted');
    return { success: true };
  } catch (error: any) {
    console.error('❌ Error sending email:', error);
    return { success: false, error: error.message || 'Failed to send email' };
  }
}

/**
 * Generate the HTML email content for student added notification
 * Premium dark theme design with glassmorphism effects
 */
function generateStudentAddedEmailHtml(data: StudentAddedEmailData): string {
  const formatCurrency = (amount: number) => `₹${amount.toLocaleString('en-IN')}`;
  const formatDate = (dateStr: string) => {
    if (!dateStr) return 'N/A';
    try {
      return new Date(dateStr).toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
    } catch {
      return dateStr;
    }
  };
  const formatTime = (dateStr: string) => {
    if (!dateStr) return '';
    try {
      return new Date(dateStr).toLocaleTimeString('en-IN', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      });
    } catch {
      return '';
    }
  };

  const safeStudentName = escapeHtml(data.studentName);
  const safeEnrollmentId = escapeHtml(data.enrollmentId || 'Pending Enrollment');
  const safeStudentEmail = escapeHtml(data.studentEmail);
  const safeStudentPhone = escapeHtml(data.studentPhone || 'Not Provided');
  const safeFaculty = escapeHtml(data.faculty || 'N/A');
  const safeDepartment = escapeHtml(data.department || 'N/A');
  const safeSemester = escapeHtml(data.semester || 'N/A');
  const safeShift = escapeHtml(data.shift);
  const safeRouteName = escapeHtml(data.routeName);
  const safeBusName = escapeHtml(data.busName);
  const safePickupPoint = escapeHtml(data.pickupPoint);
  const safeTransactionId = escapeHtml(data.transactionId);
  const safeAddedByName = escapeHtml(data.addedBy.name);
  const safeAddedByEmployeeId = escapeHtml(data.addedBy.employeeId || 'Staff');

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="margin:0;padding:0;background:#0f172a;font-family:'Segoe UI','Helvetica Neue',Arial,sans-serif;color:#f8fafc;">
  <div style="background:#0f172a;padding:40px 20px;">
    <table width="100%" cellpadding="0" cellspacing="0" style="max-width:650px;margin:0 auto;background:#1e293b;border-radius:24px;border:1px solid #334155;overflow:hidden;box-shadow:0 25px 50px -12px rgba(0,0,0,0.5);">
      
      <!-- Premium Header with Gradient -->
      <tr>
        <td style="background:linear-gradient(135deg,#6366f1 0%,#a855f7 50%,#ec4899 100%);padding:35px 30px;text-align:center;">
          <div style="background:rgba(255,255,255,0.15);display:inline-block;padding:12px 28px;border-radius:16px;border:1px solid rgba(255,255,255,0.25);">
            <div style="font-size:22px;font-weight:bold;color:#fff;letter-spacing:1px;">🎓 NEW STUDENT ADDED</div>
            <div style="color:rgba(255,255,255,0.85);font-size:12px;margin-top:6px;text-transform:uppercase;letter-spacing:2px;">AdtU Bus Services</div>
          </div>
          <div style="margin-top:18px;">
            <span style="background:#22c55e;color:#fff;padding:6px 18px;border-radius:20px;font-size:11px;font-weight:700;box-shadow:0 4px 12px rgba(0,0,0,0.25);">
              ✓ REGISTRATION COMPLETE
            </span>
          </div>
        </td>
      </tr>

      <!-- Student Name Hero Card -->
      <tr>
        <td style="padding:30px 30px 0;text-align:center;">
          <div style="background:#0f172a;border-radius:16px;padding:25px;border:1px solid #334155;">
            <div style="font-size:11px;color:#94a3b8;text-transform:uppercase;letter-spacing:2px;margin-bottom:8px;">Student Name</div>
            <div style="font-size:26px;font-weight:700;color:#fff;">${safeStudentName}</div>
            <div style="font-size:13px;color:#818cf8;margin-top:6px;font-family:monospace;">${safeEnrollmentId}</div>
          </div>
        </td>
      </tr>

      <!-- Student Details Section -->
      <tr>
        <td style="padding:20px 30px;">
          <div style="background:#0f172a;border-radius:16px;padding:20px;border:1px solid #334155;">
            <div style="font-size:12px;color:#a855f7;font-weight:700;text-transform:uppercase;letter-spacing:1px;margin-bottom:15px;border-bottom:1px solid #334155;padding-bottom:10px;">👤 Student Details</div>
            <table width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;">
              <tr>
                <td style="padding:8px 0;color:#94a3b8;">Email</td>
                <td style="padding:8px 0;text-align:right;color:#4ade80;">${safeStudentEmail}</td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#94a3b8;border-top:1px solid #334155;">Phone</td>
                <td style="padding:8px 0;text-align:right;color:#fff;border-top:1px solid #334155;">${safeStudentPhone}</td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#94a3b8;border-top:1px solid #334155;">Faculty</td>
                <td style="padding:8px 0;text-align:right;color:#fff;border-top:1px solid #334155;">${safeFaculty}</td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#94a3b8;border-top:1px solid #334155;">Department</td>
                <td style="padding:8px 0;text-align:right;color:#fff;border-top:1px solid #334155;">${safeDepartment}</td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#94a3b8;border-top:1px solid #334155;">Semester</td>
                <td style="padding:8px 0;text-align:right;color:#fff;border-top:1px solid #334155;">${safeSemester}</td>
              </tr>
            </table>
          </div>
        </td>
      </tr>

      <!-- Bus & Route Section -->
      <tr>
        <td style="padding:0 30px 20px;">
          <div style="background:#0f172a;border-radius:16px;padding:20px;border:1px solid #334155;">
            <div style="font-size:12px;color:#06b6d4;font-weight:700;text-transform:uppercase;letter-spacing:1px;margin-bottom:15px;border-bottom:1px solid #334155;padding-bottom:10px;">🚌 Bus & Route Details</div>
            <table width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;">
              <tr>
                <td style="padding:8px 0;color:#94a3b8;">Shift</td>
                <td style="padding:8px 0;text-align:right;color:#fbbf24;font-weight:600;">${safeShift}</td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#94a3b8;border-top:1px solid #334155;">Route</td>
                <td style="padding:8px 0;text-align:right;color:#fff;border-top:1px solid #334155;">${safeRouteName}</td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#94a3b8;border-top:1px solid #334155;">Bus</td>
                <td style="padding:8px 0;text-align:right;color:#fff;border-top:1px solid #334155;">${safeBusName}</td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#94a3b8;border-top:1px solid #334155;">Pickup Point</td>
                <td style="padding:8px 0;text-align:right;color:#fff;border-top:1px solid #334155;">${safePickupPoint}</td>
              </tr>
            </table>
          </div>
        </td>
      </tr>

      <!-- Session & Payment KPIs -->
      <tr>
        <td style="padding:0 30px 20px;">
          <table width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td width="33%" style="padding:5px;">
                <div style="background:#0f172a;border-radius:12px;padding:18px 12px;text-align:center;border:1px solid #334155;">
                  <div style="font-size:22px;font-weight:700;color:#818cf8;">${data.durationYears}</div>
                  <div style="font-size:10px;color:#64748b;text-transform:uppercase;margin-top:4px;">YEAR${data.durationYears > 1 ? 'S' : ''}</div>
                </div>
              </td>
              <td width="34%" style="padding:5px;">
                <div style="background:#0f172a;border-radius:12px;padding:18px 12px;text-align:center;border:1px solid #334155;">
                  <div style="font-size:22px;font-weight:700;color:#4ade80;">${formatCurrency(data.paymentAmount)}</div>
                  <div style="font-size:10px;color:#64748b;text-transform:uppercase;margin-top:4px;">AMOUNT</div>
                </div>
              </td>
              <td width="33%" style="padding:5px;">
                <div style="background:#0f172a;border-radius:12px;padding:18px 12px;text-align:center;border:1px solid #334155;">
                  <div style="font-size:18px;font-weight:700;color:#f472b6;">${data.sessionStartYear}-${String(data.sessionEndYear).slice(-2)}</div>
                  <div style="font-size:10px;color:#64748b;text-transform:uppercase;margin-top:4px;">SESSION</div>
                </div>
              </td>
            </tr>
          </table>
        </td>
      </tr>

      <!-- Transaction Details -->
      <tr>
        <td style="padding:0 30px 20px;">
          <div style="background:linear-gradient(135deg,#059669 0%,#10b981 100%);border-radius:16px;padding:20px;box-shadow:0 10px 25px -5px rgba(16,185,129,0.3);">
            <div style="font-size:11px;color:rgba(255,255,255,0.7);text-transform:uppercase;letter-spacing:1px;">Payment Transaction</div>
            <div style="font-size:10px;color:rgba(255,255,255,0.6);font-family:monospace;margin-top:6px;word-break:break-all;">${safeTransactionId}</div>
            <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:12px;font-size:12px;">
              <tr>
                <td style="color:rgba(255,255,255,0.8);">Method</td>
                <td style="text-align:right;color:#fff;font-weight:600;">Offline (Verified)</td>
              </tr>
              <tr>
                <td style="color:rgba(255,255,255,0.8);padding-top:6px;">Status</td>
                <td style="text-align:right;padding-top:6px;">
                  <span style="background:#fff;color:#059669;padding:2px 10px;border-radius:12px;font-size:10px;font-weight:700;">✓ APPROVED</span>
                </td>
              </tr>
              <tr>
                <td style="color:rgba(255,255,255,0.8);padding-top:6px;">Valid Until</td>
                <td style="text-align:right;color:#fff;font-weight:600;padding-top:6px;">${formatDate(data.validUntil)}</td>
              </tr>
            </table>
          </div>
        </td>
      </tr>

      <!-- Added By Section -->
      <tr>
        <td style="padding:0 30px 25px;">
          <div style="background:linear-gradient(135deg,#7c3aed 0%,#a855f7 100%);border-radius:16px;padding:18px 20px;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td>
                  <div style="font-size:10px;color:rgba(255,255,255,0.7);text-transform:uppercase;letter-spacing:1px;">Added & Approved By</div>
                  <div style="font-size:16px;font-weight:700;color:#fff;margin-top:4px;">${safeAddedByName}</div>
                  <div style="font-size:12px;color:rgba(255,255,255,0.8);margin-top:2px;">${safeAddedByEmployeeId}</div>
                </td>
                <td style="text-align:right;vertical-align:middle;">
                  <span style="background:rgba(255,255,255,0.2);color:#fff;padding:6px 14px;border-radius:20px;font-size:10px;font-weight:700;text-transform:uppercase;">
                    ${data.addedBy.role === 'moderator' ? '🛡️ MODERATOR' : '👑 ADMIN'}
                  </span>
                </td>
              </tr>
            </table>
          </div>
        </td>
      </tr>

      <!-- Timestamp -->
      <tr>
        <td style="padding:0 30px 20px;text-align:center;">
          <div style="font-size:11px;color:#64748b;">
            Added on <span style="color:#94a3b8;font-weight:600;">${formatDate(data.addedAt)}</span> at <span style="color:#94a3b8;font-weight:600;">${formatTime(data.addedAt)}</span>
          </div>
        </td>
      </tr>

      <!-- PDF Attachment Notice -->
      <tr>
        <td style="padding:0 30px 25px;">
          <div style="background:#0f172a;border-radius:12px;padding:15px 20px;border:1px solid #334155;text-align:center;">
            <span style="font-size:20px;">📄</span>
            <span style="color:#94a3b8;font-size:12px;margin-left:10px;">E-Receipt PDF attached with this email</span>
          </div>
        </td>
      </tr>

      <!-- Footer -->
      <tr>
        <td style="background:#020617;padding:25px 30px;text-align:center;border-top:1px solid #334155;">
          <div style="color:#64748b;font-size:11px;">This is an automated notification from</div>
          <div style="color:#818cf8;font-size:13px;font-weight:600;margin-top:4px;">AdtU Integrated Transport Management System</div>
          <div style="color:#475569;font-size:10px;margin-top:10px;">Assam down town University, Guwahati • © ${new Date().getFullYear()}</div>
        </td>
      </tr>

    </table>
  </div>
</body>
</html>
  `;
}

/**
 * Send email notification to student when their application is rejected
 */
export async function sendApplicationRejectedNotification(
  data: ApplicationRejectedEmailData
): Promise<{ success: boolean; error?: string }> {

  if (!data.studentEmail) {
    console.warn('⚠️ No student email provided for rejection notification');
    return { success: false, error: 'No student email' };
  }

  const appName = await resolveAppDisplayName(data.appName);
  const appBaseUrl = resolveEmailAppBaseUrl(data.appBaseUrl);

  // Generate the email HTML
  const emailHtml = generateApplicationRejectedEmailHtml({
    ...data,
    appName,
    appBaseUrl,
  });
  const subject = sanitizeSubjectHeader(`Application Status Update: ${appName}`);

  try {
    const result = await sendEmail({
      to: data.studentEmail,
      subject,
      html: emailHtml,
    });

    if (!result.success) {
      return { success: false, error: result.error };
    }

    console.log('Application rejection email sent:', result.messageId || 'provider accepted');
    return { success: true };
  } catch (error: any) {
    console.error('❌ Error sending rejection email:', error);
    return { success: false, error: error.message || 'Failed to send email' };
  }
}

/**
 * Send email notification to student when their application is approved
 */
export async function sendApplicationApprovedNotification(
  data: ApplicationApprovedEmailData
): Promise<{ success: boolean; error?: string }> {

  if (!data.studentEmail) {
    console.warn('⚠️ No student email provided for approval notification');
    return { success: false, error: 'No student email' };
  }

  const appName = await resolveAppDisplayName(data.appName);
  const appBaseUrl = resolveEmailAppBaseUrl(data.appBaseUrl);

  // Generate the email HTML
  const emailHtml = generateApplicationApprovedEmailHtml({
    ...data,
    appName,
    appBaseUrl,
  });
  const subject = sanitizeSubjectHeader(`🎉 Application Approved: ${appName}`);

  try {
    const result = await sendEmail({
      to: data.studentEmail,
      subject,
      html: emailHtml,
    });

    if (!result.success) {
      return { success: false, error: result.error };
    }

    console.log('Application approval email sent:', result.messageId || 'provider accepted');
    return { success: true };
  } catch (error: any) {
    console.error('❌ Error sending approval email:', error);
    return { success: false, error: error.message || 'Failed to send email' };
  }
}

/**
 * Generate the HTML email content for application rejection
 * Clean, modern, mobile-friendly design with non-italic reason and dynamic Supabase app name.
 */
function generateApplicationRejectedEmailHtml(data: ApplicationRejectedEmailData): string {
  const appName = escapeHtml(data.appName || DEFAULT_APP_NAME);
  const studentName = escapeHtml(data.studentName || 'Student');
  const reason = escapeHtml(data.reason || 'Please review your submitted details and try again.');
  const baseUrl = resolveEmailAppBaseUrl(data.appBaseUrl);
  const reapplyUrl = `${baseUrl}/apply/form?reapply=true`;
  const productionReapplyUrl = `${DEFAULT_PRODUCTION_APP_URL}/apply/form?reapply=true`;
  const hasSeparateDevOrigin = baseUrl !== DEFAULT_PRODUCTION_APP_URL;

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Application status update - ${appName}</title>
</head>
<body style="margin:0;padding:0;background-color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;color:#111827;-webkit-font-smoothing:antialiased;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#ffffff;">
    <tr>
      <td align="center" style="padding:24px 20px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;">

          <!-- Header -->
          <tr>
            <td style="padding:0 0 20px;border-bottom:1px solid #e5e7eb;">
              <div style="font-size:13px;font-weight:700;color:#475569;margin-bottom:12px;">
                ${appName}
              </div>
              <h1 style="margin:0 0 6px;font-size:22px;font-weight:700;color:#0f172a;line-height:1.3;">
                Application not approved
              </h1>
              <p style="margin:0;font-size:14px;color:#64748b;line-height:1.5;">
                Update regarding your recent ${appName} application
              </p>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:24px 0 0;">
              <p style="margin:0 0 14px;font-size:15px;font-weight:600;color:#0f172a;">
                Dear ${studentName},
              </p>

              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#475569;">
                Thank you for submitting your application for ${appName}. After reviewing your request, our team was unable to approve it at this time due to the reason below.
              </p>

              <!-- Reason (non-italic, sentence case) -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:24px;background-color:#fef2f2;border-left:3px solid #dc2626;border-radius:6px;">
                <tr>
                  <td style="padding:14px 16px;">
                    <div style="font-size:12px;font-weight:700;color:#991b1b;margin-bottom:6px;">
                      Reason for rejection
                    </div>
                    <div style="font-size:14px;font-weight:500;color:#7f1d1d;font-style:normal;line-height:1.6;white-space:pre-line;">${reason}</div>
                  </td>
                </tr>
              </table>

              <!-- Primary CTA -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center" style="padding-bottom:${hasSeparateDevOrigin ? '12px' : '8px'};">
                    <a href="${reapplyUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#dc2626;color:#ffffff;padding:13px 28px;text-decoration:none;border-radius:8px;font-weight:600;font-size:14px;">
                      ${hasSeparateDevOrigin ? 'Re-apply in dev' : 'Re-apply now'}
                    </a>
                  </td>
                </tr>
                ${hasSeparateDevOrigin ? `
                <tr>
                  <td align="center" style="padding-bottom:8px;">
                    <a href="${productionReapplyUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#ffffff;color:#0f172a;padding:10px 22px;text-decoration:none;border-radius:8px;font-weight:600;font-size:13px;border:1px solid #cbd5e1;">
                      Open in production app
                    </a>
                  </td>
                </tr>
                ` : ''}
              </table>

              <!-- Fallback Plain Link -->
              <p style="margin:16px 0 0;font-size:12px;color:#64748b;text-align:center;line-height:1.5;">
                If the button does not work, copy and open this link:<br>
                <a href="${reapplyUrl}" style="color:#dc2626;word-break:break-all;text-decoration:underline;">${reapplyUrl}</a>
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:20px 0 0;text-align:center;font-size:11px;color:#94a3b8;line-height:1.5;">
              This is an automated notification. Please do not reply directly to this email.<br>
              © ${new Date().getFullYear()} ${appName} · Assam down town University
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `;
}

/**
 * Generate the HTML email content for application approval
 */
function generateApplicationApprovedEmailHtml(data: ApplicationApprovedEmailData): string {
  const appName = escapeHtml(data.appName || DEFAULT_APP_NAME);
  const studentName = escapeHtml(data.studentName || 'Student');
  const busNumber = escapeHtml(data.busNumber);
  const routeName = escapeHtml(data.routeName);
  const shift = escapeHtml(data.shift);
  const validUntil = escapeHtml(data.validUntil);
  const baseUrl = resolveEmailAppBaseUrl(data.appBaseUrl);

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="margin:0;padding:0;background:#f8fafc;font-family:'Segoe UI','Helvetica Neue',Arial,sans-serif;color:#1e293b;">
  <div style="background:#f0fdf4;padding:40px 20px;">
    <table width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:24px;overflow:hidden;box-shadow:0 10px 15px -3px rgba(0,0,0,0.1);border:1px solid #dcfce7;">
      
      <!-- Header -->
      <tr>
        <td style="background:linear-gradient(135deg,#10b981 0%,#059669 100%);padding:40px 20px;text-align:center;">
          <div style="font-size:28px;font-weight:bold;color:#ffffff;letter-spacing:1px;text-transform:uppercase;">Application Approved!</div>
          <div style="color:rgba(255,255,255,0.9);font-size:12px;margin-top:6px;letter-spacing:2px;font-weight:600;text-transform:uppercase;">${appName}</div>
        </td>
      </tr>

      <!-- Content -->
      <tr>
        <td style="padding:40px 30px;">
          <div style="font-size:20px;font-weight:700;margin-bottom:20px;">Welcome aboard, ${studentName}!</div>
          
          <p style="font-size:16px;line-height:1.6;color:#475569;margin-bottom:30px;">
            We are pleased to inform you that your application for ${appName} has been <strong>approved</strong>. Your digital bus pass is now active and ready to use.
          </p>

          <div style="background:#f8fafc;border-radius:16px;padding:25px;border:1px solid #e2e8f0;margin-bottom:30px;">
            <div style="font-size:12px;color:#059669;font-weight:800;text-transform:uppercase;letter-spacing:1px;margin-bottom:15px;border-bottom:1px solid #e2e8f0;padding-bottom:10px;">🚌 Your Service Details</div>
            <table width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;">
              <tr>
                <td style="padding:10px 0;color:#64748b;">Assigned Bus</td>
                <td style="padding:10px 0;text-align:right;font-weight:700;color:#1e293b;">${busNumber}</td>
              </tr>
              <tr>
                <td style="padding:10px 0;color:#64748b;border-top:1px solid #f1f5f9;">Route Name</td>
                <td style="padding:10px 0;text-align:right;font-weight:700;color:#1e293b;border-top:1px solid #f1f5f9;">${routeName}</td>
              </tr>
              <tr>
                <td style="padding:10px 0;color:#64748b;border-top:1px solid #f1f5f9;">Operating Shift</td>
                <td style="padding:10px 0;text-align:right;font-weight:700;color:#10b981;border-top:1px solid #f1f5f9;text-transform:capitalize;">${shift}</td>
              </tr>
              <tr>
                <td style="padding:10px 0;color:#64748b;border-top:1px solid #f1f5f9;">Valid Until</td>
                <td style="padding:10px 0;text-align:right;font-weight:700;color:#1e293b;border-top:1px solid #f1f5f9;">${validUntil}</td>
              </tr>
            </table>
          </div>

          <div style="text-align:center;">
            <a href="${baseUrl}/student" style="background:#10b981;color:#ffffff;padding:16px 32px;text-decoration:none;border-radius:12px;font-weight:700;font-size:15px;display:inline-block;box-shadow:0 4px 10px rgba(16,185,129,0.3);">VIEW DIGITAL BUS PASS</a>
          </div>
          
          <div style="margin-top:40px;padding-top:25px;border-top:1px solid #f1f5f9;font-size:13px;color:#64748b;">
            Best regards,<br>
            <strong>${appName} Team</strong><br>
            Assam down town University
          </div>
        </td>
      </tr>

      <!-- Footer -->
      <tr>
        <td style="background:#f8fafc;padding:25px 30px;text-align:center;font-size:11px;color:#94a3b8;border-top:1px solid #f1f5f9;">
          This is an automated notification. Please do not reply directly to this email.<br>
          © ${new Date().getFullYear()} ${appName} · Assam down town University
        </td>
      </tr>

    </table>
  </div>
</body>
</html>
  `;
}

export default {
  sendStudentAddedNotification,
  sendApplicationRejectedNotification,
  sendApplicationApprovedNotification,
  getAdminEmailRecipients,
};
