"use client";

import {
	InfoRow,
	ProfileShell
} from "@/components/profile/ProfileComponents";
import ProfileImageUpdateModal from "@/components/ProfileImageUpdateModal";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useAuth } from "@/contexts/auth-context";
import { useToast } from "@/contexts/toast-context";
import {
	DriverProfile,
	formatDate,
	getUserProfile
} from "@/lib/profile-service";
import { safeImageSrc } from "@/lib/security/url-sanitizer";
import { formatIdForDisplay } from "@/lib/utils";
import { normalizeShift } from "@/lib/utils/shift-utils";
import {
	Briefcase,
	Bus,
	Calendar,
	Camera,
	Clock,
	CreditCard,
	Hash,
	Mail,Phone,
	Route as RouteIcon,
	Shield,
	User
} from "lucide-react";
import { useRouter } from "next/navigation";
import { startTransition, useEffect, useState } from "react";

export default function DriverProfilePage() {
  const { currentUser, userData } = useAuth();
  const router = useRouter();
  const { addToast } = useToast();
  const [profile, setProfile] = useState<DriverProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [showProfileUpdateModal, setShowProfileUpdateModal] = useState(false);

  useEffect(() => {
    if (userData && userData.role !== "driver") {
      router.push(`/${userData.role}`);
      return;
    }

    async function fetchProfile() {
      if (!currentUser?.uid) {
        setLoading(false);
        return;
      }

      try {
        setLoading(true);
        const token = await currentUser.getIdToken();
        const data = await getUserProfile(currentUser.uid, 'driver', token);

        startTransition(() => {
          if (!data) {
            setNotFound(true);
          } else {
            const resolvedPhoto =
              data.profilePhotoUrl ||
              userData?.profilePhotoUrl ||
              undefined;
            setProfile({ ...(data as DriverProfile), profilePhotoUrl: resolvedPhoto });
          }
        });
      } catch (err) {
        console.error('Error fetching profile:', err);
        setError('Failed to load profile. Please try again.');
      } finally {
        setLoading(false);
      }
    }

    fetchProfile();
  }, [currentUser, userData, router]);

  // Handle direct profile image update (no approval needed for drivers)
  const handleProfileImageUpdate = async (newImageUrl: string) => {
    if (!currentUser) {
      addToast('Please log in to update your profile', 'error');
      return;
    }

    try {
      const idToken = await currentUser.getIdToken();

      const response = await fetch('/api/update-profile-photo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          idToken,
          targetType: 'driver',
          targetId: currentUser.uid,
          newImageUrl,
          oldImageUrl: profile?.profilePhotoUrl,
        }),
      });

      const result = await response.json();

      if (response.ok && result.success) {
        addToast('Profile photo updated successfully!', 'success');
        // Update local state
        setProfile(prev => prev ? { ...prev, profilePhotoUrl: newImageUrl } : prev);
      } else {
        throw new Error(result.error || 'Failed to update profile photo');
      }
    } catch (error: any) {
      console.error('Error updating profile photo:', error);
      addToast(error.message || 'Failed to update profile photo', 'error');
      throw error;
    }
  };

  const normalizedShift = normalizeShift(profile?.shift);
  const formattedShift =
    normalizedShift === 'Both'
      ? 'Morning & Evening'
      : normalizedShift || profile?.shift || 'Not assigned';
  const quickStatsShift =
    normalizedShift === 'Both'
      ? 'Both'
      : normalizedShift || profile?.shift || 'Not assigned';
  const driverCode = profile?.driverId || (profile as any)?.employeeId || 'N/A';
  const assignedBusNumber = profile?.busNumbers?.[0] || 'Not assigned';
  const quickStatsBusNumber = (() => {
    const rawBusId = Array.isArray(profile?.busId) ? profile.busId[0] : profile?.busId;
    const rawId = rawBusId || profile?.busIds?.[0];
    if (rawId) return formatIdForDisplay(rawId);
    const rawNum = profile?.busNumbers?.[0];
    if (rawNum) return rawNum.replace(/\s*\([^)]*\)\s*/g, '').trim().replace(/_/g, '-');
    return 'Not assigned';
  })();
  const driverInitials = (profile?.fullName || 'Pilot')
    .split(' ')
    .map((n) => n[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);

  return (
    <ProfileShell loading={loading} error={error} notFound={notFound}>
      {profile && (
        <div className="flex-1 bg-gray-50 dark:bg-gray-950 py-4 sm:py-8 px-3 sm:px-4 pb-24">
          <div className="max-w-7xl mx-auto space-y-0">

            {/* Driver ID Card */}
            <Card className="mb-6 sm:mb-8 overflow-hidden border border-slate-200 dark:border-white/10 shadow-md bg-white dark:bg-gray-900 p-0 gap-0 rounded-2xl">
              {/* Top Campus Header Strip (clear campus image in light & dark mode) */}
              <div className="relative h-24 sm:h-28 bg-gradient-to-r from-sky-50 via-blue-50 to-white dark:from-slate-900 dark:via-blue-950/60 dark:to-slate-900 border-b border-slate-200/80 dark:border-white/10 overflow-hidden">
                <img
                  src="/bg/theme-bg.png"
                  alt="University Campus"
                  className="absolute inset-0 w-full h-full object-cover object-center opacity-55 dark:opacity-35"
                />
                <div className="absolute inset-0 bg-gradient-to-r from-white/85 via-white/45 to-white/15 dark:from-slate-950/85 dark:via-slate-950/50 dark:to-slate-950/20" />
                <div className="relative z-10 h-full px-4 sm:px-6 flex items-start justify-between pt-3 sm:pt-4 gap-2">
                  <div className="flex items-center gap-2">
                    <div className="p-1.5 rounded-lg bg-blue-600/10 border border-blue-600/20 text-blue-700 dark:bg-white/15 dark:border-white/25 dark:text-white backdrop-blur-xs">
                      <Bus className="h-4 w-4" />
                    </div>
                    <div className="leading-tight">
                      <p className="text-[11px] sm:text-xs font-bold tracking-wide text-slate-900 dark:text-white">
                        ADTU ITMS
                      </p>
                      <p className="text-[10px] font-medium text-slate-600 dark:text-blue-100">
                        Pilot ID Card
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <Badge className="bg-blue-600 hover:bg-blue-600 text-white border-0 text-[11px] font-semibold px-2.5 py-0.5 rounded-full shadow-xs">
                      Pilot
                    </Badge>
                    <Button
                      onClick={() => router.push('/driver')}
                      variant="outline"
                      size="sm"
                      className="hidden sm:inline-flex h-8 px-3 bg-white/90 hover:bg-white text-slate-800 border-slate-200 dark:bg-white/10 dark:hover:bg-white/20 dark:text-white dark:border-white/20 text-xs font-semibold rounded-lg cursor-pointer shadow-xs"
                    >
                      Back to Dashboard
                    </Button>
                  </div>
                </div>
              </div>

              {/* ID Body */}
              <div className="px-5 sm:px-8 pb-6">
                {/* Centered Circular Portrait overlapping banner + Name & Driver ID */}
                <div className="flex flex-col items-center text-center -mt-12 sm:-mt-14 relative z-10">
                  <div className="relative">
                    <Avatar className="h-24 w-24 sm:h-28 sm:w-28 rounded-full border-4 border-white dark:border-gray-900 shadow-md bg-white dark:bg-slate-800">
                      <AvatarImage
                        src={profile.profilePhotoUrl ? (safeImageSrc(profile.profilePhotoUrl, '') || undefined) : undefined}
                        alt={profile.fullName}
                        className="object-cover rounded-full"
                      />
                      <AvatarFallback className="rounded-full text-2xl sm:text-3xl font-bold bg-blue-600 text-white">
                        {driverInitials}
                      </AvatarFallback>
                    </Avatar>
                    <button
                      type="button"
                      onClick={() => setShowProfileUpdateModal(true)}
                      aria-label="Change profile photo"
                      title="Change photo"
                      className="absolute bottom-0.5 right-0.5 h-8 w-8 rounded-full bg-blue-600 hover:bg-blue-700 text-white border-2 border-white dark:border-gray-900 shadow-sm flex items-center justify-center cursor-pointer transition-colors"
                    >
                      <Camera className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <h1 className="mt-3 text-xl sm:text-2xl font-bold text-slate-900 dark:text-white leading-tight">
                    {profile.fullName}
                  </h1>
                  <span className="mt-1.5 text-xs font-mono font-semibold text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-500/15 px-3 py-0.5 rounded-full">
                    {driverCode}
                  </span>
                </div>
              </div>

              {/* ID Footer Strip */}
              <div className="px-4 sm:px-6 py-2.5 bg-slate-50/90 dark:bg-white/[0.02] border-t border-slate-200/80 dark:border-white/10 flex items-center justify-between gap-2 text-[11px]">
                <span className="text-slate-500 dark:text-slate-400 truncate">
                  DOB: <span className="font-semibold text-slate-700 dark:text-slate-200">{formatDate(profile.dob)}</span>
                </span>
                <span className="text-slate-500 dark:text-slate-400 truncate">
                  Joined: <span className="font-semibold text-slate-700 dark:text-slate-200">{formatDate(profile.joiningDate)}</span>
                </span>
              </div>
            </Card>

            {/* Main Content Grid - 2 Columns with Mobile Spacing */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 sm:gap-8 px-2 sm:px-0">

              {/* Personal Information */}
              <Card className="group relative overflow-hidden border border-slate-200/80 dark:border-white/10 shadow-sm hover:shadow-md transition-shadow duration-200 bg-white dark:bg-gray-900 pt-0 gap-0 mb-4 sm:mb-6 rounded-2xl">
                <div className="bg-amber-50/70 dark:bg-amber-950/20 border-b border-amber-200/60 dark:border-amber-800/30 p-4 sm:p-5">
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-xl bg-amber-100/80 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400">
                      <User className="h-4 w-4 sm:h-5 sm:w-5" />
                    </div>
                    <div>
                      <h3 className="text-base sm:text-lg font-semibold text-slate-900 dark:text-white">Personal information</h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Basic personal details</p>
                    </div>
                  </div>
                </div>
                <CardContent className="p-4 sm:p-6 space-y-3 sm:space-y-4">
                  <InfoRow label="Email" value={profile.email} icon={Mail} />
                  <InfoRow label="Phone" value={profile.phone} icon={Phone} />
                  <InfoRow label="Alternate Phone" value={profile.altPhone} icon={Phone} />
                  <InfoRow label="Date of Birth" value={formatDate(profile.dob)} icon={Calendar} />
                  <InfoRow label="License Number" value={profile.licenseNumber} icon={CreditCard} />
                  <InfoRow label="Aadhar Number" value={profile.aadharNumber} icon={Shield} />
                </CardContent>
              </Card>

              {/* Driver Information */}
              <Card className="group relative overflow-hidden border border-slate-200/80 dark:border-white/10 shadow-sm hover:shadow-md transition-shadow duration-200 bg-white dark:bg-gray-900 pt-0 gap-0 mb-4 sm:mb-6 rounded-2xl">
                <div className="bg-sky-50/70 dark:bg-sky-950/20 border-b border-sky-200/60 dark:border-sky-800/30 p-4 sm:p-5">
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-xl bg-sky-100/80 text-sky-700 dark:bg-sky-500/15 dark:text-sky-400">
                      <CreditCard className="h-4 w-4 sm:h-5 sm:w-5" />
                    </div>
                    <div>
                      <h3 className="text-base sm:text-lg font-semibold text-slate-900 dark:text-white">Driver information</h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">License and service details</p>
                    </div>
                  </div>
                </div>
                <CardContent className="p-4 sm:p-6 space-y-3 sm:space-y-4">
                  <InfoRow label="Driver ID" value={profile.driverId || (profile as any).employeeId} icon={Hash} />
                  <InfoRow label="Joining Date" value={formatDate(profile.joiningDate)} icon={Calendar} />
                  <InfoRow label="Years of Service" value={profile.yearsOfService} icon={Clock} />
                  <InfoRow label="Shift" value={formattedShift} icon={Clock} />
                  <InfoRow label="Bus Assigned" value={profile.busNumbers?.[0] || 'Not Assigned'} icon={Bus} />
                  <InfoRow label="Route Assigned" value={profile.routeNames?.[0] || 'Not Assigned'} icon={RouteIcon} />
                </CardContent>
              </Card>

              {/* Account Information */}
              <Card className="group relative overflow-hidden border border-slate-200/80 dark:border-white/10 shadow-sm hover:shadow-md transition-shadow duration-200 bg-white dark:bg-gray-900 pt-0 gap-0 mb-4 sm:mb-6 rounded-2xl">
                <div className="bg-emerald-50/70 dark:bg-emerald-950/20 border-b border-emerald-200/60 dark:border-emerald-800/30 p-4 sm:p-5">
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-xl bg-emerald-100/80 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400">
                      <Shield className="h-4 w-4 sm:h-5 sm:w-5" />
                    </div>
                    <div>
                      <h3 className="text-base sm:text-lg font-semibold text-slate-900 dark:text-white">Account information</h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Account details</p>
                    </div>
                  </div>
                </div>
                <CardContent className="p-4 sm:p-6 space-y-3 sm:space-y-4">
                  <InfoRow label="Role" value="Driver" icon={User} />
                  <InfoRow label="Approved by" value={profile.approvedBy} icon={User} />
                  <InfoRow label="Created At" value={formatDate(profile.createdAt)} icon={Calendar} />
                  <InfoRow label="Last Updated" value={formatDate(profile.updatedAt)} icon={Calendar} />
                </CardContent>
              </Card>

              {/* Quick Stats */}
              <Card className="group relative overflow-hidden border border-slate-200/80 dark:border-white/10 shadow-sm hover:shadow-md transition-shadow duration-200 bg-white dark:bg-gray-900 pt-0 gap-0 mb-4 sm:mb-6 rounded-2xl">
                <div className="bg-slate-50/90 dark:bg-white/[0.03] border-b border-slate-200/80 dark:border-white/10 p-4 sm:p-5">
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-xl bg-blue-100/70 text-blue-700 dark:bg-blue-500/15 dark:text-blue-400">
                      <Briefcase className="h-4 w-4 sm:h-5 sm:w-5" />
                    </div>
                    <div>
                      <h3 className="text-base sm:text-lg font-semibold text-slate-900 dark:text-white">Quick stats</h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Service summary</p>
                    </div>
                  </div>
                </div>
                <CardContent className="p-4 sm:p-6 space-y-3 sm:space-y-4">
                  <div className="grid grid-cols-2 gap-3 sm:gap-4">
                    <div className="p-3 sm:p-4 bg-gradient-to-r from-orange-50 to-red-50 dark:from-orange-950/30 dark:to-red-950/30 rounded-xl border border-orange-200 dark:border-orange-800 hover:shadow-md transition-shadow">
                      <div className="flex items-center gap-2 sm:gap-3">
                        <div className="p-1.5 sm:p-2 rounded-lg bg-orange-100 dark:bg-orange-900/50">
                          <Calendar className="h-3 w-3 sm:h-4 sm:w-4 text-orange-600 dark:text-orange-400" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs sm:text-sm font-medium text-orange-600 dark:text-orange-400 truncate">
                            {formatDate(profile.joiningDate)}
                          </div>
                          <div className="text-[10px] sm:text-xs text-orange-700 dark:text-orange-300">Joined Date</div>
                        </div>
                      </div>
                    </div>
                    <div className="p-3 sm:p-4 bg-gradient-to-r from-green-50 to-emerald-50 dark:from-green-950/30 dark:to-emerald-950/30 rounded-xl border border-green-200 dark:border-green-800 hover:shadow-md transition-shadow">
                      <div className="flex items-center gap-2 sm:gap-3">
                        <div className="p-1.5 sm:p-2 rounded-lg bg-green-100 dark:bg-green-900/50">
                          <Clock className="h-3 w-3 sm:h-4 sm:w-4 text-green-600 dark:text-green-400" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs sm:text-sm font-medium text-green-600 dark:text-green-400 truncate">
                            {quickStatsShift}
                          </div>
                          <div className="text-[10px] sm:text-xs text-green-700 dark:text-green-300">Shift</div>
                        </div>
                      </div>
                    </div>
                    <div className="p-3 sm:p-4 bg-gradient-to-r from-teal-50 to-cyan-50 dark:from-teal-950/30 dark:to-cyan-950/30 rounded-xl border border-teal-200 dark:border-teal-800 hover:shadow-md transition-shadow">
                      <div className="flex items-center gap-2 sm:gap-3">
                        <div className="p-1.5 sm:p-2 rounded-lg bg-teal-100 dark:bg-teal-900/50">
                          <Bus className="h-3 w-3 sm:h-4 sm:w-4 text-teal-600 dark:text-teal-400" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs sm:text-sm font-medium text-teal-600 dark:text-teal-400 truncate">
                            {quickStatsBusNumber}
                          </div>
                          <div className="text-[10px] sm:text-xs text-teal-700 dark:text-teal-300">Bus Number</div>
                        </div>
                      </div>
                    </div>
                    <div className="p-3 sm:p-4 bg-gradient-to-r from-blue-50 to-cyan-50 dark:from-blue-950/30 dark:to-cyan-950/30 rounded-xl border border-blue-200 dark:border-blue-800 hover:shadow-md transition-shadow">
                      <div className="flex items-center gap-2 sm:gap-3">
                        <div className="p-1.5 sm:p-2 rounded-lg bg-blue-100 dark:bg-blue-900/50">
                          <Clock className="h-3 w-3 sm:h-4 sm:w-4 text-blue-600 dark:text-blue-400" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs sm:text-sm font-medium text-blue-600 dark:text-blue-400 truncate">
                            {profile.yearsOfService || 'N/A'}
                          </div>
                          <div className="text-[10px] sm:text-xs text-blue-700 dark:text-blue-300">Years of Service</div>
                        </div>
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>
        </div>
      )}

      {/* Profile Image Update Modal */}
      <ProfileImageUpdateModal
        isOpen={showProfileUpdateModal}
        onClose={() => setShowProfileUpdateModal(false)}
        currentImageUrl={profile?.profilePhotoUrl}
        onConfirm={handleProfileImageUpdate}
        requiresApproval={false}
      />
    </ProfileShell>
  );
}
