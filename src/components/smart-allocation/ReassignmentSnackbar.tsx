"use client";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { AnimatePresence,motion } from "motion/react";
import { AlertCircle,Check,Clock,RotateCcw } from "lucide-react";
import { useEffect,useRef,useState } from "react";

/**
 * Revert buffer data structure for storing reassignment state
 */
import type { CanonicalShift } from '@/lib/utils/shift-utils';

export interface RevertBufferData {
  operationId: string;
  affectedStudents: Array<{
    uid: string;
    oldBusId: string;
    newBusId: string;
    oldRouteId: string;
    newRouteId: string;
    /** Original Stop Name — restored on revert */
    stop_name: string;
    /** Target Shift — shift persisted on the student after reassignment */
    shift: CanonicalShift;
    /** Original Shift — shift the student had BEFORE reassignment. Used to correctly reverse source-bus counters and restore student.shift. */
    oldShift: CanonicalShift;
  }>;
  busUpdates: Array<{
    busId: string;
    morningCountBefore: number;
    morningCountAfter: number;
    eveningCountBefore: number;
    eveningCountAfter: number;
  }>;
  timestamp: Date;
}

interface ReassignmentSnackbarProps {
  isVisible: boolean;
  studentCount: number;
  revertBuffer: RevertBufferData | null;
  onRevert: () => Promise<void>;
  onConfirm: () => void;
  onDismiss: () => void;
  autoDismissSeconds?: number;
}

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * REASSIGNMENT SNACKBAR COMPONENT
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * A beautiful, animated 120-second countdown popup that allows users to:
 * - Confirm the reassignment immediately
 * - Revert to restore the previous state
 * - Auto-dismiss after countdown (finalizes changes)
 *
 * Features:
 * - Neon blue animated progress bar
 * - Dark glassmorphism design
 * - Smooth entrance/exit animations
 * - Clear countdown timer
 */
export default function ReassignmentSnackbar({
  isVisible,
  studentCount,
  revertBuffer,
  onRevert,
  onConfirm,
  onDismiss,
  autoDismissSeconds = 120,
}: ReassignmentSnackbarProps) {
  const [secondsRemaining, setSecondsRemaining] = useState(autoDismissSeconds);
  const [isReverting, setIsReverting] = useState(false);
  const timerRef = useRef<NodeJS.Timeout | null>(null);

  // Start countdown when visible
  useEffect(() => {
    if (isVisible) {
      setSecondsRemaining(autoDismissSeconds);

      timerRef.current = setInterval(() => {
        setSecondsRemaining((prev) => {
          if (prev <= 1) {
            // Auto-confirm when timer reaches 0
            if (timerRef.current) {
              clearInterval(timerRef.current);
            }
            onConfirm();
            return 0;
          }
          return prev - 1;
        });
      }, 1000);

      return () => {
        if (timerRef.current) {
          clearInterval(timerRef.current);
        }
      };
    }
  }, [isVisible, autoDismissSeconds, onConfirm]);

  // Handle revert action
  const handleRevert = async () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
    }

    setIsReverting(true);
    try {
      await onRevert();
    } finally {
      setIsReverting(false);
      onDismiss();
    }
  };

  // Handle confirm action
  const handleConfirm = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
    }
    onConfirm();
  };

  // Calculate progress percentage
  const progressPercentage = (secondsRemaining / autoDismissSeconds) * 100;

  return (
    <AnimatePresence>
      {isVisible && (
        <motion.div
          initial={{ opacity: 0, y: 100, scale: 0.95 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 100, scale: 0.95 }}
          transition={{
            type: "spring",
            stiffness: 400,
            damping: 30,
          }}
          className="fixed bottom-6 inset-x-4 mx-auto sm:inset-x-auto sm:right-6 z-[10005] w-auto max-w-[400px] sm:w-[380px]"
        >
          {/* Main Card */}
          <div className="relative bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700/60 rounded-2xl shadow-xl shadow-slate-900/10 dark:shadow-black/40 overflow-hidden w-full">
            {/* Animated Progress Bar */}
            <div className="absolute top-0 left-0 right-0 h-1 bg-slate-200 dark:bg-zinc-800">
              <motion.div
                className="h-full bg-gradient-to-r from-blue-600 via-indigo-500 to-blue-600"
                initial={{ width: "100%" }}
                animate={{ width: `${progressPercentage}%` }}
                transition={{ duration: 1, ease: "linear" }}
              />
            </div>

            {/* Content */}
            <div className="p-4 pt-5">
              {/* Header */}
              <div className="flex items-center justify-between gap-3 mb-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-blue-600 to-indigo-600 flex items-center justify-center shadow-md shadow-blue-500/20 shrink-0">
                    <Check className="w-5 h-5 text-white" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                      Reassignment complete
                    </h4>
                    <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                      {studentCount} student{studentCount !== 1 ? "s" : ""}{" "}
                      reassigned
                    </p>
                  </div>
                </div>

                {/* Timer */}
                <div className="flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-100 dark:bg-zinc-800/80 rounded-lg border border-slate-200 dark:border-zinc-700/50 shrink-0">
                  <Clock className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                  <motion.span
                    className="text-sm font-mono font-bold text-blue-600 dark:text-blue-400 min-w-[2.5rem] text-center"
                    key={secondsRemaining}
                    initial={{ scale: 1.2 }}
                    animate={{ scale: 1 }}
                    transition={{ duration: 0.2 }}
                  >
                    {Math.floor(secondsRemaining / 60)}:
                    {String(secondsRemaining % 60).padStart(2, "0")}
                  </motion.span>
                </div>
              </div>

              {/* Message */}
              <div className="bg-slate-50 dark:bg-zinc-800/50 rounded-lg px-3 py-2 mb-4 border border-slate-200 dark:border-zinc-700/40">
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-500 dark:text-amber-400 mt-0.5 flex-shrink-0" />
                  <p className="text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
                    Changes auto-finalize in{" "}
                    <span className="font-bold text-blue-600 dark:text-blue-400">
                      {Math.floor(secondsRemaining / 60)}:
                      {String(secondsRemaining % 60).padStart(2, "0")}
                    </span>
                    . Click{" "}
                    <span className="font-semibold text-rose-600 dark:text-red-400">Revert</span>{" "}
                    to undo all changes.
                  </p>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleRevert}
                  disabled={isReverting}
                  className={cn(
                    "flex-1 h-9 text-xs font-semibold",
                    "bg-rose-50 border-rose-200 text-rose-600 hover:bg-rose-100 hover:border-rose-300 hover:text-rose-700",
                    "dark:bg-red-500/10 dark:border-red-500/30 dark:text-red-400 dark:hover:bg-red-500/20 dark:hover:border-red-500/50 dark:hover:text-red-300",
                    "transition-all duration-200",
                  )}
                >
                  {isReverting ? (
                    <>
                      <RotateCcw className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                      Reverting...
                    </>
                  ) : (
                    <>
                      <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
                      Revert
                    </>
                  )}
                </Button>

                <Button
                  size="sm"
                  onClick={handleConfirm}
                  disabled={isReverting}
                  className={cn(
                    "flex-1 h-9 text-xs font-semibold",
                    "bg-gradient-to-r from-blue-600 to-indigo-600",
                    "hover:from-blue-700 hover:to-indigo-700",
                    "text-white shadow-md shadow-blue-500/20",
                    "transition-all duration-200",
                  )}
                >
                  <Check className="w-3.5 h-3.5 mr-1.5" />
                  Confirm
                </Button>
              </div>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
