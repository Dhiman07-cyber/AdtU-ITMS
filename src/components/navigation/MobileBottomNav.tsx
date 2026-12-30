"use client";

import { cn } from "@/lib/utils";
import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

export interface BottomNavItem {
  href: string;
  icon: LucideIcon;
  label: string;
}

interface MobileBottomNavProps {
  id: string;
  items: BottomNavItem[];
  rootHref: string;
  accent?: "rose" | "blue";
}

function getActiveIndex(pathname: string | null, items: BottomNavItem[], rootHref: string): number {
  if (!pathname) return -1;
  const allHrefs = items.map((i) => i.href);
  const idx = items.findIndex(
    (item) =>
      pathname === item.href ||
      (item.href !== rootHref &&
        pathname.startsWith(item.href) &&
        !allHrefs.some((h) => h !== item.href && h.startsWith(item.href) && pathname.startsWith(h)))
  );
  return idx;
}

export default function MobileBottomNav({
  id,
  items,
  rootHref,
  accent = "blue",
}: MobileBottomNavProps) {
  const pathname = usePathname();
  const router = useRouter();
  const activeIndex = getActiveIndex(pathname, items, rootHref);

  const [visualIndex, setVisualIndex] = useState<number>(activeIndex);
  const [isScrubbing, setIsScrubbing] = useState(false);

  const trackRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const rectRef = useRef<DOMRect | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const visualIndexRef = useRef<number>(activeIndex);
  const pendingTargetRef = useRef<number | null>(null);
  const pendingTimeoutRef = useRef<number | null>(null);
  const handledByPointerRef = useRef(false);

  const count = items.length;

  // Keep pill synced to route changes when not dragging and not waiting for a triggered navigation.
  useEffect(() => {
    if (isScrubbing) return;

    if (pendingTargetRef.current !== null) {
      if (activeIndex === pendingTargetRef.current) {
        pendingTargetRef.current = null;
        if (pendingTimeoutRef.current !== null) {
          window.clearTimeout(pendingTimeoutRef.current);
          pendingTimeoutRef.current = null;
        }
      } else {
        // Ignore stale activeIndex while router.push() is still completing.
        return;
      }
    }

    visualIndexRef.current = activeIndex;
    setVisualIndex(activeIndex);
    if (pillRef.current && activeIndex >= 0) {
      pillRef.current.style.transform = `translate3d(${activeIndex * 100}%, 0, 0)`;
    }
  }, [activeIndex, isScrubbing]);

  useEffect(() => {
    return () => {
      if (pendingTimeoutRef.current !== null) {
        window.clearTimeout(pendingTimeoutRef.current);
      }
    };
  }, []);

  // Warm route cache once on mount so tab switches and thumb-releases feel instant.
  useEffect(() => {
    for (const item of items) {
      router.prefetch(item.href);
    }
  }, [router]);

  const movePillToFraction = (fraction: number) => {
    if (!pillRef.current) return;
    const clamped = Math.max(0, Math.min(count - 1, fraction));
    pillRef.current.style.transform = `translate3d(${clamped * 100}%, 0, 0)`;
  };

  const getIndexFromClientX = (clientX: number, rect: DOMRect): { index: number; fraction: number } => {
    const slotWidth = rect.width / count;
    const rawFraction = (clientX - rect.left) / slotWidth - 0.5;
    const clampedFraction = Math.max(0, Math.min(count - 1, rawFraction));
    const index = Math.max(0, Math.min(count - 1, Math.floor((clientX - rect.left) / slotWidth)));
    return { index, fraction: clampedFraction };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const track = trackRef.current;
    if (!track) return;

    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;

    rectRef.current = rect;
    activePointerIdRef.current = e.pointerId;
    handledByPointerRef.current = false;

    try {
      track.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if synthetic pointer event cannot be captured
    }

    const { index } = getIndexFromClientX(e.clientX, rect);
    setIsScrubbing(true);
    movePillToFraction(index);

    if (index !== visualIndexRef.current) {
      visualIndexRef.current = index;
      setVisualIndex(index);
      router.prefetch(items[index].href);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId || !rectRef.current) return;
    const { index, fraction } = getIndexFromClientX(e.clientX, rectRef.current);

    // Direct DOM transform update: zero React re-renders while finger slides.
    movePillToFraction(fraction);

    if (index !== visualIndexRef.current) {
      visualIndexRef.current = index;
      setVisualIndex(index);
      router.prefetch(items[index].href);
    }
  };

  const finishScrub = (e: React.PointerEvent<HTMLDivElement>, shouldNavigate: boolean) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    const track = trackRef.current;
    if (track) {
      try {
        track.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if already released
      }
    }

    const targetIndex = visualIndexRef.current;
    activePointerIdRef.current = null;
    rectRef.current = null;
    setIsScrubbing(false);

    if (shouldNavigate) {
      handledByPointerRef.current = true;
      movePillToFraction(targetIndex);
      if (targetIndex !== activeIndex) {
        pendingTargetRef.current = targetIndex;
        if (pendingTimeoutRef.current !== null) {
          window.clearTimeout(pendingTimeoutRef.current);
        }
        // Safety net in case navigation is aborted/blocked by a guard.
        pendingTimeoutRef.current = window.setTimeout(() => {
          pendingTargetRef.current = null;
          pendingTimeoutRef.current = null;
          visualIndexRef.current = activeIndex;
          setVisualIndex(activeIndex);
          movePillToFraction(activeIndex);
        }, 2500);
        router.push(items[targetIndex].href);
      } else {
        pendingTargetRef.current = null;
      }
    } else {
      pendingTargetRef.current = null;
      visualIndexRef.current = activeIndex;
      setVisualIndex(activeIndex);
      movePillToFraction(activeIndex);
    }
  };

  const isRose = accent === "rose";

  return (
    <nav
      className="fixed bottom-0 left-0 right-0 md:hidden z-40 overscroll-none will-change-transform"
      style={{ transform: "translate3d(0, 0, 0)" }}
      id={id}
      data-bottom-nav="true"
      aria-label="Mobile navigation"
    >
      <div
        className={cn(
          "pb-[env(safe-area-inset-bottom,0px)] border-t",
          isRose
            ? "bg-white dark:bg-[#0E0F12] border-rose-200/80 dark:border-white/10 shadow-[0_-4px_20px_rgba(244,63,94,0.08)] dark:shadow-lg"
            : "bg-white/95 dark:bg-[#0E0F12]/98 backdrop-blur-md border-gray-200/60 dark:border-white/10 shadow-lg"
        )}
      >
        <div
          ref={trackRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => finishScrub(e, true)}
          onPointerCancel={(e) => finishScrub(e, false)}
          className="relative flex items-center px-1.5 py-1.5 select-none touch-none"
        >
          {/* Single GPU-composited sliding active pill */}
          <div
            ref={pillRef}
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute top-1.5 bottom-1.5 left-1.5 will-change-transform flex justify-center items-start pt-0.5",
              visualIndex < 0 ? "opacity-0" : "opacity-100",
              !isScrubbing && "transition-[transform,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
            )}
            style={{
              width: `calc((100% - 0.75rem) / ${count})`,
              transform: `translate3d(${Math.max(0, activeIndex) * 100}%, 0, 0)`,
            }}
          >
            <div
              className={cn(
                "relative overflow-hidden w-12 h-9 rounded-2xl border transition-colors duration-200 motion-reduce:transition-none",
                isRose
                  ? "bg-rose-50 border-rose-200/80 dark:bg-blue-500/20 dark:border-blue-400/35"
                  : "bg-blue-50 border-blue-200/80 dark:bg-blue-500/20 dark:border-blue-400/35"
              )}
            >
              <span
                key={activeIndex}
                aria-hidden="true"
                className="nav-pill-sheen pointer-events-none absolute inset-y-0 left-0 w-1/2 bg-gradient-to-r from-transparent via-white/80 to-transparent dark:via-white/35"
              />
            </div>
          </div>

          {items.map((item, idx) => {
            const Icon = item.icon;
            const isHighlighted = idx === visualIndex;

            return (
              <Link
                key={item.href}
                href={item.href}
                prefetch={true}
                draggable={false}
                aria-current={idx === activeIndex ? "page" : undefined}
                onClick={(e) => {
                  // Pointer gesture already triggered navigation on pointerup.
                  // Keyboard activation (detail === 0) still works natively via Link.
                  if (handledByPointerRef.current && e.detail !== 0) {
                    e.preventDefault();
                    handledByPointerRef.current = false;
                  }
                }}
                className="relative z-10 flex flex-col items-center justify-center gap-0.5 flex-1 min-h-[48px] py-1 select-none cursor-pointer touch-none"
              >
                <div className="flex items-center justify-center w-8.5 h-8.5">
                  <Icon
                    className={cn(
                      "h-4.5 w-4.5 transition-colors duration-150 motion-reduce:transition-none",
                      isHighlighted
                        ? isRose
                          ? "text-rose-600 dark:text-blue-300"
                          : "text-blue-600 dark:text-blue-300"
                        : "text-gray-500 dark:text-gray-400"
                    )}
                  />
                </div>

                <span
                  className={cn(
                    "text-[10px] tracking-tight transition-colors duration-150 motion-reduce:transition-none",
                    isHighlighted
                      ? isRose
                        ? "text-rose-600 dark:text-blue-300 font-semibold"
                        : "text-blue-600 dark:text-blue-300 font-semibold"
                      : "text-gray-500 dark:text-gray-400 font-medium"
                  )}
                >
                  {item.label}
                </span>
              </Link>
            );
          })}
        </div>
      </div>
    </nav>
  );
}
