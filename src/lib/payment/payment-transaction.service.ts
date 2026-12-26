import { createAuditEvent } from '@/domains/audit';
import { paymentsSupabaseService,type CreatePaymentInput,type PaymentRecord } from '@/lib/services/payments-supabase';
import { rupeesToPaise } from '@/lib/payment/fee-snapshot';

export interface PaymentTransaction {
  // Core Fields (Required)
  studentId: string; // Enrollment ID
  studentName: string;
  amount: number;
  paymentMethod: 'online' | 'offline' | 'manual';
  paymentId: string;
  timestamp: string; // ISO string
  userId?: string; // Firebase UID, used by newer callers
  studentUid?: string; // Firebase UID, used by Supabase-backed callers
  durationYears: number;
  validUntil: string; // ISO string - for compatibility
  status?: 'completed' | 'pending' | 'failed';
  offlineTransactionId?: string; // UPI ID or Reference ID
  sessionStartYear?: number;
  sessionEndYear?: number;

  // Extended Audit Fields (Optional - for offline/manual renewals)
  studentEmail?: string;
  studentPhone?: string;

  // Detailed Validity Tracking
  previousValidUntil?: string | null;
  newValidUntil?: string;
  previousSessionEndYear?: number;
  newSessionEndYear?: number;
  previousDurationYears?: number;
  newDurationYears?: number;

  // Detailed Approver Information (for fraud prevention)
  approvedBy?: string | {
    name: string;
    empId: string;
    userId: string;
    email: string;
    role: 'admin' | 'moderator';
  };
  approvedByDisplay?: string; // "Name (EmpId)" format

  // Request Tracking
  renewalRequestId?: string;
  requestSubmittedAt?: string | null;

  // Multiple Timestamps for Verification
  timestampMs?: number;
  approvedAtISO?: string;



  // Allow additional fields for future extensions
  [key: string]: unknown;
}

function toPaymentTransaction(payment: PaymentRecord): PaymentTransaction {
  if (rupeesToPaise(payment.amount) === null) {
    throw new Error(`Payment ${payment.payment_id} has no valid recorded amount.`);
  }
  if (payment.method !== 'Online' && payment.method !== 'Offline') {
    throw new Error(`Payment ${payment.payment_id} has no valid recorded method.`);
  }
  if (payment.currency !== 'INR') {
    throw new Error(`Payment ${payment.payment_id} has no valid INR currency record.`);
  }
  const timestamp = payment.transaction_date || payment.created_at;
  if (!timestamp || !Number.isFinite(Date.parse(timestamp))) {
    throw new Error(`Payment ${payment.payment_id} has no valid recorded transaction time.`);
  }
  if (payment.status === 'Completed' && (
    !Number.isInteger(payment.session_start_year) || (payment.session_start_year || 0) < 2000 ||
    !Number.isInteger(payment.session_end_year) || !Number.isInteger(payment.duration_years) ||
    (payment.duration_years || 0) < 1 || payment.session_end_year !== payment.session_start_year! + payment.duration_years!
  )) {
    throw new Error(`Completed payment ${payment.payment_id} has incomplete session details.`);
  }
  return {
    studentId: payment.student_id || '',
    studentName: payment.student_name || '',
    amount: payment.amount!,
    paymentMethod: payment.method === 'Online' ? 'online' : 'offline',
    paymentId: payment.payment_id,
    studentUid: payment.student_uid,
    timestamp,
    durationYears: payment.duration_years ?? 0,
    validUntil: payment.valid_until || '',
    status: payment.status?.toLowerCase() === 'completed'
      ? 'completed'
      : payment.status?.toLowerCase() === 'pending' ? 'pending' : 'failed',
    sessionStartYear: payment.session_start_year,
    sessionEndYear: payment.session_end_year,
  };
}

export class PaymentTransactionService {
  private static getApprovedBy(transaction: PaymentTransaction): CreatePaymentInput['approvedBy'] {
    if (!transaction.approvedBy || typeof transaction.approvedBy !== 'object') {
      return undefined;
    }

    return {
      type: 'Manual',
      userId: transaction.approvedBy.userId,
      empId: transaction.approvedBy.empId,
      name: transaction.approvedBy.name,
      role: transaction.approvedBy.role,
    };
  }

  private static getApproverInfo(transaction: PaymentTransaction): {
    userId: string;
    name: string;
    empId?: string;
    role: string;
  } | undefined {
    if (!transaction.approvedBy || typeof transaction.approvedBy !== 'object') {
      return undefined;
    }

    return {
      userId: transaction.approvedBy.userId,
      name: transaction.approvedBy.name,
      empId: transaction.approvedBy.empId,
      role: transaction.approvedBy.role === 'admin' ? 'Admin' : 'Moderator',
    };
  }

