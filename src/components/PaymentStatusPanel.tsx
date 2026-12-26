"use client";

import { Button } from '@/components/ui/button';
import {
  PaymentFrontendStatus,
  getFriendlyPaymentStateContent,
} from '@/lib/payment/payment-state';
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle,
  Clock,
  Loader2,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import React from 'react';

interface PaymentStatusPanelProps {
  status: PaymentFrontendStatus;
  isPolling: boolean;
  timedOut: boolean;
  errorCode?: string;
  errorReason?: string;
  onManualCheck?: () => void;
  onRetry?: () => void;
  className?: string;
}

const STATUS_META: Record<
  PaymentFrontendStatus,
  {
    icon: React.ReactNode;
    iconBg: string;
    iconRing: string;
    titleColor: string;
    bodyColor: string;
    containerBg: string;
    containerBorder: string;
  }
> = {
  success: {
    icon: <CheckCircle className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />,
    iconBg: 'bg-emerald-100 dark:bg-emerald-500/10',
    iconRing: 'border-emerald-200 dark:border-emerald-500/20',
    titleColor: 'text-emerald-800 dark:text-emerald-300',
    bodyColor: 'text-emerald-700 dark:text-emerald-100/80',
    containerBg: 'bg-emerald-50 dark:bg-emerald-900/20',
    containerBorder: 'border-emerald-200 dark:border-emerald-500/25',
  },
  processing: {
    icon: <Loader2 className="h-4 w-4 text-blue-600 dark:text-blue-400 animate-spin" />,
    iconBg: 'bg-blue-100 dark:bg-blue-500/10',
    iconRing: 'border-blue-200 dark:border-blue-500/20',
    titleColor: 'text-blue-800 dark:text-blue-300',
    bodyColor: 'text-blue-700 dark:text-blue-100/80',
    containerBg: 'bg-blue-50 dark:bg-blue-900/20',
    containerBorder: 'border-blue-200 dark:border-blue-500/25',
  },
  failed: {
    icon: <XCircle className="h-4 w-4 text-red-600 dark:text-red-400" />,
    iconBg: 'bg-red-100 dark:bg-red-500/10',
    iconRing: 'border-red-200 dark:border-red-500/20',
    titleColor: 'text-red-800 dark:text-red-300',
    bodyColor: 'text-red-700 dark:text-red-100/80',
    containerBg: 'bg-red-50 dark:bg-red-900/20',
    containerBorder: 'border-red-200 dark:border-red-500/25',
  },
  banking_issue: {
    icon: <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />,
    iconBg: 'bg-amber-100 dark:bg-amber-500/10',
    iconRing: 'border-amber-200 dark:border-amber-500/20',
    titleColor: 'text-amber-800 dark:text-amber-300',
    bodyColor: 'text-amber-700 dark:text-amber-100/80',
    containerBg: 'bg-amber-50 dark:bg-amber-900/20',
    containerBorder: 'border-amber-200 dark:border-amber-500/25',
  },
  verification_pending: {
    icon: <Clock className="h-4 w-4 text-amber-600 dark:text-amber-400" />,
    iconBg: 'bg-amber-100 dark:bg-amber-500/10',
    iconRing: 'border-amber-200 dark:border-amber-500/20',
    titleColor: 'text-amber-800 dark:text-amber-300',
    bodyColor: 'text-amber-700 dark:text-amber-100/80',
    containerBg: 'bg-amber-50 dark:bg-amber-900/20',
    containerBorder: 'border-amber-200 dark:border-amber-500/25',
  },
  duplicate_pending_refund: {
    icon: <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />,
    iconBg: 'bg-amber-100 dark:bg-amber-500/10',
    iconRing: 'border-amber-200 dark:border-amber-500/20',
    titleColor: 'text-amber-800 dark:text-amber-300',
    bodyColor: 'text-amber-700 dark:text-amber-100/80',
    containerBg: 'bg-amber-50 dark:bg-amber-900/20',
    containerBorder: 'border-amber-200 dark:border-amber-500/25',
  },
  captured_pending_review: {
    icon: <AlertCircle className="h-4 w-4 text-blue-600 dark:text-blue-400" />,
    iconBg: 'bg-blue-100 dark:bg-blue-500/10',
    iconRing: 'border-blue-200 dark:border-blue-500/20',
    titleColor: 'text-blue-800 dark:text-blue-300',
    bodyColor: 'text-blue-700 dark:text-blue-100/80',
    containerBg: 'bg-blue-50 dark:bg-blue-900/20',
    containerBorder: 'border-blue-200 dark:border-blue-500/25',
  },
  refunded: {
    icon: <XCircle className="h-4 w-4 text-slate-600 dark:text-slate-400" />,
    iconBg: 'bg-slate-100 dark:bg-slate-500/10',
    iconRing: 'border-slate-200 dark:border-slate-500/20',
    titleColor: 'text-slate-800 dark:text-slate-300',
    bodyColor: 'text-slate-700 dark:text-slate-100/80',
    containerBg: 'bg-slate-50 dark:bg-slate-900/20',
    containerBorder: 'border-slate-200 dark:border-slate-500/25',
  },
  refund_denied: {
    icon: <XCircle className="h-4 w-4 text-rose-600 dark:text-rose-400" />,
    iconBg: 'bg-rose-100 dark:bg-rose-500/10',
    iconRing: 'border-rose-200 dark:border-rose-500/20',
    titleColor: 'text-rose-800 dark:text-rose-300',
    bodyColor: 'text-rose-700 dark:text-rose-100/80',
    containerBg: 'bg-rose-50 dark:bg-rose-900/20',
    containerBorder: 'border-rose-200 dark:border-rose-500/25',
  },
};

