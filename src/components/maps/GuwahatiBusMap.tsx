"use client";

import { useTheme } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import { cn, formatBusDisplay } from "@/lib/utils";
import { MapPin,Maximize2,Minimize2,Moon,QrCode,Sun } from "lucide-react";
import { useEffect,useRef,useState } from "react";
import GuwahatiMap,{ type MapPoint } from "./GuwahatiMap";
import MapFallbackUI from "./MapFallbackUI";

interface GuwahatiBusMapProps {
  busId: string;
  busNumber?: string;
  routeId?: string;
  routeName?: string;
  routeGeometry?: Array<{ lat: number; lng: number }> | null;
  speed?: number;
  accuracy?: number;
  journeyActive?: boolean;
  statusUnknown?: boolean;
  lastFixLabel?: string;
  isFullScreen?: boolean;
  onToggleFullScreen?: () => void;
  showStatsOnMobile?: boolean; // legacy
  primaryActionLabel?: string;
  onPrimaryAction?: () => void;
  primaryActionColor?: "red" | "blue" | "green" | "orange" | "yellow";
  primaryActionDisabled?: boolean;
  studentLocation?: { lat: number; lng: number; accuracy?: number } | null;
  onShowQrCode?: () => void;
  currentLocation?: { lat: number; lng: number; accuracy?: number; heading?: number; speed?: number; timestamp?: string; busId?: string } | null;
  loading?: boolean;
  onMapThemeChange?: (theme: "light" | "dark") => void;
}

function getDistanceText(pos1: { lat: number, lng: number } | null | undefined, pos2: { lat: number, lng: number } | null | undefined) {
  if (!pos2 || (pos2.lat === 0 && pos2.lng === 0)) return "Locating Bus...";
  if (!pos1 || (pos1.lat === 0 && pos1.lng === 0)) return "Locating You...";
  const R = 6371e3; // metres
  const dLat = (pos2.lat - pos1.lat) * Math.PI / 180;
  const dLng = (pos2.lng - pos1.lng) * Math.PI / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(pos1.lat * Math.PI / 180) * Math.cos(pos2.lat * Math.PI / 180) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const d = R * c;
  return d > 1000 ? `${(d / 1000).toFixed(1)} km away` : `${Math.round(d)} m away`;
}