  private static async upsertCompletedTransaction(
    transaction: PaymentTransaction,
    method: 'Online' | 'Offline'
  ): Promise<void> {
    const approvedBy = this.getApprovedBy(transaction);
    const paymentId = await paymentsSupabaseService.upsertPayment({
      paymentId: transaction.paymentId,
      studentId: transaction.studentId,
      studentUid: transaction.userId || transaction.studentUid,
      studentName: transaction.studentName,
      amount: transaction.amount,
      method,
      status: 'Completed',
      sessionStartYear: transaction.sessionStartYear,
      sessionEndYear: transaction.sessionEndYear || transaction.newSessionEndYear,
      durationYears: transaction.durationYears,
      validUntil: transaction.validUntil ? new Date(transaction.validUntil) : undefined,
      transactionDate: transaction.timestamp ? new Date(transaction.timestamp) : new Date(),
      offlineTransactionId: transaction.offlineTransactionId,
      metadata: {
        renewalRequestId: transaction.renewalRequestId,
        previousValidUntil: transaction.previousValidUntil,
        previousSessionEndYear: transaction.previousSessionEndYear,
        approvedByDisplay: transaction.approvedByDisplay,
      },
      approvedBy,
      approvedAt: transaction.approvedAtISO ? new Date(transaction.approvedAtISO) : new Date(),
    });

    if (!paymentId) {
      throw new Error('Failed to persist completed transaction details to Supabase');
    }
  }

