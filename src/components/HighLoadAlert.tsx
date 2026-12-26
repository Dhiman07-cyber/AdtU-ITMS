"use client";

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { AlertTriangle,Bus,ChevronRight,Settings,Users } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useMemo,useState } from 'react';
// Migrated: Server-side API → PostgreSQL (no Firestore client reads)
import { useApiCollection } from '@/hooks/useApiCollection';
import { cn } from '@/lib/utils';
import { AnimatePresence,motion } from "motion/react";

interface OverloadInfo {
  busId: string;
  busNumber: string;
  routeName: string;
  capacity: number;
  morningCount: number;
  eveningCount: number;
  reason: 'morning' | 'evening' | 'both';
  overloadCount: number;
  shift: string;
  loadPercentage: number;
}

interface HighLoadAlertProps {
  role: 'admin' | 'moderator';
  className?: string;
}

export default function HighLoadAlert({ role, className = '' }: HighLoadAlertProps) {
  const router = useRouter();
  const { data: buses, refresh: refreshBuses } = useApiCollection('buses', {
    pageSize: 50, orderByField: 'busNumber', orderDirection: 'asc', autoRefresh: false, cacheTTL: 0,
  });
  const [selectedBus, setSelectedBus] = useState<string | null>(null);

  const overloadedBuses = useMemo(() => {
    if (!buses.length) return [];

    const overloadList: OverloadInfo[] = [];

    buses.forEach((bus: any) => {
      const capacity = Number(bus.capacity || bus.totalCapacity || 50);
      const load = bus.load || {};
      const morningCount = Number(bus.morningLoad ?? bus.morning_load ?? load.morningCount ?? load.morning_count ?? 0);
      const eveningCount = Number(bus.eveningLoad ?? bus.evening_load ?? load.eveningCount ?? load.evening_count ?? 0);
      const busShift = bus.shift || 'Both';

      let isOverloaded = false;
      let reason: 'morning' | 'evening' | 'both' = 'morning';
      let overloadCount = 0;
      let maxCount = morningCount;

      const thresholdCount = Math.max(Math.ceil(capacity * 0.8), capacity - 5);

      // Per-shift overload logic
      if (busShift === 'Morning') {
        maxCount = morningCount;
        if (morningCount >= thresholdCount) {
          isOverloaded = true;
          reason = 'morning';
          overloadCount = Math.max(0, morningCount - capacity);
        }
      } else if (busShift === 'Evening') {
        maxCount = eveningCount;
        if (eveningCount >= thresholdCount) {
          isOverloaded = true;
          reason = 'evening';
          overloadCount = Math.max(0, eveningCount - capacity);
        }
      } else if (busShift === 'Both') {
        maxCount = Math.max(morningCount, eveningCount);
        const morningOverload = morningCount >= thresholdCount;
        const eveningOverload = eveningCount >= thresholdCount;

        if (morningOverload && eveningOverload) {
          isOverloaded = true;
          reason = 'both';
          overloadCount = Math.max(
            Math.max(0, morningCount - capacity),
            Math.max(0, eveningCount - capacity)
          );
        } else if (morningOverload) {
          isOverloaded = true;
          reason = 'morning';
          overloadCount = Math.max(0, morningCount - capacity);
        } else if (eveningOverload) {
          isOverloaded = true;
          reason = 'evening';
          overloadCount = Math.max(0, eveningCount - capacity);
        }
      }

      if (isOverloaded) {
        const routeName = bus.route?.routeName || bus.routeName || 'Route';
        const loadPercentage = (maxCount / capacity) * 100;

        overloadList.push({
          busId: bus.id || bus.busId,
          busNumber: bus.busNumber || 'Bus',
          routeName,
          capacity,
          morningCount,
          eveningCount,
          reason,
          overloadCount,
          shift: busShift,
          loadPercentage
        });
      }
    });

    return overloadList.sort((a, b) => (b.loadPercentage - a.loadPercentage) || (b.overloadCount - a.overloadCount));
  }, [buses]);

  const totalStudents = overloadedBuses.reduce(
    (acc, b) => acc + b.overloadCount,
    0
  );

  const criticalCount = overloadedBuses.filter(b => b.reason === 'both').length;
  const highCount = overloadedBuses.filter(b => b.reason !== 'both').length;

  const getLoadBarClass = (count: number, capacity: number) => {
    const seatsLeft = capacity - count;
    if (seatsLeft <= 0) {
      return 'bg-red-500 dark:bg-red-500/90';
    }
    if (seatsLeft <= 10) {
      return 'bg-amber-400 dark:bg-amber-400/90';
    }
    return 'bg-emerald-500 dark:bg-emerald-500/90';
  };

  const handleOpenBusReassignment = (bus: OverloadInfo) => {
    const targetShift = bus.reason === 'evening' ? 'evening' : 'morning';
    setSelectedBus(bus.busId);
    router.push(
      `/${role}/smart-allocation?tab=students&busId=${encodeURIComponent(bus.busId)}&shift=${targetShift}`
    );
  };

  if (overloadedBuses.length === 0) {
    return null;
  }

  return (
    <motion.section
      aria-label="High-load buses alert"
      role="status"
      className={className}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3 }}
    >
      <div className="rounded-2xl border border-amber-300/70 dark:border-amber-500/25 bg-gradient-to-br from-amber-50/75 via-stone-50 to-orange-50/45 dark:from-[#1A1D24] dark:via-[#171A21] dark:to-[#221D1A] shadow-sm overflow-hidden">
        {/* Header */}
        <div className="px-5 pt-5 pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-amber-200/70 dark:border-amber-500/15 bg-amber-100/30 dark:bg-amber-950/15">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5 text-amber-700 dark:text-amber-300" />
            </div>
            <div className="min-w-0 pt-1">
              <h3 className="text-base sm:text-lg font-bold text-slate-800 dark:text-stone-100 leading-tight">
                High-Load Buses
              </h3>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-stone-400 mt-0.5">
                {totalStudents} students over capacity • {overloadedBuses.length} {overloadedBuses.length === 1 ? 'bus needs' : 'buses need'} attention
              </p>
            </div>
          </div>

          <Button
            size="sm"
            onClick={() => router.push(`/${role}/smart-allocation`)}
            className="bg-slate-800 hover:bg-slate-900 text-amber-50 dark:bg-amber-500/15 dark:hover:bg-amber-500/25 dark:text-amber-200 border border-slate-700/20 dark:border-amber-400/30 h-9 px-4 text-xs sm:text-sm font-semibold rounded-xl shadow-xs whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-auto transition-colors"
          >
            <Settings className="w-4 h-4 mr-2" />
            <span>Manage Overload</span>
          </Button>
        </div>

        {/* Content */}
        <div className="p-5 space-y-4">
          {/* Summary Strip */}
          <div className="grid grid-cols-3 gap-3 sm:gap-4">
            <div className="rounded-xl bg-rose-50/70 dark:bg-rose-950/25 border border-rose-200/80 dark:border-rose-500/20 px-4 py-3.5 text-center">
              <p className="text-xs font-semibold text-rose-700 dark:text-rose-300 uppercase tracking-wide">
                Critical
              </p>
              <p className="text-2xl font-bold text-slate-800 dark:text-stone-100 mt-1 leading-none">
                {criticalCount}
              </p>
              <p className="text-xs text-slate-600 dark:text-stone-400 mt-1.5">
                Both shifts full
              </p>
            </div>

            <div className="rounded-xl bg-amber-50/75 dark:bg-amber-950/25 border border-amber-200/80 dark:border-amber-500/20 px-4 py-3.5 text-center">
              <p className="text-xs font-semibold text-amber-700 dark:text-amber-300 uppercase tracking-wide">
                High
              </p>
              <p className="text-2xl font-bold text-slate-800 dark:text-stone-100 mt-1 leading-none">
                {highCount}
              </p>
              <p className="text-xs text-slate-600 dark:text-stone-400 mt-1.5">
                One shift full
              </p>
            </div>

            <div className="rounded-xl bg-teal-50/60 dark:bg-teal-950/25 border border-teal-200/80 dark:border-teal-500/20 px-4 py-3.5 text-center">
              <p className="text-xs font-semibold text-teal-700 dark:text-teal-300 uppercase tracking-wide">
                Total
              </p>
              <p className="text-2xl font-bold text-slate-800 dark:text-stone-100 mt-1 leading-none">
                {overloadedBuses.length}
              </p>
              <p className="text-xs text-slate-600 dark:text-stone-400 mt-1.5">
                Affected buses
              </p>
            </div>
          </div>

          {/* Overloaded Buses Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 sm:gap-4">
            <AnimatePresence>
              {overloadedBuses.map((bus, index) => {
                const isCritical = bus.reason === 'both';

                return (
                  <motion.div
                    key={bus.busId}
                    role="button"
                    tabIndex={0}
                    aria-label={`Manage ${bus.busNumber} (${bus.routeName}) in Reassignment Hub`}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -8 }}
                    transition={{ delay: index * 0.03 }}
                    onClick={() => handleOpenBusReassignment(bus)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleOpenBusReassignment(bus);
                      }
                    }}
                    className={cn(
                      "group rounded-xl border p-4 cursor-pointer transition-colors space-y-3.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60",
                      isCritical
                        ? "bg-rose-50/45 dark:bg-[#231B20] border-rose-200/85 dark:border-rose-500/25 hover:bg-rose-50/80 dark:hover:bg-[#2B2027] hover:border-rose-300 dark:hover:border-rose-400/40"
                        : "bg-stone-100/75 dark:bg-[#1E2128] border-amber-200/80 dark:border-amber-500/20 hover:bg-amber-50/60 dark:hover:bg-[#252831] hover:border-amber-300 dark:hover:border-amber-400/35",
                      selectedBus === bus.busId && "ring-2 ring-amber-500/45 border-amber-500/50"
                    )}
                  >
                    {/* Bus Header */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className={cn(
                          "w-9 h-9 rounded-xl border flex items-center justify-center shrink-0",
                          isCritical
                            ? "bg-rose-500/12 border-rose-500/20 text-rose-700 dark:text-rose-300"
                            : "bg-amber-500/12 border-amber-500/20 text-amber-700 dark:text-amber-300"
                        )}>
                          <Bus className="w-4.5 h-4.5" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-slate-800 dark:text-stone-100 truncate">
                            {bus.busNumber}
                          </p>
                          <p className="text-xs text-slate-600 dark:text-stone-400 truncate mt-0.5">
                            {bus.routeName}
                          </p>
                        </div>
                      </div>

                      <Badge className={cn(
                        "text-[11px] px-2.5 py-0.5 font-semibold shrink-0 border",
                        isCritical
                          ? "bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25 hover:bg-rose-500/12"
                          : "bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/25 hover:bg-amber-500/12"
                      )}>
                        {isCritical ? 'Critical' : 'High'}
                      </Badge>
                    </div>

                    {/* Shift Load Bars */}
                    <div className="space-y-3">
                      {(bus.shift === 'Morning' || bus.shift === 'Both') && (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-xs sm:text-sm">
                            <span className="font-medium text-slate-700 dark:text-stone-300">
                              Morning
                            </span>
                            <span className={cn(
                              "font-bold",
                              bus.morningCount >= bus.capacity
                                ? "text-red-600 dark:text-red-400"
                                : "text-slate-800 dark:text-stone-100"
                            )}>
                              {bus.morningCount} / {bus.capacity}
                            </span>
                          </div>
                          <div className="w-full h-2 rounded-full bg-slate-200/85 dark:bg-stone-700/60 overflow-hidden">
                            <motion.div
                              initial={{ width: 0 }}
                              animate={{ width: `${Math.min((bus.morningCount / bus.capacity) * 100, 100)}%` }}
                              transition={{ duration: 0.45, delay: index * 0.03 }}
                              className={cn(
                                "h-full rounded-full",
                                getLoadBarClass(bus.morningCount, bus.capacity)
                              )}
                            />
                          </div>
                        </div>
                      )}

                      {(bus.shift === 'Evening' || bus.shift === 'Both') && (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-xs sm:text-sm">
                            <span className="font-medium text-slate-700 dark:text-stone-300">
                              Evening
                            </span>
                            <span className={cn(
                              "font-bold",
                              bus.eveningCount >= bus.capacity
                                ? "text-red-600 dark:text-red-400"
                                : "text-slate-800 dark:text-stone-100"
                            )}>
                              {bus.eveningCount} / {bus.capacity}
                            </span>
                          </div>
                          <div className="w-full h-2 rounded-full bg-slate-200/85 dark:bg-stone-700/60 overflow-hidden">
                            <motion.div
                              initial={{ width: 0 }}
                              animate={{ width: `${Math.min((bus.eveningCount / bus.capacity) * 100, 100)}%` }}
                              transition={{ duration: 0.45, delay: index * 0.03 + 0.05 }}
                              className={cn(
                                "h-full rounded-full",
                                getLoadBarClass(bus.eveningCount, bus.capacity)
                              )}
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Bus Footer */}
                    <div className={cn(
                      "pt-3 border-t flex items-center justify-between text-xs sm:text-sm font-semibold",
                      isCritical
                        ? "border-rose-200/70 dark:border-rose-500/15"
                        : "border-amber-200/70 dark:border-amber-500/15"
                    )}>
                      <span className={cn(
                        "inline-flex items-center gap-1.5",
                        isCritical ? "text-rose-700 dark:text-rose-300" : "text-amber-700 dark:text-amber-300"
                      )}>
                        <Users className="w-4 h-4" />
                        {bus.overloadCount} over capacity
                      </span>
                      <ChevronRight className="w-4 h-4 text-slate-500 dark:text-stone-400 transition-transform group-hover:translate-x-0.5" />
                    </div>
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-amber-200/70 dark:border-amber-500/15 bg-amber-100/35 dark:bg-stone-950/45 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs sm:text-sm">
          <div className="flex items-center gap-2 text-slate-600 dark:text-stone-400">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-500 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
            </span>
            <span>Real-time monitoring active</span>
          </div>
          <span className="font-semibold text-amber-800 dark:text-amber-300">
            {totalStudents} {totalStudents === 1 ? 'student needs' : 'students need'} reassignment
          </span>
        </div>
      </div>
    </motion.section>
  );
}
