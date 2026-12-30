"use client";

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/auth-context';
import { useToast } from '@/contexts/toast-context';
import { Loader2, Mail, MessageSquare, Send, User } from 'lucide-react';
import { useState } from 'react';

interface FeedbackModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function FeedbackModal({ isOpen, onClose }: FeedbackModalProps) {
  const { currentUser, userData } = useAuth();
  const { addToast } = useToast();
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const maxChars = 2000;
  const trimmedMessage = message.trim();
  const characterCount = message.length;
  const isValidLength = trimmedMessage.length > 0 && characterCount <= maxChars;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();

    if (!currentUser) {
      addToast('Please sign in to submit feedback', 'error');
      return;
    }

    if (!trimmedMessage) {
      addToast('Please enter your feedback message.', 'error');
      return;
    }

    setSubmitting(true);

    try {
      const token = await currentUser.getIdToken();

      const response = await fetch('/api/feedback', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify({
          idToken: token,
          message: trimmedMessage,
        }),
      });

      const result = await response.json();

      if (response.ok) {
        setMessage('');
        onClose();
        setTimeout(() => {
          addToast('Feedback received. Thank you for helping us improve.', 'success');
        }, 100);
      } else {
        addToast(result.error || 'Failed to submit feedback', 'error');
      }
    } catch (error) {
      console.error('Error submitting feedback:', error);
      addToast('Network error. Please try again.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      handleSubmit(e as unknown as React.FormEvent);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        overlayClassName="z-[10000]"
        onOpenAutoFocus={(e) => e.preventDefault()}
        className="z-[10001] w-[calc(100%-2rem)] max-w-[calc(100%-2rem)] sm:max-w-[480px] p-0 gap-0 overflow-hidden bg-white dark:bg-[#0f1219] border border-rose-200/80 dark:border-blue-500/25 rounded-2xl shadow-lg shadow-rose-950/5 dark:shadow-2xl"
      >
        {/* Clean Soft Header */}
        <div className="px-5 sm:px-6 py-4 bg-slate-50/90 dark:bg-white/[0.03] border-b border-slate-200/80 dark:border-white/10">
          <DialogHeader className="text-left space-y-0">
            <div className="flex items-center gap-3 pr-6">
              <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 border border-blue-200/70 dark:bg-blue-500/15 dark:text-blue-400 dark:border-blue-500/30 flex items-center justify-center shrink-0">
                <MessageSquare className="h-5 w-5" />
              </div>
              <div className="min-w-0 text-left">
                <DialogTitle className="text-base sm:text-lg font-semibold text-slate-900 dark:text-white leading-tight text-left">
                  Send feedback
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 text-left">
                  Share your thoughts, suggestions, or report issues
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>
        </div>

        {/* Form Content */}
        <form onSubmit={handleSubmit} className="px-5 sm:px-6 py-5 space-y-4">
          {/* Name Field */}
          <div className="space-y-1.5">
            <label
              htmlFor="feedback-name"
              className="text-xs font-medium text-slate-600 dark:text-slate-300 flex items-center gap-1.5"
            >
              <User className="h-3.5 w-3.5 text-slate-400" />
              Your name
            </label>
            <Input
              id="feedback-name"
              value={userData?.fullName || userData?.name || ''}
              placeholder="Not available"
              readOnly
              disabled
              className="h-10 bg-slate-50 dark:bg-white/[0.04] border-slate-200 dark:border-white/10 text-slate-700 dark:text-slate-300 text-sm rounded-xl cursor-not-allowed disabled:opacity-90"
            />
          </div>

          {/* Email Field */}
          <div className="space-y-1.5">
            <label
              htmlFor="feedback-email"
              className="text-xs font-medium text-slate-600 dark:text-slate-300 flex items-center gap-1.5"
            >
              <Mail className="h-3.5 w-3.5 text-slate-400" />
              Email address
            </label>
            <Input
              id="feedback-email"
              value={userData?.email || ''}
              placeholder="Not available"
              readOnly
              disabled
              className="h-10 bg-slate-50 dark:bg-white/[0.04] border-slate-200 dark:border-white/10 text-slate-700 dark:text-slate-300 text-sm rounded-xl cursor-not-allowed disabled:opacity-90"
            />
          </div>

          {/* Message Field */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label
                htmlFor="feedback-message"
                className="text-xs font-medium text-slate-600 dark:text-slate-300 flex items-center gap-1.5"
              >
                <MessageSquare className="h-3.5 w-3.5 text-slate-400" />
                Your message
                <span className="text-rose-500">*</span>
              </label>
              <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500">
                {characterCount}/{maxChars}
              </span>
            </div>
            <Textarea
              id="feedback-message"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Write your feedback here..."
              rows={4}
              maxLength={maxChars}
              className="min-h-[112px] max-h-[180px] bg-white dark:bg-white/[0.04] border-slate-200 dark:border-white/10 text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 resize-none text-sm leading-relaxed rounded-xl focus-visible:ring-1 focus-visible:ring-blue-500/40 focus-visible:border-blue-500 transition-colors"
              required
            />
            <p className="hidden sm:block text-[11px] text-slate-400 dark:text-slate-500 text-right">
              Press <kbd className="px-1.5 py-0.5 bg-slate-100 dark:bg-white/10 border border-slate-200 dark:border-white/10 rounded text-slate-600 dark:text-slate-300 font-mono text-[10px]">Ctrl</kbd>+<kbd className="px-1.5 py-0.5 bg-slate-100 dark:bg-white/10 border border-slate-200 dark:border-white/10 rounded text-slate-600 dark:text-slate-300 font-mono text-[10px]">Enter</kbd> to send
            </p>
          </div>

          {/* Action Buttons */}
          <div className="flex items-center gap-3 pt-1">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={submitting}
              className="flex-1 h-10 bg-white hover:bg-slate-50 border-slate-200 text-slate-700 dark:bg-white/5 dark:hover:bg-white/10 dark:border-white/10 dark:text-slate-200 rounded-xl text-sm font-medium cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={submitting || !isValidLength}
              className="flex-1 h-10 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-medium text-sm shadow-xs transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {submitting ? (
                <span className="flex items-center justify-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Sending...
                </span>
              ) : (
                <span className="flex items-center justify-center gap-2">
                  <Send className="h-4 w-4" />
                  Submit feedback
                </span>
              )}
            </Button>
          </div>
        </form>

        {/* Subtle Footer */}
        <div className="px-5 sm:px-6 py-3 bg-slate-50/70 dark:bg-white/[0.02] border-t border-slate-200/70 dark:border-white/10">
          <p className="text-[11px] text-slate-500 dark:text-slate-400 text-center">
            Your feedback helps improve the university bus service.
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