  /**
   * Save a transaction record - NOW WRITES TO SUPABASE (Firestore is blocked)
   * Prevents duplicates by checking for existing records first.
   */
  static async saveTransaction(transaction: PaymentTransaction): Promise<void> {
    try {
      // 1. Check if record already exists to avoid redundant creation
      const existing = await paymentsSupabaseService.getPaymentById(transaction.paymentId);
      
      // Map legacy status/method to Supabase format
      let status: 'Pending' | 'Completed' = 'Completed';
      if (transaction.status === 'pending') status = 'Pending';
      if (transaction.status === 'failed') status = 'Pending';
      
      const method: 'Online' | 'Offline' = (transaction.paymentMethod === 'online') ? 'Online' : 'Offline';

      if (existing) {
        // Pending records are already present; do not churn the ledger on retries.
        if (status === 'Pending') {
          console.log(`[PaymentTransaction] Record ${transaction.paymentId} already exists as pending, skipping.`);
          return;
        }

        if (existing.status === 'Completed' && status === 'Completed') {
          console.log(`[PaymentTransaction] Record ${transaction.paymentId} already completed, skipping.`);
          return;
        }

        if (existing.status === 'Rejected') {
          throw new Error('Cannot complete a rejected payment record');
        }

        // It exists but needs status/validity update (e.g. Pending -> Completed).
        console.log(`[PaymentTransaction] Updating existing record: ${transaction.paymentId}`);
        const updated = await paymentsSupabaseService.updatePaymentStatus(
          transaction.paymentId,
          'Completed',
          this.getApproverInfo(transaction)
        );

        if (!updated) {
          throw new Error('Payment was already processed before transaction details could be saved');
        }

        await this.upsertCompletedTransaction(transaction, method);
        return;
      }

      // 2. Create new payment in Supabase (Uses upsert internally for safety)
      const paymentId = await paymentsSupabaseService.createPayment({
        paymentId: transaction.paymentId,
        studentId: transaction.studentId,
        studentUid: transaction.userId || transaction.studentUid,
        studentName: transaction.studentName,
        amount: transaction.amount,
        method,
        status,
        sessionStartYear: transaction.sessionStartYear,
        sessionEndYear: transaction.sessionEndYear,
        durationYears: transaction.durationYears,
        validUntil: transaction.validUntil ? new Date(transaction.validUntil) : undefined,
        transactionDate: transaction.timestamp ? new Date(transaction.timestamp) : new Date(),
        offlineTransactionId: transaction.offlineTransactionId,
        approvedBy: this.getApprovedBy(transaction),
        approvedAt: transaction.approvedAtISO ? new Date(transaction.approvedAtISO) : undefined,
      });

      if (!paymentId) {
        throw new Error('Failed to save transaction to Supabase');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[PaymentTransaction] Save error:', message);
      throw error;
    }
  }

  /**
   * Check if a payment has already been processed
   * Checks Supabase (single source of truth)
   */
  static async isPaymentProcessed(paymentId: string): Promise<boolean> {
    try {
      // Check Supabase (primary source of truth)
      const supabasePayment = await paymentsSupabaseService.getPaymentById(paymentId);

      if (supabasePayment) {
        return supabasePayment.status === 'Completed';
      }

      return false;
    } catch {
      return false;
    }
  }

  /**
   * Get all transactions for a specific student from Supabase
   */
  static async getStudentTransactions(studentId: string): Promise<PaymentTransaction[]> {
    try {
      const payments = await paymentsSupabaseService.getPaymentsByStudentUid(studentId);

      return payments.map(toPaymentTransaction);
    } catch {
      return [];
    }
  }

  /**
   * Get all transactions (for admin/moderator view) from Supabase
   * Optimized to use paginated fetch for large sets
   */
  static async getAllTransactions(
    year?: number,
    month?: number,
    studentId?: string
  ): Promise<PaymentTransaction[]> {
    try {
      if (studentId) {
        let txs = await this.getStudentTransactions(studentId);
        if (year) {
          txs = txs.filter(t => new Date(t.timestamp).getFullYear() === year);
        }
        if (month) {
          txs = txs.filter(t => new Date(t.timestamp).getMonth() + 1 === month);
        }
        return txs;
      }

      const filters: { year?: number; status?: string } = { status: 'Completed' };
      if (year) filters.year = year;
      
      const result = await paymentsSupabaseService.getPaginatedPayments(filters, 1, 1000);
      const payments = result.payments;

      let transactions = payments.map(toPaymentTransaction);

      // In-memory filtering for month if provided
      if (month) {
        transactions = transactions.filter(t => new Date(t.timestamp).getMonth() + 1 === month);
      }

      return transactions;
    } catch {
      return [];
    }
  }

  /**
   * Get paginated transactions for admin view
   */
  static async getPaginatedTransactions(
    page: number = 1,
    limit: number = 50,
    filters?: {
      year?: number;
      month?: number;
      studentId?: string;
      paymentMethod?: 'online' | 'offline' | 'manual';
    }
  ): Promise<{
    transactions: PaymentTransaction[];
    total: number;
    page: number;
    totalPages: number;
  }> {
    // Construct filters for Supabase
    const dbFilters: { year?: number; method?: 'Online' | 'Offline'; status?: string } = {};
    if (filters?.year) dbFilters.year = filters.year;
    if (filters?.paymentMethod) {
      dbFilters.method = filters.paymentMethod === 'online' ? 'Online' : 'Offline';
    }

    // Filter before paginating when studentId or month is provided (Fix 94)
    if (filters?.studentId || filters?.month) {
      let candidateTransactions: PaymentTransaction[] = [];
      if (filters?.studentId) {
        candidateTransactions = await this.getStudentTransactions(filters.studentId);
        if (filters.paymentMethod) {
          candidateTransactions = candidateTransactions.filter(t => t.paymentMethod === filters.paymentMethod);
        }
        if (filters.year) {
          candidateTransactions = candidateTransactions.filter(t => new Date(t.timestamp).getFullYear() === filters.year);
        }
      } else {
        const fetchAll = await paymentsSupabaseService.getPaginatedPayments(dbFilters, 1, 1000);
        candidateTransactions = fetchAll.payments.map(toPaymentTransaction);
      }

      if (filters?.month) {
        candidateTransactions = candidateTransactions.filter(t => new Date(t.timestamp).getMonth() + 1 === filters.month);
      }

      const total = candidateTransactions.length;
      const offset = (page - 1) * limit;
      const paginated = candidateTransactions.slice(offset, offset + limit);
      const totalPages = Math.ceil(total / limit) || 1;

      return {
        transactions: paginated,
        total,
        page,
        totalPages,
      };
    }

    // Standard database-level pagination
    const result = await paymentsSupabaseService.getPaginatedPayments(dbFilters, page, limit);
    const payments = result.payments;
    const total = result.total;

    const transactions = payments.map(toPaymentTransaction);

    const totalPages = Math.ceil(total / limit) || 1;

    return {
      transactions,
      total,
      page,
      totalPages
    };
  }

  /**
   * Mark a transaction as pending for manual reconciliation.
   * Writes a detectable outbox record in PostgreSQL `audit_events` so the next
   * cron, admin scan, or reconciliation pass can identify and repair the state.
   */
  static async markTransactionPending(paymentId: string): Promise<void> {
    try {
      await createAuditEvent({
        action: 'WEBHOOK_PAYMENT_SYNC_PENDING',
        category: 'payment',
        severity: 'high',
        summary: `saveTransaction failed after Firestore commit for payment ${paymentId}; payment needs Supabase ledger entry.`,
        actor_id: 'system',
        actor_name: 'System',
        actor_role: 'admin',
        target_type: 'payment',
        target_id: paymentId,
        target_name: paymentId,
        metadata: {
          paymentId,
          error: 'saveTransaction failed after Firestore commit; payment needs Supabase ledger entry',
          recovered: false,
        }
      });
      console.warn(`[PaymentTransaction] Marked ${paymentId} as pending for reconciliation (PG audit event written).`);
    } catch (outboxErr) {
      console.error(`[PaymentTransaction] CRITICAL: Could not write audit event outbox for ${paymentId}:`, outboxErr);
    }
  }
}
