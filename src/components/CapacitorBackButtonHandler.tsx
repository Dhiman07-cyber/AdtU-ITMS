"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Capacitor } from "@capacitor/core";
import { LogOut } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

const EXIT_PROMPT_PATHS = new Set([
  "/",
  "/login",
  "/student",
  "/driver",
  "/admin",
  "/moderator",
  "/apply",
]);

function normalizePath(path: string | null): string {
  if (!path) return "/";
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

function getParentDashboard(path: string): string | null {
  if (path.startsWith("/student/")) return "/student";
  if (path.startsWith("/driver/")) return "/driver";
  if (path.startsWith("/admin/")) return "/admin";
  if (path.startsWith("/moderator/")) return "/moderator";
  if (path.startsWith("/apply/")) return "/apply";
  return null;
}

export default function CapacitorBackButtonHandler() {
  const pathname = usePathname();
  const router = useRouter();
  const [showExitDialog, setShowExitDialog] = useState(false);

  const pathnameRef = useRef(pathname);
  const showExitDialogRef = useRef(showExitDialog);
  const routerRef = useRef(router);

  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  useEffect(() => {
    showExitDialogRef.current = showExitDialog;
  }, [showExitDialog]);

  useEffect(() => {
    routerRef.current = router;
  }, [router]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    let cancelled = false;
    let removeListener: (() => Promise<void>) | null = null;

    (async () => {
      try {
        const { App } = await import("@capacitor/app");
        if (cancelled) return;

        const handle = await App.addListener("backButton", ({ canGoBack }) => {
          // If the exit dialog is already open, pressing back dismisses it
          if (showExitDialogRef.current) {
            setShowExitDialog(false);
            return;
          }

          // If another modal/dialog/drawer is open, dispatch Escape to close it first
          const openOverlay = document.querySelector(
            '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'
          );
          if (openOverlay) {
            document.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "Escape",
                code: "Escape",
                bubbles: true,
                cancelable: true,
              })
            );
            return;
          }

          const currentPath = normalizePath(pathnameRef.current);

          // On root / dashboard pages, ask before exiting
          if (EXIT_PROMPT_PATHS.has(currentPath)) {
            setShowExitDialog(true);
            return;
          }

          // On sub-pages, navigate back in history when possible
          if (canGoBack && window.history.length > 1) {
            routerRef.current.back();
            return;
          }

          // Fallback for deep-linked sub-pages with no history stack
          const parentDashboard = getParentDashboard(currentPath);
          if (parentDashboard) {
            routerRef.current.replace(parentDashboard);
            return;
          }

          setShowExitDialog(true);
        });

        if (cancelled) {
          await handle.remove();
          return;
        }

        removeListener = () => handle.remove();
      } catch (err) {
        console.warn("Failed to register Capacitor back button listener:", err);
      }
    })();

    return () => {
      cancelled = true;
      if (removeListener) {
        void removeListener();
      }
    };
  }, []);

  const handleConfirmExit = async () => {
    setShowExitDialog(false);
    try {
      const { App } = await import("@capacitor/app");
      await App.exitApp();
    } catch (err) {
      console.warn("Failed to exit app:", err);
    }
  };

  return (
    <AlertDialog open={showExitDialog} onOpenChange={setShowExitDialog}>
      <AlertDialogContent className="w-[calc(100%-2rem)] max-w-sm rounded-2xl border border-slate-200 bg-white p-6 text-slate-900 shadow-2xl dark:border-white/10 dark:bg-[#111524] dark:text-slate-100">
        <AlertDialogHeader className="space-y-3 text-center sm:text-left">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-slate-100 text-slate-600 ring-1 ring-slate-200 dark:bg-white/5 dark:text-slate-300 dark:ring-white/10 sm:mx-0">
            <LogOut className="h-5 w-5" aria-hidden="true" />
          </div>
          <AlertDialogTitle className="text-lg font-semibold tracking-tight text-slate-900 dark:text-white">
            Exit Application
          </AlertDialogTitle>
          <AlertDialogDescription className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            Are you sure you want to exit the application?
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="mt-5 flex flex-row items-center justify-end gap-3">
          <AlertDialogCancel
            className="mt-0 flex-1 min-h-[44px] rounded-xl border border-slate-300 bg-gradient-to-b from-slate-100 to-slate-200 font-medium text-slate-800 shadow-sm transition-colors hover:from-slate-200 hover:to-slate-300 hover:text-slate-950 focus-visible:ring-2 focus-visible:ring-slate-400 dark:border-slate-500/40 dark:from-slate-700/80 dark:to-slate-800/90 dark:text-slate-100 dark:hover:from-slate-600/80 dark:hover:to-slate-700/90 dark:hover:text-white dark:focus-visible:ring-slate-400"
          >
            No
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={handleConfirmExit}
            className="mt-0 flex-1 min-h-[44px] rounded-xl border border-emerald-500/40 bg-emerald-400 font-semibold text-emerald-950 shadow-sm shadow-emerald-500/20 transition-colors hover:bg-emerald-500 focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-emerald-300/40 dark:bg-emerald-400/90 dark:text-emerald-950 dark:shadow-emerald-400/15 dark:hover:bg-emerald-300 dark:focus-visible:ring-emerald-300"
          >
            Yes
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
