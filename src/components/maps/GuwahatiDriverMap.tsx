"use client";

import { useTheme } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import { formatBusDisplay } from "@/lib/utils";
import { getNearestWaitingDistanceLabel } from "@/lib/maps/location-display-guards";
import { Activity,Bell,Check,MapPin,Maximize2,Minimize2,Moon,ScanLine,StopCircle,Sun,Users,X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect,useRef,useState } from "react";
import GuwahatiMap,{ type MapPoint } from "./GuwahatiMap";
import MapFallbackUI from "./MapFallbackUI";

interface WaitingStudent {
  id: string;
  student_uid: string;
  student_name: string;
  student_profile_photo?: string | null;
  bus_id: string;
  stop_lat?: number | null;
  stop_lng?: number | null;
  accuracy?: number | null;
  location_available?: boolean;
  location_approximate?: boolean;
  stop_name?: string;
  message?: string;
  status: "waiting" | "acknowledged" | "boarded" | "raised";
  created_at: string;
  distance?: number;
  queue_number?: number;
}

interface GuwahatiDriverMapProps {
  driverLocation: { lat: number; lng: number; accuracy: number; heading?: number } | null;
  waitingStudents: WaitingStudent[];
  tripActive: boolean;
  busId?: string;
  busNumber?: string;
  routeName?: string;
  speed?: number;
  accuracy?: number;
  onAcknowledgeStudent?: (studentId: string) => void;
  onMarkBoarded?: (studentId: string) => void;
  isFullScreen?: boolean;
  onToggleFullScreen?: () => void;
  showStatsOnMobile?: boolean; // legacy
  primaryActionLabel?: string;
  onPrimaryAction?: () => void;
  primaryActionColor?: "red" | "blue" | "green";
  onQrScan?: () => void;
  onSwitchToCockpit?: () => void;
  onMapThemeChange?: (theme: "light" | "dark") => void;
}