export default function GuwahatiBusMap({
  busId,
  busNumber,
  routeId,
  routeName,
  routeGeometry,
  speed,
  accuracy,
  journeyActive = false,
  statusUnknown,
  lastFixLabel,
  isFullScreen = false,
  onToggleFullScreen,
  primaryActionLabel,
  onPrimaryAction,
  primaryActionColor = "orange",
  primaryActionDisabled = false,
  studentLocation = null,
  onShowQrCode,
  currentLocation: busLocation,
  loading = false,
  onMapThemeChange,
}: GuwahatiBusMapProps) {
  const [fatal, setFatal] = useState(false);
  const [fatalMsg, setFatalMsg] = useState<string | null>(null);
  const [busOutOfBounds, setBusOutOfBounds] = useState(false);
  const { theme: globalTheme } = useTheme();
  const resolvedGlobalTheme: "light" | "dark" = globalTheme === "light" ? "light" : "dark";
  const [mapTheme, setMapTheme] = useState<"light" | "dark">(() => {
    if (typeof window !== "undefined") {
      try {
        const stored = localStorage.getItem("itms-theme") as "light" | "dark" | null;
        if (stored === "light" || stored === "dark") return stored;
        if (document.documentElement.classList.contains("light")) return "light";
      } catch {}
    }
    return resolvedGlobalTheme;
  });

  useEffect(() => {
    setMapTheme(resolvedGlobalTheme);
  }, [resolvedGlobalTheme]);

  useEffect(() => {
    onMapThemeChange?.(mapTheme);
  }, [mapTheme, onMapThemeChange]);

  const mapRef = useRef<any>(null);

  const distanceText = lastFixLabel
    ? "GPS delayed"
    : getDistanceText(studentLocation, busLocation);

  const handleToggleTheme = () => setMapTheme(prev => prev === "dark" ? "light" : "dark");

  // Reset fatal state and inner map theme override when journey ends
  useEffect(() => {
    if (!journeyActive) {
      setBusOutOfBounds(false);
      setMapTheme(resolvedGlobalTheme);
      if (fatal) {
        setFatal(false);
        setFatalMsg(null);
      }
    }
  }, [journeyActive, fatal, resolvedGlobalTheme]);

  const points: MapPoint[] = (() => {
    const list: MapPoint[] = [];
    const lat = Number(studentLocation?.lat);
    const lng = Number(studentLocation?.lng);
    if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
      list.push({ id: "student", lat, lng, kind: "student", label: "Me" });
    }
    return list;
  })();

  const handleFatal = (msg: string) => {
    setFatal(true);
    setFatalMsg(msg);
  };

  if (!journeyActive) {
    if (statusUnknown) {
      return (
        <div className={cn(
          "w-full h-full rounded-3xl flex items-center justify-center relative overflow-hidden border transition-colors",
          resolvedGlobalTheme === "dark"
            ? "bg-[#0c111d] border-white/10 text-white"
            : "bg-white/90 border-rose-100/80 shadow-lg text-slate-800"
        )}>
          <div className="flex flex-col items-center gap-3 p-6 animate-pulse motion-reduce:animate-none">
            <div className={cn(
              "w-12 h-12 rounded-2xl border",
              resolvedGlobalTheme === "dark"
                ? "bg-white/[0.05] border-white/10"
                : "bg-rose-50/90 border-rose-200/70"
            )} />
            <div className={cn("h-4 w-36 rounded-md", resolvedGlobalTheme === "dark" ? "bg-white/10" : "bg-slate-200/80")} />
            <div className={cn("h-3 w-52 rounded-md", resolvedGlobalTheme === "dark" ? "bg-white/5" : "bg-slate-100")} />
          </div>
        </div>
      );
    }

    return (
      <div className={cn(
        "w-full h-full rounded-3xl flex items-center justify-center relative overflow-hidden border transition-colors",
        resolvedGlobalTheme === "dark"
          ? "bg-[#0c111d] border-white/10 text-white"
          : "bg-white/95 border-rose-100/80 shadow-lg text-slate-800"
      )}>
        <div className="text-center p-6 relative z-10 max-w-xs mx-auto">
          <div className="relative w-14 h-14 mx-auto mb-4 flex items-center justify-center">
            <span
              aria-hidden="true"
              className={cn(
                "absolute inset-0 rounded-full animate-[ping_2.6s_cubic-bezier(0,0,0.2,1)_infinite] opacity-45 motion-reduce:animate-none",
                resolvedGlobalTheme === "dark" ? "bg-sky-400/25" : "bg-rose-400/25"
              )}
            />
            <span
              aria-hidden="true"
              className={cn(
                "absolute inset-1 rounded-full animate-[ping_2.6s_cubic-bezier(0,0,0.2,1)_1.3s_infinite] opacity-35 motion-reduce:animate-none",
                resolvedGlobalTheme === "dark" ? "bg-sky-400/20" : "bg-rose-400/20"
              )}
            />
            <div className={cn(
              "relative w-11 h-11 rounded-full flex items-center justify-center border shadow-sm",
              resolvedGlobalTheme === "dark"
                ? "bg-[#131b2e] border-sky-400/30 text-sky-400"
                : "bg-white border-rose-200 text-rose-600"
            )}>
              <MapPin className="w-5 h-5" strokeWidth={2} />
            </div>
          </div>

          <h3 className={cn("text-lg font-bold mb-1.5 tracking-tight", resolvedGlobalTheme === "dark" ? "text-white" : "text-slate-900")}>
            No Active Journey
          </h3>
          <p className={cn("text-xs font-medium leading-relaxed", resolvedGlobalTheme === "dark" ? "text-slate-400" : "text-slate-600")}>
            Live tracking begins automatically when your bus starts its trip.
          </p>
        </div>
      </div>
    );
  }

  if (fatal) {
    return (
      <div className={cn("relative w-full h-full rounded-3xl overflow-hidden min-h-[400px]", mapTheme === "dark" ? "bg-slate-950 text-white" : "bg-[#FCF6F0]")}>

        <MapFallbackUI onRetry={() => window.location.reload()} message={fatalMsg ?? undefined} />
      </div>
    );
  }

  return (
    <div className={cn(
      "relative w-full h-full overflow-hidden flex flex-col transition-colors",
      isFullScreen ? "rounded-none" : "rounded-3xl border border-slate-200/80 dark:border-white/10 shadow-md",
      mapTheme === "dark" ? "bg-zinc-950 text-white" : "bg-slate-50 text-slate-900"
    )}>

      {/* Absolute positioning so overlay UI floats perfectly */}
      <div className="absolute inset-0 z-0">
        <GuwahatiMap
          ref={mapRef}
          theme={mapTheme}
          center={
            !(busLocation && (busLocation.lat !== 0 || busLocation.lng !== 0)) && (studentLocation && (studentLocation.lat !== 0 || studentLocation.lng !== 0))
              ? [studentLocation.lat, studentLocation.lng]
              : undefined
          }
          busPosition={(busLocation && (busLocation.lat !== 0 || busLocation.lng !== 0)) ? {
            lat: busLocation.lat,
            lng: busLocation.lng,
            heading: busLocation.heading,
            speed: busLocation.speed ?? speed,
            accuracy: busLocation.accuracy ?? accuracy,
          } : null}
          routeId={routeId || (busLocation as any)?.routeId || (busLocation as any)?.route_id}
          routeGeometry={routeGeometry}
          points={points}
          restrictToGuwahati={true}
          onFatalError={handleFatal}
          onBusOutOfBounds={setBusOutOfBounds}
          className="w-full h-full !rounded-none"
        />
      </div>

      {busOutOfBounds && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute top-20 left-1/2 -translate-x-1/2 z-30 max-w-[90%] sm:max-w-md px-3.5 py-2 rounded-xl bg-amber-950/90 border border-amber-500/40 text-amber-200 text-xs font-semibold shadow-lg backdrop-blur-md text-center"
        >
          Bus is currently outside the Guwahati map boundary.
        </div>
      )}

      {isFullScreen ? (
        <>
          {/* Full Screen Layout - Student (original sizings + mapTheme-driven black dark cards) */}
          <div className="absolute top-4 left-4 right-4 z-20 flex justify-between items-stretch pointer-events-none gap-3">
            {/* Left: Bus Details Card */}
            <div className={cn(
              "pointer-events-auto flex-1 min-w-0 backdrop-blur-2xl rounded-2xl p-3.5 shadow-[0_12px_32px_rgba(0,0,0,0.2)] border flex flex-col justify-between transition-colors",
              mapTheme === "dark"
                ? "bg-zinc-900/95 border-white/10 text-white"
                : "bg-white/95 border-slate-200/80 text-slate-900"
            )}>
              <div className={cn(
                "border-b pb-2 min-w-0",
                mapTheme === "dark" ? "border-white/10" : "border-slate-100"
              )}>
                <p className="text-[11px] font-medium text-orange-500 leading-none mb-1">Bus tracker</p>
                <p className={cn(
                  "text-base font-bold truncate leading-tight",
                  mapTheme === "dark" ? "text-white" : "text-slate-900"
                )}>
                  {formatBusDisplay(busId || busLocation?.busId, busNumber)}
                </p>
              </div>

              <div className="flex gap-2.5 mt-2 min-w-0">
                <div className={cn(
                  "flex-1 px-2 py-1.5 rounded-xl border flex flex-col items-center justify-center text-center min-w-0",
                  mapTheme === "dark"
                    ? "bg-white/[0.06] border-white/10"
                    : "bg-slate-50 border-slate-100"
                )}>
                  <p className={cn(
                    "text-[10px] font-medium leading-tight mb-0.5",
                    mapTheme === "dark" ? "text-slate-400" : "text-slate-500"
                  )}>Distance</p>
                  <p className={cn(
                    "text-xs font-semibold leading-tight w-full truncate",
                    mapTheme === "dark" ? "text-slate-100" : "text-slate-900"
                  )}>
                    {distanceText}
                  </p>
                </div>
                <div className={cn(
                  "flex-1 px-2 py-1.5 rounded-xl border flex flex-col items-center justify-center text-center min-w-0",
                  mapTheme === "dark"
                    ? "bg-blue-500/15 border-blue-400/20"
                    : "bg-blue-50 border-blue-100"
                )}>
                  <p className={cn(
                    "text-[10px] font-medium leading-tight mb-0.5",
                    mapTheme === "dark" ? "text-blue-400" : "text-blue-600/80"
                  )}>Speed</p>
                  <p className={cn(
                    "text-xs font-semibold truncate leading-tight w-full",
                    mapTheme === "dark" ? "text-blue-300" : "text-blue-700"
                  )}>
                    {(() => {
                      if (!busLocation) return "—";
                      const rawSpeed = speed !== undefined && speed !== null ? speed : (busLocation as any)?.speed;
                      if (!rawSpeed || isNaN(Number(rawSpeed)) || Number(rawSpeed) <= 0) return "0 km/h";
                      const numSpeed = Number(rawSpeed);
                      const displaySpeedKmph = numSpeed > 1.5 ? Math.round(numSpeed) : 0;
                      return `${displaySpeedKmph} km/h`;
                    })()}
                  </p>
                </div>
              </div>
            </div>

            {/* Right buttons: Small screen, Bus Pass (height matches left card, balanced width) */}
            <div className="flex flex-col justify-between gap-2 pointer-events-auto shrink-0">
              {onToggleFullScreen && (
                <button
                  type="button"
                  title="Small Screen"
                  onClick={onToggleFullScreen}
                  className={cn(
                    "w-14 flex-1 min-h-[44px] backdrop-blur-xl rounded-2xl shadow-xl border flex items-center justify-center hover:scale-105 active:scale-95 transition-all cursor-pointer",
                    mapTheme === "dark"
                      ? "bg-zinc-900/95 border-white/10 text-slate-100"
                      : "bg-white/95 border-slate-200/80 text-slate-700"
                  )}
                >
                  <Minimize2 className="w-5 h-5" />
                </button>
              )}
              {onShowQrCode && (
                <button
                  type="button"
                  title="My Bus Pass"
                  onClick={onShowQrCode}
                  className="w-14 flex-1 min-h-[44px] bg-blue-600 hover:bg-blue-700 rounded-2xl shadow-xl flex items-center justify-center hover:scale-105 active:scale-95 transition-all text-white border border-blue-400/30 cursor-pointer"
                >
                  <QrCode className="w-6 h-6" />
                </button>
              )}
            </div>
          </div>

          <div className="absolute bottom-4 left-4 right-4 z-20 flex flex-col pointer-events-none">
            {/* Sub-bottom row: Theme toggle (left) | +, −, Current Location stacked vertically (right) */}
            <div className="flex justify-between items-end mb-3">
              <button
                type="button"
                title="Theme Switcher"
                onClick={handleToggleTheme}
                className={cn(
                  "pointer-events-auto w-12 h-12 backdrop-blur-xl rounded-2xl shadow-xl border flex items-center justify-center hover:scale-105 active:scale-95 transition-all cursor-pointer",
                  mapTheme === "dark"
                    ? "bg-zinc-900/95 border-white/10"
                    : "bg-white/95 border-slate-200/80"
                )}
              >
                {mapTheme === "dark" ? <Sun className="w-5 h-5 text-amber-400" /> : <Moon className="w-5 h-5 text-indigo-500" />}
              </button>

              <div className="flex flex-col gap-2 pointer-events-auto">
                <button
                  type="button"
                  onClick={() => mapRef.current?.zoomIn()}
                  title="Zoom in"
                  className={cn(
                    "w-12 h-12 backdrop-blur-xl rounded-2xl shadow-xl border flex items-center justify-center hover:scale-105 active:scale-95 transition-all font-black text-xl cursor-pointer",
                    mapTheme === "dark"
                      ? "bg-zinc-900/95 border-white/10 text-slate-100"
                      : "bg-white/95 border-slate-200/80 text-slate-700"
                  )}
                >+</button>
                <button
                  type="button"
                  onClick={() => mapRef.current?.zoomOut()}
                  title="Zoom out"
                  className={cn(
                    "w-12 h-12 backdrop-blur-xl rounded-2xl shadow-xl border flex items-center justify-center hover:scale-105 active:scale-95 transition-all font-black text-xl cursor-pointer",
                    mapTheme === "dark"
                      ? "bg-zinc-900/95 border-white/10 text-slate-100"
                      : "bg-white/95 border-slate-200/80 text-slate-700"
                  )}
                >−</button>
                <button
                  type="button"
                  onClick={() => mapRef.current?.recenter()}
                  title="Current location"
                  className={cn(
                    "w-12 h-12 backdrop-blur-xl rounded-2xl shadow-xl border flex items-center justify-center hover:scale-105 active:scale-95 transition-all text-blue-500 cursor-pointer",
                    mapTheme === "dark"
                      ? "bg-zinc-900/95 border-white/10"
                      : "bg-white/95 border-slate-200/80"
                  )}
                >
                  <MapPin className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Bottom Action Button (Raise Waiting Flag) */}
            {primaryActionLabel && (
              <div className="pointer-events-auto w-full">
                <Button onClick={primaryActionDisabled ? undefined : onPrimaryAction} disabled={primaryActionDisabled} className={`w-full h-14 text-lg font-black rounded-xl shadow-[0_12px_32px_rgba(0,0,0,0.35)] border-b-4 border-black/20 transition-all active:translate-y-1 active:border-b-0 ${primaryActionColor === "red" ? "bg-red-600 hover:bg-red-700 text-white" :
                  primaryActionColor === "blue" ? "bg-blue-600 hover:bg-blue-700 text-white" :
                    primaryActionColor === "green" ? "bg-emerald-600 hover:bg-emerald-700 text-white" :
                      primaryActionColor === "yellow" ? (mapTheme === "dark" ? "bg-amber-500 text-white" : "bg-amber-500 text-white") :
                        "bg-orange-500 hover:bg-orange-600 text-white"
                  }`}>
                  {loading ? "Initializing..." : primaryActionLabel}
                </Button>
              </div>
            )}
          </div>
        </>
      ) : (
        <>
          {/* Small Screen Layout - Student (aligned with driver theme colors) */}
          <div className="absolute top-3 left-3 right-3 z-20 flex justify-between items-start pointer-events-none">
            <button type="button" title="Toggle map theme" onClick={handleToggleTheme} className="pointer-events-auto w-10 h-10 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md rounded-xl shadow-md border border-slate-200/80 dark:border-white/10 flex items-center justify-center active:scale-95 transition-all cursor-pointer">
              {mapTheme === "dark" ? <Sun className="w-4 h-4 text-amber-500" /> : <Moon className="w-4 h-4 text-indigo-500" />}
            </button>
          </div>

          <div className="absolute bottom-3 left-3 right-3 z-20 flex justify-between items-end pointer-events-none">
            <div className="pointer-events-auto px-3.5 py-2 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md shadow-md border border-slate-200/80 dark:border-white/10 rounded-xl text-xs font-semibold text-slate-900 dark:text-slate-100">
              {distanceText}
            </div>

            <div className="flex flex-col gap-1.5 pointer-events-none">
              <button type="button" title="Current location" onClick={() => mapRef.current?.recenter()} className="pointer-events-auto w-10 h-10 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md rounded-xl shadow-md border border-slate-200/80 dark:border-white/10 flex items-center justify-center active:scale-95 transition-all text-blue-600 dark:text-blue-400 cursor-pointer">
                <MapPin className="w-4 h-4" />
              </button>
              {onToggleFullScreen && (
                <button type="button" title="Full screen" onClick={onToggleFullScreen} className="pointer-events-auto w-10 h-10 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md rounded-xl shadow-md border border-slate-200/80 dark:border-white/10 flex items-center justify-center active:scale-95 transition-all text-slate-700 dark:text-slate-200 cursor-pointer">
                  <Maximize2 className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
