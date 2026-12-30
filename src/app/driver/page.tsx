"use client";

import Image from "next/image";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card,CardContent,CardHeader } from "@/components/ui/card";
import { useAuth } from "@/contexts/auth-context";
import { WebSocketClient } from '@/domains/realtime/ws-client';
import { getClientWsUrl } from '@/domains/realtime';
import { authApiFetch } from "@/lib/secure-api-client";
import { supabase } from "@/lib/supabase-client";
import { formatIdForDisplay } from "@/lib/utils";
import {
	Activity,
	ArrowRight,
	Award,
	Bell,
	Bus,
	CheckCircle,
	ChevronUp,
	Clock,
	CreditCard,
	Hash,
	Info,
	MapPin,
	MapPinned,
	Monitor,
	Navigation,
	PlayCircle,
	QrCode,
	Shield,
	Sparkles,
	Star,
	StopCircle,
	TrendingUp,
	User,
	Users
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { startTransition, useEffect, useState } from "react";

// In-memory 60s TTL cache scoped by uid to prevent redundant re-fetching and cross-user bleed
interface CachedDriverDashboard {
  uid: string;
  data: any;
  timestamp: number;
}
let cachedDriverDashboard: CachedDriverDashboard | null = null;
const CACHE_TTL_MS = 60_000;

export default function DriverDashboard() {
  const { userData, currentUser } = useAuth();
  const router = useRouter();

  const activeUid = currentUser?.uid || userData?.uid || '';
  const isCacheFresh = Boolean(
    cachedDriverDashboard &&
    cachedDriverDashboard.uid === activeUid &&
    (Date.now() - cachedDriverDashboard.timestamp < CACHE_TTL_MS)
  );

  // Initialize trip state based on cache or default to false, will sync with DB
  const [hasActiveTrip, setHasActiveTrip] = useState<boolean>(() => isCacheFresh ? (cachedDriverDashboard?.data?.tripActive ?? false) : false);
  const [driverDataFirestore, setDriverDataFirestore] = useState<any>(() => isCacheFresh ? (cachedDriverDashboard?.data?.driver ?? null) : null);
  const [assignedBusData, setAssignedBusData] = useState<any>(() => isCacheFresh ? (cachedDriverDashboard?.data?.bus ?? null) : null);
  const [assignedRouteData, setAssignedRouteData] = useState<any>(() => isCacheFresh ? (cachedDriverDashboard?.data?.route ?? null) : null);
  const [studentCount, setStudentCount] = useState<number>(() => isCacheFresh ? (cachedDriverDashboard?.data?.studentCount ?? 0) : 0);
  const [loading, setLoading] = useState(!isCacheFresh);
  const [tripData, setTripData] = useState<any>(() => isCacheFresh ? (cachedDriverDashboard?.data?.tripData ?? null) : null);

  // CONSOLIDATED DATA FETCH WITH TTL CACHE
  useEffect(() => {
    if (!currentUser?.uid) return;

    const isFresh = cachedDriverDashboard &&
      cachedDriverDashboard.uid === currentUser.uid &&
      (Date.now() - cachedDriverDashboard.timestamp < CACHE_TTL_MS);
    if (isFresh) {
      // Data is already fresh in memory, no need to hit DB or trigger loading skeleton
      return;
    }

    const fetchDashboardData = async () => {
      try {
        const response = await authApiFetch(currentUser, '/api/driver/dashboard-data');
        
        if (response.ok) {
          const result = await response.json();
          cachedDriverDashboard = {
            uid: currentUser.uid,
            data: result,
            timestamp: Date.now()
          };

          startTransition(() => {
            setDriverDataFirestore(result.driver);
            setAssignedBusData(result.bus);
            setAssignedRouteData(result.route);
            setStudentCount(result.studentCount);
            setHasActiveTrip(result.tripActive);
            setTripData(result.tripData);
          });
        }
      } catch (error) {
        console.error('Error fetching driver dashboard:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchDashboardData();
  }, [currentUser]);

  const [routes, setRoutes] = useState<any[]>([]);
  const [students, setStudents] = useState<any[]>([]);
  const [showWaypoints, setShowWaypoints] = useState(false);

  useEffect(() => {
    if (assignedRouteData) setRoutes([assignedRouteData]);
  }, [assignedRouteData]);

  // Use Firestore data
  const driverData = driverDataFirestore;

  const busData = assignedBusData || null;

  // Live WebSocket listener for trip status transitions.
  // Initial trip status is already fetched by the consolidated /api/driver/dashboard-data
  // effect above — avoid firing duplicate /api/driver/dashboard-data requests here.
  useEffect(() => {
    const activeBusId = tripData?.busId || busData?.busId || busData?.id;
    if (!currentUser?.uid || !activeBusId) return;

    let tripWsClient: WebSocketClient | null = null;
    let cancelled = false;
    const initTripWs = async () => {
      try {
        const token = await currentUser.getIdToken();
        if (cancelled) return;
        const url = getClientWsUrl();
        tripWsClient = new WebSocketClient({ url, token });
        tripWsClient.connect();
        tripWsClient.subscribe(`trip-status-${activeBusId}`, (payload: any) => {
          if (payload.event === 'trip_started') {
            // Strictly verify this event belongs to the current driver
            if (payload.driverUid && payload.driverUid === currentUser.uid) {
              setHasActiveTrip(true);
            }
          } else if (payload.event === 'trip_ended') {
            if (!payload.driverUid || payload.driverUid === currentUser.uid) {
              setHasActiveTrip(false);
              setTripData(null);
            }
          }
        });
      } catch (err) {
        console.warn('Driver dashboard WS init failed:', err);
      }
    };
    initTripWs();

    return () => {
      cancelled = true;
      if (tripWsClient) tripWsClient.disconnect();
    };
  }, [currentUser?.uid, busData?.busId, busData?.id, tripData?.busId]);

  const routeData = (() => {
    // First try to use directly fetched assigned route data
    if (assignedRouteData) {
      if (typeof window !== 'undefined') console.log('🗺️ Using directly fetched assigned route data:', assignedRouteData);
      return assignedRouteData;
    }

    if (typeof window !== 'undefined') {
      console.log('🔍 Route data calculation - busData:', !!busData);
      console.log('🔍 Route data calculation - driverData:', !!driverData);
      console.log('🔍 Available routes:', routes.length);
    }

    // First priority: Check if bus has embedded route data
    if (busData?.route) {
      if (typeof window !== 'undefined') console.log('📍 Using embedded route data from bus:', busData.route);
      return busData.route;
    }

    // Second priority: Check if bus has routeId and find in routes collection
    if (busData?.routeId && routes.length) {
      if (typeof window !== 'undefined') console.log('🔍 Looking for route with ID:', busData.routeId);
      const route = routes.find(r =>
        r.routeId === busData.routeId ||
        r.id === busData.routeId ||
        r.routeName === busData.routeId
      );
      if (route) {
        if (typeof window !== 'undefined') console.log('📍 Using route data from routes collection:', route);
        return route;
      }
    }

    // Third priority: Try driver's assigned route
    if (!driverData || !routes.length) return null;

    let routeId = driverData.routeId || driverData.routeId || driverData.routed ||
      (Array.isArray(driverData.routeIds) ? driverData.routeIds[0] : driverData.routeIds) ||
      (Array.isArray(driverData.routeId) ? driverData.routeId[0] : driverData.routeId);

    if (typeof window !== 'undefined') console.log('🔍 Looking for driver route with ID:', routeId);

    // Clean up the route ID if it has special formatting
    if (routeId) {
      if (routeId.includes('(')) {
        routeId = routeId.split('(')[0].trim();
      }
      if (routeId.startsWith('bus_')) {
        routeId = routeId.replace('bus_', 'route_');
      }
    }

    if (routeId) {
      const route = routes.find(r =>
        r.routeId === routeId ||
        r.id === routeId ||
        r.routeName === routeId
      );
      if (route) {
        if (typeof window !== 'undefined') console.log('📍 Using route data from driver assignment:', route);
        return route;
      }
    }

    if (typeof window !== 'undefined') console.log('❌ No route data found');
    return null;
  })();


  // Calculate bus capacity information
  const busCapacityInfo = (() => {
    if (!busData) return { current: 0, total: 50, percentage: 0, capacityString: '0%' };

    const current = busData?.currentMembers || studentCount || 0;
    const total = busData?.totalCapacity || 50;
    const percentage = Math.min((current / total) * 100, 100);
    const capacityString = `${percentage.toFixed(0)}%`;

    return { current, total, percentage, capacityString };
  })();

  const routeStopCount = routeData?.totalStops ?? (Array.isArray(routeData?.stops) ? routeData.stops.length : 0);

  // Calculate route distance information
  const routeDistanceInfo = (() => {
    if (!busData && !routeData) return { distance: 0, percentage: 0, distanceString: '0km' };

    // Try multiple sources for distance in order of preference
    const rawDistance =
      busData?.routeDistance ||
      busData?.route?.routeDistance ||
      busData?.route?.distance ||
      routeData?.routeDistance ||
      routeData?.distance ||
      routeData?.totalDistance ||
      0;

    const distance = Math.round(rawDistance); // Round off decimal values
    const percentage = Math.min((distance / 100) * 100, 100); // Max 100km for bar
    const distanceString = `${distance}km`;

    return { distance, percentage, distanceString };
  })();


  // Extract key information with better fallbacks
  const driverName = driverData?.fullName || driverData?.name || userData?.name || 'Driver';
  const driverShift = driverData?.shift || busData?.shift || 'Not Set';
  const licenseNumber = driverData?.licenseNumber || 'Not Provided';
  const driverId = driverData?.driverId || driverData?.employeeId || 'Not Set';

  useEffect(() => {
    if (userData && userData.role !== "driver") {
      router.push(`/${userData.role}`);
    }
  }, [userData, router]);



  return (
    <div className="flex-1 bg-[#FFF6F3]/40 dark:bg-[#0A0D16] relative overflow-hidden pb-16 md:pb-8">
      <div className="max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 pt-3 sm:pt-5 pb-6 sm:pb-10 space-y-6 sm:space-y-7 relative z-10">

        {/* Clean Modern Header */}
        <div className="relative overflow-hidden rounded-2xl md:rounded-3xl bg-gradient-to-r from-rose-400 via-amber-300 to-rose-500 dark:from-blue-600/70 dark:via-sky-500/50 dark:to-cyan-600/70 p-[1px] md:p-[2px] shadow-lg animate-fade-in">
          <div className="relative bg-white dark:bg-[#0c101d] rounded-2xl md:rounded-3xl p-3.5 sm:p-5 md:p-6 border border-rose-100/60 dark:border-transparent overflow-hidden">
            {/* Subtle Campus Theme Background */}
            <div className="absolute right-0 top-0 w-72 sm:w-96 md:w-[480px] h-full pointer-events-none opacity-30 dark:opacity-20 overflow-hidden [mask-image:linear-gradient(to_left,rgba(0,0,0,1)_0%,rgba(0,0,0,0.6)_45%,transparent_100%)]">
              <Image
                src="/bg/theme-bg.png"
                alt="Campus Theme"
                fill
                sizes="(max-width: 640px) 288px, (max-width: 768px) 384px, 480px"
                className="object-cover object-right"
                loading="lazy"
              />
            </div>
            <div className="relative z-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-3.5 sm:gap-5">
              <div className="space-y-2.5 sm:space-y-3">
                <div className="flex items-center gap-3 sm:gap-4">
                  <div className="p-2.5 sm:p-3 rounded-xl sm:rounded-2xl bg-gradient-to-br from-rose-500 to-red-600 dark:from-blue-600 dark:to-sky-500 text-white shadow-md shadow-rose-500/20 dark:shadow-blue-500/25">
                    <Bus className="h-5 w-5 sm:h-6 sm:w-6" />
                  </div>

                  <div>
                    <h1 className="text-xl md:text-2xl lg:text-3xl font-semibold text-slate-900 dark:text-white leading-tight">
                      {(() => {
                        const rawDriverName = driverData?.fullName || driverData?.name || userData?.name || 'Driver';
                        const driverFirstName = rawDriverName.trim().split(/\s+/)[0];
                        return (
                          <>
                            <span className="hidden md:inline">Welcome back, {driverFirstName}!</span>
                            <span className="inline md:hidden">Welcome {driverFirstName}!</span>
                          </>
                        );
                      })()}
                    </h1>
                    <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-medium">
                      {new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
                    </p>
                  </div>
                </div>

                {/* Enhanced Live Status Badges - Compact Row on Mobile */}
                <div className="flex items-center gap-2 flex-wrap">
                  <Badge className={`px-2.5 py-1 sm:px-3.5 sm:py-1.5 text-[10px] sm:text-xs font-medium border ${hasActiveTrip ? 'bg-gradient-to-r from-green-500 to-emerald-600 text-white border-green-300/50 shadow-sm' : 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 border-gray-300 dark:border-gray-600'}`}>
                    <span className="flex items-center gap-1.5">
                      <span className={`w-1.5 h-1.5 rounded-full ${hasActiveTrip ? 'bg-white animate-pulse' : 'bg-gray-400'}`} />
                      {hasActiveTrip ? 'Live' : 'Idle'}
                    </span>
                  </Badge>
                  {driverShift && (
                    <Badge className="flex-shrink-0 px-2.5 py-1 sm:px-3.5 sm:py-1.5 text-[10px] sm:text-xs bg-rose-50 dark:bg-blue-900/30 text-rose-700 dark:text-blue-300 border border-rose-200/70 dark:border-blue-700/50 font-medium shadow-xs whitespace-nowrap">
                      <Clock className="h-3 w-3 mr-1" />
                      {driverShift} Shift
                    </Badge>
                  )}
                </div>
              </div>

              {/* Action Buttons - Horizontal Row on Mobile */}
              <div className="grid grid-cols-2 sm:flex sm:flex-row gap-2.5 w-full md:w-auto">
                {hasActiveTrip ? (
                  <Button
                    onClick={() => router.push('/driver/live-tracking')}
                    disabled={false}
                    className="group relative overflow-hidden bg-gradient-to-r from-rose-600 to-red-600 hover:from-rose-500 hover:to-red-500 text-white font-medium shadow-md shadow-rose-500/20 transform active:scale-95 transition-all duration-200 px-3 py-2.5 sm:px-5 sm:py-2.5 h-10 sm:h-11 rounded-xl border border-rose-400/30"
                  >
                    <span className="relative flex items-center justify-center gap-1.5">
                      <StopCircle className="h-4 w-4 shrink-0" />
                      <span className="text-xs sm:text-sm">End Trip</span>
                    </span>
                  </Button>
                ) : (
                  <Button
                    onClick={() => router.push('/driver/live-tracking?initiate=true')}
                    disabled={busData?.status === 'inactive'}
                    className={`group relative overflow-hidden font-medium shadow-md transform transition-all duration-200 px-3 py-2.5 sm:px-5 sm:py-2.5 h-10 sm:h-11 rounded-xl border ${busData?.status === 'inactive'
                      ? 'bg-gray-500 text-gray-200 border-gray-400 cursor-not-allowed opacity-70'
                      : 'bg-gradient-to-r from-rose-500 via-rose-600 to-rose-700 hover:from-rose-400 hover:to-rose-600 dark:from-blue-600 dark:via-blue-600 dark:to-sky-600 dark:hover:from-blue-500 dark:hover:via-blue-500 dark:hover:to-sky-500 text-white border-rose-400/30 dark:border-transparent shadow-rose-500/20 dark:shadow-none active:scale-95'
                      }`}
                  >
                    <span className="relative flex items-center justify-center gap-1.5">
                      <PlayCircle className="h-4 w-4 shrink-0" />
                      <span className="text-xs sm:text-sm">Start Trip</span>
                    </span>
                  </Button>
                )}
                <Link href="/driver/scan-pass" className="flex-1">
                  <Button className="w-full group relative overflow-hidden bg-white hover:bg-rose-50 text-rose-600 border border-rose-200/70 dark:bg-gradient-to-r dark:from-cyan-500 dark:via-teal-600 dark:to-emerald-500 dark:hover:from-cyan-600 dark:hover:via-teal-700 dark:hover:to-emerald-600 dark:text-white dark:border-transparent dark:shadow-none font-medium shadow-md transform active:scale-95 transition-all duration-200 px-3 py-2.5 sm:px-5 sm:py-2.5 h-10 sm:h-11 rounded-xl">
                    <span className="relative flex items-center justify-center gap-1.5">
                      <QrCode className="h-4 w-4 shrink-0" />
                      <span className="text-xs sm:text-sm">Scan Pass</span>
                    </span>
                  </Button>
                </Link>
              </div>
            </div>
          </div>
        </div>

        {/* Premium Trip Status Alert with Glass Effect */}
        {hasActiveTrip && (
          <div className="relative overflow-hidden rounded-2xl animate-slide-in-up">
            <div className="absolute inset-0 bg-gradient-to-r from-green-500 to-emerald-600 opacity-10 blur-2xl" />
            <div className="relative bg-gradient-to-br from-green-50 to-emerald-50 dark:from-green-900/20 dark:to-emerald-900/20 backdrop-blur-xl border-2 border-green-200 dark:border-green-700 rounded-2xl p-4 shadow-lg shadow-green-500/20">
              <div className="flex items-start gap-4">
                <div className="relative">
                  <div className="absolute inset-0 bg-green-500 rounded-full blur-md opacity-50 animate-pulse" />
                  <div className="relative p-3 rounded-full bg-gradient-to-br from-green-500 to-emerald-600 shadow-lg">
                    <Activity className="h-6 w-6 text-white" />
                  </div>
                </div>
                <div className="flex-1">
                  <div className="flex items-center gap-2 mb-1">
                    <p className="text-base font-bold text-green-900 dark:text-green-100">
                      Trip is Active
                    </p>
                    <Badge className="bg-green-600 text-white px-2 py-0.5 text-xs font-bold animate-pulse">
                      LIVE
                    </Badge>
                  </div>
                  <p className="text-sm text-green-700 dark:text-green-300 font-medium">
                    Students are tracking your location in real-time
                  </p>
                </div>
                <div className="hidden md:block">
                  <div className="flex items-center gap-1">
                    <div className="w-2 h-2 rounded-full bg-green-500 animate-ping" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Enhanced KPI Stats Grid - 2x2 on Mobile */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-6 animate-slide-in-up">
          {/* Students Count Card */}
          <Card className="group relative overflow-hidden shadow-md hover:shadow-xl transition-all duration-300 bg-gradient-to-br from-blue-50 to-cyan-50 dark:from-blue-950/30 dark:to-cyan-950/30 border border-blue-200/70 dark:border-blue-900/30">
            <CardContent className="relative p-2.5 sm:p-4">
              <div className="flex items-start justify-between mb-2">
                <div className="flex-1">
                  <p className="text-[10px] sm:text-xs font-medium text-blue-600 dark:text-blue-400 mb-1">Total Students</p>
                  <div className="flex items-baseline gap-1 sm:gap-2">
                    <p className="text-2xl sm:text-3xl font-bold text-gray-900 dark:text-white">
                      {studentCount}
                    </p>
                  </div>
                </div>

                <div className="p-2 sm:p-2.5 rounded-xl bg-gradient-to-br from-blue-500 to-cyan-600 shadow-sm">
                  <Users className="h-4 w-4 sm:h-5 sm:w-5 text-white" />
                </div>
              </div>

              <p className="text-[10px] sm:text-xs text-gray-600 dark:text-gray-400 font-normal mb-2">Assigned to your bus</p>

              <div className="p-2 sm:p-2.5 bg-white/70 dark:bg-gray-800/50 rounded-xl border border-gray-100 dark:border-gray-700/50">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-2 w-full">
                  <div className="flex items-center justify-between sm:justify-start gap-2 text-[10px] sm:text-xs">
                    <span className="text-gray-600 dark:text-gray-300 font-normal whitespace-nowrap">Morning:</span>
                    <span className="font-semibold text-gray-900 dark:text-white">{busData?.load?.morningCount || 0}</span>
                  </div>
                  <div className="hidden sm:block w-px h-3 bg-gray-300 dark:bg-gray-600 opacity-50"></div>
                  <div className="w-full sm:hidden h-px bg-gray-200 dark:bg-gray-700"></div>
                  <div className="flex items-center justify-between sm:justify-start gap-2 text-[10px] sm:text-xs">
                    <span className="text-gray-600 dark:text-gray-300 font-normal whitespace-nowrap">Evening:</span>
                    <span className="font-semibold text-gray-900 dark:text-white">{busData?.load?.eveningCount || 0}</span>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Route Stops Card */}
          <Card className="group relative overflow-hidden shadow-md hover:shadow-xl transition-all duration-300 bg-gradient-to-br from-teal-50 to-cyan-50 dark:from-teal-950/30 dark:to-cyan-950/30 border border-teal-200/70 dark:border-teal-900/30">
            <CardContent className="relative p-2.5 sm:p-4">
              <div className="flex items-start justify-between mb-2">
                <div className="flex-1">
                  <p className="text-[10px] sm:text-xs font-medium text-teal-700 dark:text-teal-400 mb-1">Route Stops</p>
                  <div className="flex items-baseline gap-1 sm:gap-2">
                    <p className="text-2xl sm:text-3xl font-bold text-gray-900 dark:text-white">
                      {routeStopCount}
                    </p>
                  </div>
                </div>

                <div className="p-2 sm:p-2.5 rounded-xl bg-gradient-to-br from-teal-500 to-cyan-600 shadow-sm">
                  <MapPin className="h-4 w-4 sm:h-5 sm:w-5 text-white" />
                </div>
              </div>

              <p className="text-[10px] sm:text-xs text-gray-600 dark:text-gray-400 font-normal mb-2">Total stops on route</p>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[10px] sm:text-xs">
                  <span className="text-gray-500 dark:text-gray-400 font-normal">Assigned Route</span>
                  <span className="text-teal-700 dark:text-teal-400 font-semibold max-w-[60%] truncate text-right">
                    {routeData?.routeName || routeData?.id || formatIdForDisplay(busData?.routeId) || 'N/A'}
                  </span>
                </div>
                <div className="flex items-center justify-between pt-1 border-t border-teal-100 dark:border-teal-800/30 text-[10px] sm:text-xs">
                  <span className="text-gray-500 dark:text-gray-400 font-normal">Start</span>
                  <span className="text-teal-700 dark:text-teal-400 font-semibold text-right truncate max-w-[60%]">
                    {routeData?.stops && routeData.stops.length > 0
                      ? (typeof routeData.stops[0] === 'string' ? routeData.stops[0] : routeData.stops[0].name || 'Unknown')
                      : 'N/A'}
                  </span>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Shift Timing Card */}
          <Card className="group relative overflow-hidden shadow-md hover:shadow-xl transition-all duration-300 bg-gradient-to-br from-orange-50 to-amber-50 dark:from-orange-950/30 dark:to-amber-950/30 border border-orange-200/70 dark:border-orange-900/30">
            <CardContent className="relative p-2.5 sm:p-4">
              <div className="flex items-start justify-between mb-2">
                <div className="flex-1">
                  <p className="text-[10px] sm:text-xs font-medium text-orange-600 dark:text-orange-400 mb-1">Shift Timing</p>
                  <div className="flex items-baseline gap-1 sm:gap-2">
                    <p className="text-2xl sm:text-3xl font-bold text-gray-900 dark:text-white">
                      {driverShift === 'Both' ? 'Both' : driverShift?.split(' ')[0] || 'N/A'}
                    </p>
                  </div>
                </div>

                <div className="p-2 sm:p-2.5 rounded-xl bg-gradient-to-br from-orange-500 to-amber-600 shadow-sm">
                  <Clock className="h-4 w-4 sm:h-5 sm:w-5 text-white" />
                </div>
              </div>

              <p className="text-[10px] sm:text-xs text-gray-600 dark:text-gray-400 font-normal mb-2 truncate">
                {driverShift === 'Morning' ? '7:00 AM - 1:00 PM' : driverShift === 'Evening' ? '1:00 PM - 7:00 PM' : 'Flexible timing'}
              </p>

              <div className="flex items-center gap-2 px-2.5 py-1.5 bg-orange-100/80 dark:bg-orange-900/20 rounded-lg">
                <Clock className="h-3.5 w-3.5 text-orange-600 dark:text-orange-400" />
                <span className="text-xs font-medium text-orange-700 dark:text-orange-300">Regular Shift</span>
              </div>
            </CardContent>
          </Card>

          {/* Trip Status Card */}
          <Card className="group relative overflow-hidden shadow-md hover:shadow-xl transition-all duration-300 bg-gradient-to-br from-green-50 to-emerald-50 dark:from-green-950/30 dark:to-emerald-950/30 border border-green-200/70 dark:border-green-900/30">
            <CardContent className="relative p-2.5 sm:p-4">
              <div className="flex items-start justify-between mb-2">
                <div className="flex-1">
                  <p className="text-[10px] sm:text-xs font-medium text-green-600 dark:text-green-400 mb-1">Trip Status</p>
                  <div className="flex items-baseline gap-1 sm:gap-2">
                    <p className="text-2xl sm:text-3xl font-bold text-gray-900 dark:text-white">
                      {hasActiveTrip ? 'EnRoute' : 'Idle'}
                    </p>
                  </div>
                </div>

                <div className="p-2 sm:p-2.5 rounded-xl bg-gradient-to-br from-green-500 to-emerald-600 shadow-sm">
                  <Activity className="h-4 w-4 sm:h-5 sm:w-5 text-white" />
                </div>
              </div>

              <p className="text-[10px] sm:text-xs text-gray-600 dark:text-gray-400 font-normal mb-2">
                {hasActiveTrip ? 'Trip in progress' : 'Ready to start'}
              </p>

              <div className={`flex items-center justify-center gap-2 px-2.5 py-1.5 rounded-lg ${hasActiveTrip ? 'bg-green-100 dark:bg-green-900/30' : 'bg-gray-100 dark:bg-gray-800'}`}>
                <span className={`text-xs font-medium ${hasActiveTrip ? 'text-green-700 dark:text-green-300' : 'text-gray-600 dark:text-gray-400'}`}>
                  {hasActiveTrip ? 'On route' : 'Inactive'}
                </span>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Bus & Route Details — exact match to Student Dashboard Bus Assigned card */}
        <div className="animate-slide-in-up mt-1">
          <div className="w-full min-w-0 rounded-2xl md:rounded-3xl border border-rose-200/90 dark:border-white/10 bg-white dark:bg-gray-900 shadow-xl shadow-rose-950/5 dark:shadow-xl overflow-hidden p-5 sm:p-6 space-y-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-500 dark:text-blue-400">
                  <Bus className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-white">Bus & Route Details</h3>
                  <p className="text-[11px] text-gray-500 dark:text-slate-400 font-normal">Assigned vehicle & transit route</p>
                </div>
              </div>
            </div>

            <div className="w-full min-w-0">
              {(busData || routeData) ? (
                <div className="space-y-5">
                  {/* 2x2 / 4-Col Details Grid matching Student Bus Assigned */}
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4">
                    <div className="p-2.5 sm:p-3 rounded-xl bg-rose-50/60 dark:bg-white/[0.04] border border-rose-200/70 dark:border-white/10 space-y-1 min-w-0 text-center">
                      <p className="text-[10px] font-medium text-slate-500 dark:text-slate-400 flex items-center justify-center gap-1.5">
                        <Navigation className="h-3 w-3 text-blue-500 dark:text-blue-400 shrink-0" />
                        Route
                      </p>
                      <p className="text-xs sm:text-sm font-medium text-slate-900 dark:text-white truncate">
                        {routeData?.routeName || (busData ? `Route-${busData?.id?.replace('bus_', '') || busData?.busId?.replace('bus_', '') || '1'}` : 'N/A')}
                      </p>
                    </div>

                    <div className="p-2.5 sm:p-3 rounded-xl bg-rose-50/60 dark:bg-white/[0.04] border border-rose-200/70 dark:border-white/10 space-y-1 min-w-0 text-center">
                      <p className="text-[10px] font-medium text-slate-500 dark:text-slate-400 flex items-center justify-center gap-1.5">
                        <Bus className="h-3 w-3 text-cyan-500 dark:text-cyan-400 shrink-0" />
                        Bus Vehicle
                      </p>
                      <p className="text-xs sm:text-sm font-medium text-slate-900 dark:text-white truncate">
                        {busData?.busNumber || (busData ? `Bus-${busData?.busId?.replace('bus_', '') || '1'}` : 'Assigned')}
                      </p>
                    </div>

                    <div className="p-2.5 sm:p-3 rounded-xl bg-rose-50/60 dark:bg-white/[0.04] border border-rose-200/70 dark:border-white/10 space-y-1 min-w-0 text-center">
                      <p className="text-[10px] font-medium text-slate-500 dark:text-slate-400 flex items-center justify-center gap-1.5">
                        <Users className="h-3 w-3 text-teal-500 dark:text-teal-400 shrink-0" />
                        Capacity
                      </p>
                      <p className="text-xs sm:text-sm font-medium text-slate-900 dark:text-white truncate">
                        {busData?.totalCapacity ? `${busData.currentMembers || 0}/${busData.totalCapacity} Seats` : `${busData?.capacity || 50} Seats`}
                      </p>
                    </div>

                    <div className="p-2.5 sm:p-3 rounded-xl bg-rose-50/60 dark:bg-white/[0.04] border border-rose-200/70 dark:border-white/10 space-y-1 min-w-0 text-center">
                      <p className="text-[10px] font-medium text-slate-500 dark:text-slate-400 flex items-center justify-center gap-1.5">
                        <Clock className="h-3 w-3 text-sky-500 dark:text-sky-400 shrink-0" />
                        Shift
                      </p>
                      <p className="text-xs sm:text-sm font-medium text-slate-900 dark:text-white truncate capitalize">
                        {driverShift === 'M+E' || driverShift === 'Both' ? 'Morning & Evening' : driverShift}
                      </p>
                    </div>
                  </div>

                  {/* All Stops — collapsible grid matching Track Bus How it Works */}
                  {routeData?.stops && routeData.stops.length > 0 ? (
                    <div className="pt-4 border-t border-rose-100/80 dark:border-white/10">
                      <button
                        type="button"
                        onClick={() => setShowWaypoints((prev) => !prev)}
                        aria-expanded={showWaypoints}
                        aria-controls="driver-waypoints-panel"
                        className="w-full flex items-center justify-between pb-2.5 cursor-pointer group"
                      >
                        <span className="flex items-center gap-2">
                          <MapPin className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                          <span className="text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-300 group-hover:text-slate-900 dark:group-hover:text-white transition-colors">
                            Route Waypoints
                          </span>
                        </span>
                        <span className="text-xs text-slate-500 group-hover:text-slate-800 dark:text-slate-400 dark:group-hover:text-white flex items-center gap-1 font-medium transition-colors">
                          <span>{showWaypoints ? 'Hide' : 'Show'}</span>
                          <ChevronUp
                            className={`h-3.5 w-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none ${
                              showWaypoints ? 'rotate-0' : 'rotate-180'
                            }`}
                            aria-hidden="true"
                          />
                        </span>
                      </button>

                      <div
                        id="driver-waypoints-panel"
                        aria-hidden={!showWaypoints}
                        style={{ contain: 'layout style' }}
                        className={`grid transition-[grid-template-rows,opacity] duration-[240ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
                          showWaypoints
                            ? 'grid-rows-[1fr] opacity-100'
                            : 'grid-rows-[0fr] opacity-0 pointer-events-none'
                        }`}
                      >
                        <div className="overflow-hidden">
                          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2 pt-0.5">
                            {routeData.stops.map((stop: any, idx: number) => {
                              const isLastOdd =
                                routeData.stops.length % 2 === 1 && idx === routeData.stops.length - 1;
                              return (
                                <div
                                  key={idx}
                                  className={`flex items-center gap-2 p-2 rounded-xl bg-slate-50/80 dark:bg-white/[0.03] border border-slate-100 dark:border-white/5 min-w-0 ${
                                    isLastOdd ? 'col-span-2 sm:col-span-1 justify-center sm:justify-start' : ''
                                  }`}
                                >
                                  <div className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center text-[10px] font-medium shrink-0">
                                    {idx + 1}
                                  </div>
                                  <span className="text-[11px] sm:text-xs font-normal text-slate-700 dark:text-slate-300 leading-tight truncate">
                                    {typeof stop === 'string' ? stop : stop.name || stop.stop_name || `Stop ${idx + 1}`}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="text-center py-3">
                      <Bus className="h-7 w-7 text-slate-400 dark:text-slate-600 mx-auto mb-1.5" />
                      <p className="text-xs text-slate-500 dark:text-slate-400">No stop sequence assigned yet</p>
                    </div>
                  )}
                </div>
              ) : loading ? (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4 animate-pulse">
                  {[0, 1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className="p-2.5 sm:p-3 rounded-xl bg-rose-50/60 dark:bg-white/[0.04] border border-rose-200/70 dark:border-white/10 space-y-2"
                    >
                      <div className="h-3 w-12 mx-auto rounded bg-slate-200/80 dark:bg-white/10" />
                      <div className="h-4 w-20 mx-auto rounded bg-slate-200 dark:bg-white/15" />
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-center py-6">
                  <div className="mx-auto w-11 h-11 rounded-2xl bg-slate-100 dark:bg-white/[0.05] border border-slate-200/80 dark:border-white/10 flex items-center justify-center text-slate-500 dark:text-slate-400 mb-2">
                    <Bus className="h-5 w-5" />
                  </div>
                  <p className="text-sm font-medium text-slate-700 dark:text-slate-300">No bus or route assigned</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Contact the transport office for your assignment.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Driver Service Details */}
        <div className="w-full mt-1">
          <div className="w-full min-w-0 rounded-2xl md:rounded-3xl border border-rose-200/90 dark:border-white/10 bg-white dark:bg-gray-900 shadow-xl shadow-rose-950/5 dark:shadow-xl overflow-hidden p-5 sm:p-6 space-y-5">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-500 dark:text-blue-400">
                <Award className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-white">Service Details</h3>
                <p className="text-[11px] text-gray-500 dark:text-slate-400 font-normal">Your employment summary</p>
              </div>
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3 sm:gap-4">
                {/* Employee ID */}
                <div className="p-3 sm:p-4 bg-emerald-50/60 dark:bg-emerald-950/20 rounded-xl border border-emerald-100/80 dark:border-emerald-900/30 text-center space-y-1.5">
                  <div className="flex items-center justify-center gap-1.5">
                    <Hash className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <p className="text-[11px] sm:text-xs font-medium text-emerald-900 dark:text-emerald-300">Employee ID</p>
                  </div>
                  <p className="text-sm sm:text-base font-semibold text-emerald-700 dark:text-emerald-400 break-all">
                    {driverData?.driverId || driverData?.employeeId || 'N/A'}
                  </p>
                </div>

                {/* Joining Date */}
                <div className="p-3 sm:p-4 bg-slate-50/80 dark:bg-slate-800/40 rounded-xl border border-slate-200/80 dark:border-slate-700/50 text-center space-y-1.5">
                  <div className="flex items-center justify-center gap-1.5">
                    <Clock className="h-3.5 w-3.5 text-slate-600 dark:text-slate-300 shrink-0" />
                    <p className="text-[11px] sm:text-xs font-medium text-slate-700 dark:text-slate-300">Joining Date</p>
                  </div>
                  <p className="text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100">
                    {(() => {
                      if (!driverData?.joiningDate) return 'N/A';
                      const d = new Date(driverData.joiningDate);
                      if (Number.isNaN(d.getTime())) return 'N/A';
                      return d.toLocaleDateString('en-IN', {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      });
                    })()}
                  </p>
                </div>
              </div>

              {/* Experience — full width */}
              <div className="p-3.5 sm:p-4 bg-blue-50/60 dark:bg-blue-950/20 rounded-xl border border-blue-100/80 dark:border-blue-900/30 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="p-1.5 rounded-lg bg-blue-100 dark:bg-blue-500/20 shrink-0">
                    <Clock className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  </div>
                  <p className="text-xs sm:text-sm font-medium text-blue-900 dark:text-blue-300">Experience</p>
                </div>
                <p className="text-sm sm:text-base font-semibold text-blue-700 dark:text-blue-400 text-right">
                  {(() => {
                    if (!driverData?.joiningDate) return 'N/A';
                    const now = new Date();
                    const joiningDate = new Date(driverData.joiningDate);
                    if (Number.isNaN(joiningDate.getTime())) return 'N/A';
                    const diff = now.getTime() - joiningDate.getTime();
                    const years = Math.floor(diff / (1000 * 60 * 60 * 24 * 365));
                    const months = Math.floor((diff % (1000 * 60 * 60 * 24 * 365)) / (1000 * 60 * 60 * 24 * 30));

                    let text = '';
                    if (years > 0) text += `${years} year${years !== 1 ? 's' : ''} `;
                    if (months > 0) text += `${months} month${months !== 1 ? 's' : ''}`;
                    if (!text) return '0 months';
                    return text.trim();
                  })()}
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