export default function GuwahatiDriverMap({
  driverLocation,
  waitingStudents = [],
  tripActive,
  busId,
  busNumber,
  routeName,
  speed,
  accuracy,
  isFullScreen = false,
  onToggleFullScreen,
  primaryActionLabel,
  onPrimaryAction,
  primaryActionColor = "red",
  onQrScan,
  onSwitchToCockpit,
  onAcknowledgeStudent,
  onMarkBoarded,
  onMapThemeChange,
}: GuwahatiDriverMapProps) {
  const [fatal, setFatal] = useState(false);
  const [fatalMsg, setFatalMsg] = useState<string | null>(null);
  const [busOutOfBounds, setBusOutOfBounds] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const { theme: globalTheme } = useTheme();
  const resolvedGlobalTheme: "light" | "dark" = globalTheme === "light" ? "light" : "dark";
  const [mapTheme, setMapTheme] = useState<"light" | "dark">(resolvedGlobalTheme);

  useEffect(() => {
    setMapTheme(resolvedGlobalTheme);
  }, [resolvedGlobalTheme]);

  useEffect(() => {
    onMapThemeChange?.(mapTheme);
  }, [mapTheme, onMapThemeChange]);

  const mapRef = useRef<any>(null);

  const [etaTimer, setEtaTimer] = useState(15);

  // Calculate ETA to University based on Haversine and current speed
  useEffect(() => {
    if (!driverLocation) return;

    const calculateEta = () => {
      const ADTU_COORDS = { lat: 26.2019, lng: 91.8615 };
      const R = 6371; // km
      const dLat = (ADTU_COORDS.lat - driverLocation.lat) * Math.PI / 180;
      const dLng = (ADTU_COORDS.lng - driverLocation.lng) * Math.PI / 180;
      const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(driverLocation.lat * Math.PI / 180) *
        Math.cos(ADTU_COORDS.lat * Math.PI / 180) *
        Math.sin(dLng / 2) * Math.sin(dLng / 2);
      const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
      const distanceKm = R * c;

      // Speed is standardized in km/h across the system
      const currentSpeedKmH = (speed && speed > 1.5) ? speed : 18;
      const minutes = (distanceKm / Math.max(currentSpeedKmH, 12)) * 60; // 12km/h floor
      setEtaTimer(Math.max(1, Math.round(minutes)));
    };

    calculateEta();
    const int = setInterval(calculateEta, 15000);
    return () => clearInterval(int);
  }, [driverLocation?.lat, driverLocation?.lng, speed]);

  const handleToggleTheme = () => setMapTheme(prev => prev === "dark" ? "light" : "dark");

  // Reset fatal state when trip state changes to ensure fresh map mount
  useEffect(() => {
    if (!tripActive) {
      setBusOutOfBounds(false);
      if (fatal) {
        setFatal(false);
        setFatalMsg(null);
      }
    }
  }, [tripActive, fatal]);

  const points: MapPoint[] = (() => {
    const list: MapPoint[] = [];
    waitingStudents.forEach((s) => {
      if (typeof s.stop_lat === "number" && Number.isFinite(s.stop_lat) && typeof s.stop_lng === "number" && Number.isFinite(s.stop_lng)) {
        list.push({
          id: `student-${s.id}`,
          lat: s.stop_lat,
          lng: s.stop_lng,
          kind: "waiting",
          label: s.location_approximate ? `${s.student_name} (approx)` : s.student_name,
          emphasis: s.status === "acknowledged" ? "secondary" : "primary",
        });
      }
    });
    return list;
  })();

  const handleFatal = (msg: string) => {
    setFatal(true);
    setFatalMsg(msg);
  };



  // Ensure the driver map is NEVER shown if the trip is not started yet
  if (!tripActive) {
    return (
      <div className="w-full h-full min-h-[420px] bg-slate-50 dark:bg-zinc-950 flex items-center justify-center relative overflow-hidden">
        <div className="text-center p-8 relative z-10 max-w-md mx-auto">
          <div className="w-16 h-16 mx-auto mb-5 rounded-2xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/20 flex items-center justify-center">
            <MapPin className="w-8 h-8 text-amber-500" />
          </div>

          <h3 className="text-xl font-bold text-slate-900 dark:text-white mb-2">
            Trip not started
          </h3>
          <p className="text-slate-600 dark:text-slate-400 text-sm leading-relaxed mb-2">
            The live map and GPS tracking will appear as soon as you start your trip.
          </p>

          <div className="mt-4 flex items-center justify-center gap-2 px-3.5 py-1.5 rounded-full bg-white dark:bg-white/5 border border-slate-200 dark:border-white/10 w-fit mx-auto">
            <div className="w-2 h-2 rounded-full bg-amber-500" />
            <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
              {busNumber ? `Assigned to Bus ${busNumber}` : "Trip inactive"}
            </span>
          </div>
        </div>
      </div>
    );
  }

  // Fatal error fallback
  if (fatal) {
    return (
      <div className="relative w-full h-full min-h-[400px] overflow-hidden bg-slate-50 dark:bg-slate-950">
        <MapFallbackUI onRetry={() => window.location.reload()} message={fatalMsg ?? undefined} />
      </div>
    );
  }

  return (
    <div className="relative w-full h-full min-h-[420px] flex-1 overflow-hidden bg-slate-50 dark:bg-zinc-950 flex flex-col">

      {/* Map is positioned absolute so UI overlays float on top perfectly */}
      <div className="absolute inset-0 z-0">
        <GuwahatiMap
          ref={mapRef}
          theme={mapTheme}

          busPosition={(driverLocation && (driverLocation.lat !== 0 || driverLocation.lng !== 0)) ? {
            lat: driverLocation.lat,
            lng: driverLocation.lng,
            heading: driverLocation.heading,
            speed: speed,
            accuracy: accuracy ?? driverLocation.accuracy,
          } : null}
          primaryKind="driver"
          points={points}
          restrictToGuwahati={true}
          onFatalError={handleFatal}
          onBusOutOfBounds={setBusOutOfBounds}
          followBus={tripActive}
          className="w-full h-full !rounded-none"
        />
      </div>

      {busOutOfBounds && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute top-20 left-1/2 -translate-x-1/2 z-30 max-w-[90%] sm:max-w-md px-3.5 py-2 rounded-xl bg-amber-950/90 border border-amber-500/40 text-amber-200 text-xs font-semibold shadow-lg backdrop-blur-md text-center"
        >
          Outside Guwahati map boundary — bus marker hidden until you return to the Guwahati area.
        </div>
      )}

      {isFullScreen ? (
        <>
          {/* Full Screen mode driver UI (mapTheme-driven like student fullscreen map) */}
          <div className="absolute top-3 left-3 right-3 z-20 flex justify-between items-stretch pointer-events-none gap-2.5">
            {/* Left: Clean Bus Info Card */}
            <div className={`pointer-events-auto flex-1 min-w-0 backdrop-blur-md rounded-2xl p-3 shadow-md border flex flex-col justify-between transition-colors ${
              mapTheme === "dark"
                ? "bg-zinc-900/95 border-white/10 text-white"
                : "bg-white/95 border-slate-200/80 text-slate-900"
            }`}>
              <div className={`border-b pb-2 flex items-center justify-between gap-2 ${
                mapTheme === "dark" ? "border-white/10" : "border-slate-100"
              }`}>
                <div className="min-w-0">
                  <p className={`text-[10px] font-medium leading-none mb-0.5 ${
                    mapTheme === "dark" ? "text-slate-400" : "text-slate-500"
                  }`}>Bus</p>
                  <p className={`text-sm sm:text-base font-bold truncate leading-tight ${
                    mapTheme === "dark" ? "text-white" : "text-slate-900"
                  }`}>
                    {formatBusDisplay(busId, busNumber)}
                  </p>
                </div>
              </div>

              <div className="flex gap-2 mt-2">
                <div className={`flex-1 px-2 py-1.5 rounded-lg border flex flex-col items-center justify-center text-center min-w-0 ${
                  mapTheme === "dark"
                    ? "bg-white/[0.06] border-white/10"
                    : "bg-slate-50 border-slate-100"
                }`}>
                  <p className={`text-[10px] font-medium leading-tight ${
                    mapTheme === "dark" ? "text-slate-400" : "text-slate-500"
                  }`}>Nearest</p>
                  <p className={`text-xs font-semibold truncate leading-tight w-full ${
                    mapTheme === "dark" ? "text-slate-100" : "text-slate-900"
                  }`}>
                    {getNearestWaitingDistanceLabel(driverLocation, waitingStudents)}
                  </p>
                </div>
                <div className={`flex-1 px-2 py-1.5 rounded-lg border flex flex-col items-center justify-center text-center min-w-0 ${
                  mapTheme === "dark"
                    ? "bg-blue-500/15 border-blue-400/20"
                    : "bg-blue-50 border-blue-100"
                }`}>
                  <p className={`text-[10px] font-medium leading-tight ${
                    mapTheme === "dark" ? "text-blue-400" : "text-blue-600"
                  }`}>Speed</p>
                  <p className={`text-xs font-semibold leading-tight ${
                    mapTheme === "dark" ? "text-blue-300" : "text-blue-700"
                  }`}>
                    {speed && speed > 1.5 ? `${Math.round(speed)} km/h` : "0 km/h"}
                  </p>
                </div>
              </div>
            </div>

            {/* Right Buttons: Minimize, Waiting Students (height matches left card, balanced width) */}
            <div className="flex flex-col justify-between gap-2 pointer-events-auto shrink-0">
              {onToggleFullScreen && (
                <button type="button" title="Toggle View Size" onClick={onToggleFullScreen} className={`w-14 flex-1 min-h-[44px] backdrop-blur-md rounded-xl shadow-md border flex items-center justify-center active:scale-95 transition-all cursor-pointer ${
                  mapTheme === "dark"
                    ? "bg-zinc-900/95 border-white/10 text-slate-100 hover:bg-zinc-800"
                    : "bg-white/95 border-slate-200/80 text-slate-700 hover:bg-slate-50"
                }`}>
                  <Minimize2 className="w-4 h-4" />
                </button>
              )}
              <button type="button" title="Waiting Students" onClick={() => setPanelOpen(true)} className={`w-14 flex-1 min-h-[44px] backdrop-blur-md rounded-xl shadow-md border flex items-center justify-center active:scale-95 transition-all relative cursor-pointer ${
                mapTheme === "dark"
                  ? "bg-zinc-900/95 border-white/10 text-slate-100 hover:bg-zinc-800"
                  : "bg-white/95 border-slate-200/80 text-slate-700 hover:bg-slate-50"
              }`}>
                <Bell className="w-4 h-4" />
                {waitingStudents.filter((s) => s.status !== "acknowledged" && s.status !== "boarded").length > 0 && (
                  <span className={`absolute -top-1 -right-1 flex h-5 w-5 bg-emerald-500 text-white rounded-full text-[10px] items-center justify-center font-bold shadow-sm border ${
                    mapTheme === "dark" ? "border-zinc-900" : "border-white"
                  }`}>
                    {waitingStudents.filter((s) => s.status !== "acknowledged" && s.status !== "boarded").length}
                  </span>
                )}
              </button>
            </div>
          </div>

          <div className="absolute bottom-3 left-3 right-3 z-20 flex flex-col pointer-events-none">
            {/* Sub-bottom row: Theme + Summary (left) | Vertically stacked +, -, Recenter (right) */}
            <div className="flex justify-between items-end mb-2.5">
              <div className="flex flex-col gap-2 pointer-events-auto">
                <button type="button" onClick={handleToggleTheme} title="Toggle map theme" className={`w-10 h-10 backdrop-blur-md rounded-xl shadow-md border flex items-center justify-center active:scale-95 transition-all cursor-pointer ${
                  mapTheme === "dark"
                    ? "bg-zinc-900/95 border-white/10 hover:bg-zinc-800"
                    : "bg-white/95 border-slate-200/80 hover:bg-slate-50"
                }`}>
                  {mapTheme === "dark" ? <Sun className="w-4 h-4 text-amber-500" /> : <Moon className="w-4 h-4 text-indigo-500" />}
                </button>
                {onSwitchToCockpit && (
                  <button
                    type="button"
                    onClick={onSwitchToCockpit}
                    title="Open summary"
                    aria-label="Open summary"
                    className={`w-10 h-10 backdrop-blur-md rounded-xl shadow-md border flex items-center justify-center active:scale-95 transition-all cursor-pointer ${
                      mapTheme === "dark"
                        ? "bg-zinc-900/95 border-white/10 text-slate-100 hover:bg-zinc-800"
                        : "bg-white/95 border-slate-200/80 text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    <Activity className="w-4 h-4" />
                  </button>
                )}
              </div>
              <div className="flex flex-col items-center gap-1.5 pointer-events-auto">
                <button type="button" onClick={() => mapRef.current?.zoomIn()} title="Zoom in" className={`w-10 h-10 backdrop-blur-md rounded-xl shadow-md border flex items-center justify-center active:scale-95 transition-all font-semibold text-lg cursor-pointer ${
                  mapTheme === "dark"
                    ? "bg-zinc-900/95 border-white/10 text-slate-100 hover:bg-zinc-800"
                    : "bg-white/95 border-slate-200/80 text-slate-700 hover:bg-slate-50"
                }`}>+</button>
                <button type="button" onClick={() => mapRef.current?.zoomOut()} title="Zoom out" className={`w-10 h-10 backdrop-blur-md rounded-xl shadow-md border flex items-center justify-center active:scale-95 transition-all font-semibold text-lg cursor-pointer ${
                  mapTheme === "dark"
                    ? "bg-zinc-900/95 border-white/10 text-slate-100 hover:bg-zinc-800"
                    : "bg-white/95 border-slate-200/80 text-slate-700 hover:bg-slate-50"
                }`}>−</button>
                <button type="button" onClick={() => mapRef.current?.recenter()} title="Current location" className={`w-10 h-10 backdrop-blur-md rounded-xl shadow-md border flex items-center justify-center active:scale-95 transition-all cursor-pointer ${
                  mapTheme === "dark"
                    ? "bg-zinc-900/95 border-white/10 text-blue-400 hover:bg-zinc-800"
                    : "bg-white/95 border-slate-200/80 text-blue-600 hover:bg-slate-50"
                }`}>
                  <MapPin className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Bottom Action Buttons: End Trip (left) & Scan Pass (right) */}
            {(primaryActionLabel || onQrScan) && (
              <div className={`pointer-events-auto w-full grid gap-2.5 ${primaryActionLabel && onQrScan ? 'grid-cols-2' : 'grid-cols-1'}`}>
                {primaryActionLabel && (
                  <Button
                    type="button"
                    onClick={onPrimaryAction}
                    className={`h-12 font-medium text-sm rounded-xl shadow-sm active:scale-[0.98] transition-all flex items-center justify-center gap-2 cursor-pointer ${
                      primaryActionColor === "red"
                        ? "bg-red-600 hover:bg-red-700 text-white"
                        : "bg-emerald-600 hover:bg-emerald-700 text-white"
                    }`}
                  >
                    <StopCircle className="w-4 h-4" />
                    <span>{primaryActionLabel}</span>
                  </Button>
                )}
                {onQrScan && (
                  <Button
                    type="button"
                    onClick={onQrScan}
                    className="h-12 bg-blue-600 hover:bg-blue-700 text-white font-medium text-sm rounded-xl shadow-sm active:scale-[0.98] transition-all flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <ScanLine className="w-4 h-4" />
                    <span>Scan Pass</span>
                  </Button>
                )}
              </div>
            )}
          </div>
        </>
      ) : (
        <>
          {/* Compact mode driver UI */}
          <div className="absolute top-3 left-3 right-3 z-20 flex justify-between items-start pointer-events-none">
            <button type="button" onClick={handleToggleTheme} title="Toggle map theme" className="pointer-events-auto w-10 h-10 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md rounded-xl shadow-md border border-slate-200/80 dark:border-white/10 flex items-center justify-center active:scale-95 transition-all cursor-pointer">
              {mapTheme === "dark" ? <Sun className="w-4 h-4 text-amber-500" /> : <Moon className="w-4 h-4 text-indigo-500" />}
            </button>
            <div className="flex items-center gap-2 pointer-events-auto">
              {onSwitchToCockpit && (
                <button
                  type="button"
                  onClick={onSwitchToCockpit}
                  className="px-3 py-1.5 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md shadow-md border border-slate-200/80 dark:border-white/10 rounded-xl text-xs font-medium text-slate-700 dark:text-slate-200 flex items-center gap-1.5 transition-all active:scale-95 cursor-pointer"
                >
                  <Activity className="w-3.5 h-3.5" />
                  <span>Summary</span>
                </button>
              )}
              <button type="button" title="Waiting Students" onClick={() => setPanelOpen(true)} className="w-10 h-10 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md rounded-xl shadow-md border border-slate-200/80 dark:border-white/10 flex items-center justify-center active:scale-95 transition-all relative text-slate-700 dark:text-slate-200 cursor-pointer">
                <Bell className="w-4 h-4" />
                {waitingStudents.filter((s) => s.status !== "acknowledged" && s.status !== "boarded").length > 0 && (
                  <span className="absolute -top-1 -right-1 flex h-5 w-5 bg-emerald-500 text-white rounded-full text-[10px] items-center justify-center font-bold border border-white dark:border-zinc-900">
                    {waitingStudents.filter((s) => s.status !== "acknowledged" && s.status !== "boarded").length}
                  </span>
                )}
              </button>
              <div className="px-3 py-1.5 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md shadow-md border border-slate-200/80 dark:border-white/10 rounded-xl text-xs font-medium text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                <span>{tripActive ? "Active" : "Inactive"}</span>
              </div>
            </div>
          </div>

          <div className="absolute bottom-3 left-3 right-3 z-20 flex items-center justify-between gap-2.5 pointer-events-none">
            {primaryActionLabel && (
              <div className="pointer-events-auto flex items-center gap-2 flex-1">
                <Button
                  type="button"
                  onClick={onPrimaryAction}
                  className={`rounded-xl font-semibold px-5 h-10 shadow-md cursor-pointer ${
                    primaryActionColor === "red"
                      ? "bg-red-600 hover:bg-red-700 text-white"
                      : "bg-blue-600 hover:bg-blue-700 text-white"
                  }`}
                >
                  {primaryActionLabel}
                </Button>
              </div>
            )}

            <div className="flex items-center gap-2 pointer-events-auto">
              {onQrScan && (
                <Button
                  type="button"
                  onClick={onQrScan}
                  className="rounded-xl font-medium px-4 h-10 shadow-md bg-blue-600 hover:bg-blue-700 text-white cursor-pointer"
                >
                  <ScanLine className="w-4 h-4 mr-1.5" />
                  <span>Scan Pass</span>
                </Button>
              )}
              <button type="button" onClick={() => mapRef.current?.recenter()} className="w-10 h-10 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md rounded-xl shadow-md border border-slate-200/80 dark:border-white/10 flex items-center justify-center active:scale-95 transition-all text-blue-600 dark:text-blue-400 cursor-pointer">
                <MapPin className="w-4 h-4" />
              </button>
              {onToggleFullScreen && (
                <button type="button" onClick={onToggleFullScreen} className="w-10 h-10 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md rounded-xl shadow-md border border-slate-200/80 dark:border-white/10 flex items-center justify-center active:scale-95 transition-all text-slate-700 dark:text-slate-200 cursor-pointer">
                  <Maximize2 className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </>
      )}

      {/* Student Panel Overlay (Both Small & Full Screen Mode) */}
      <AnimatePresence>
        {panelOpen && (
          <motion.div
            key="driver-waiting-backdrop"
            role="presentation"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className="absolute inset-0 bg-slate-950/55 z-[100] backdrop-blur-[2px]"
            onClick={() => setPanelOpen(false)}
          >
            <motion.div
              key="driver-waiting-sheet"
              role="dialog"
              aria-modal="true"
              aria-label="Waiting students"
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }}
              className="absolute bottom-0 left-0 right-0 z-[101] bg-white dark:bg-zinc-900 rounded-t-3xl shadow-2xl border-t border-slate-200/80 dark:border-white/10 px-4 pt-2.5 pb-5 flex flex-col"
              style={{ maxHeight: "68vh" }}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Drag handle */}
              <div className="w-10 h-1 rounded-full bg-slate-300 dark:bg-zinc-700 mx-auto mb-3 shrink-0" />

              <div className="flex items-center justify-between gap-3 mb-3.5 shrink-0">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950/50 border border-blue-100 dark:border-blue-900/50 flex items-center justify-center shrink-0">
                    <Users className="w-4.5 h-4.5 text-blue-600 dark:text-blue-400" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm sm:text-base font-semibold text-slate-900 dark:text-white leading-tight truncate">
                      Waiting students
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-zinc-400 leading-tight mt-0.5">
                      {waitingStudents.length === 0
                        ? "No students waiting"
                        : waitingStudents.length === 1
                          ? "1 student waiting"
                          : `${waitingStudents.length} students waiting`}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setPanelOpen(false)}
                  aria-label="Close waiting students"
                  className="w-8 h-8 bg-slate-100 dark:bg-zinc-800 rounded-full flex items-center justify-center hover:bg-slate-200 dark:hover:bg-zinc-700 active:scale-95 transition-all text-slate-600 dark:text-zinc-300 shrink-0 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-2 overflow-y-auto flex-1 min-h-0 max-h-[48vh] pr-0.5 custom-scrollbar">
                {waitingStudents.length === 0 ? (
                  <div className="text-center py-10 px-4 text-slate-500 dark:text-zinc-400 select-none rounded-2xl bg-slate-50 dark:bg-zinc-800/40 border border-slate-100 dark:border-zinc-800">
                    <Users className="w-8 h-8 mx-auto mb-2 opacity-45" />
                    <p className="text-sm font-medium text-slate-700 dark:text-zinc-200">No students waiting</p>
                    <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                      Requests will appear here when a student signals your bus.
                    </p>
                  </div>
                ) : (
                  waitingStudents.map((student) => {
                    const isAccepted = student.status === "acknowledged";
                    const firstName = (student.student_name || "Student").trim().split(/\s+/)[0];
                    return (
                      <div
                        key={student.id}
                        className="flex items-center justify-between gap-3 p-3 bg-slate-50/90 dark:bg-zinc-800/50 hover:bg-slate-100/90 dark:hover:bg-zinc-800 rounded-2xl border border-slate-200/80 dark:border-zinc-700/70 transition-colors"
                      >
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5">
                            <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                              {firstName}
                            </p>
                          </div>
                          <p className="text-xs text-slate-500 dark:text-zinc-400 truncate flex items-center gap-1 mt-0.5">
                            <MapPin className="w-3 h-3 shrink-0 text-blue-500" />
                            <span className="truncate">
                              {student.stop_lat == null || student.stop_lng == null
                                ? "Location unavailable"
                                : student.location_approximate
                                  ? "Approximate location"
                                  : (student.stop_name || "Pickup location")}
                            </span>
                          </p>
                        </div>
                        {!isAccepted && (
                          <Button
                            size="sm"
                            onClick={() => onAcknowledgeStudent?.(student.id)}
                            className="rounded-xl px-3.5 h-8 text-xs font-medium transition-colors shrink-0 cursor-pointer gap-1 bg-blue-600 hover:bg-blue-700 text-white"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>Accept</span>
                          </Button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