export function PaymentStatusPanel({
  status,
  isPolling,
  timedOut,
  errorCode,
  errorReason,
  onManualCheck,
  onRetry,
  className = '',
}: PaymentStatusPanelProps) {
  const content = getFriendlyPaymentStateContent(status, errorCode, errorReason);
  const meta = STATUS_META[status];

  const showRetry = status === 'failed' || status === 'banking_issue';
  const showCheckStatus =
    !isPolling &&
    (status === 'processing' ||
      status === 'verification_pending' ||
      status === 'banking_issue');

  return (
    <AnimatePresence mode="wait">
      <motion.div
        key={status}
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -8 }}
        transition={{ duration: 0.22, ease: 'easeOut' }}
        className={`rounded-2xl border ${meta.containerBg} ${meta.containerBorder} p-4 space-y-2.5 ${className}`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`flex-shrink-0 w-8 h-8 rounded-lg flex items-center justify-center border ${meta.iconBg} ${meta.iconRing}`}
            >
              {meta.icon}
            </div>
            <div className="min-w-0">
              <p className={`text-sm font-bold ${meta.titleColor}`}>
                {content.title}
              </p>
              {isPolling && status !== 'success' && (
                <p className="text-[10px] text-slate-500 dark:text-white/40 mt-0.5 font-medium">
                  Checking automatically…
                </p>
              )}
            </div>
          </div>

        </div>

        <div className="space-y-1 pl-1">
          {(timedOut && content.timeoutMessage
            ? [content.timeoutMessage]
            : content.lines
          ).map((line, i) => (
            <p key={i} className={`text-xs leading-relaxed ${meta.bodyColor}`}>
              {line}
            </p>
          ))}
        </div>

        {(showCheckStatus || (showRetry && status === 'banking_issue')) && (
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            {showCheckStatus && onManualCheck && (
              <Button
                size="sm"
                variant="outline"
                onClick={onManualCheck}
                className="h-8 text-xs font-semibold border-slate-300 dark:border-white/20 bg-white dark:bg-white/5 hover:bg-slate-100 dark:hover:bg-white/10 text-slate-800 dark:text-white gap-1.5"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Check Payment Status
              </Button>
            )}
            {showRetry && onRetry && status === 'banking_issue' && (
              <Button
                size="sm"
                variant="ghost"
                onClick={onRetry}
                className="h-8 text-xs font-semibold text-slate-600 dark:text-white/60 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/10"
              >
                Try Again Later
              </Button>
            )}
          </div>
        )}
      </motion.div>
    </AnimatePresence>
  );
}
