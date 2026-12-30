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
	formatDate,
	getUserProfile,
	ModeratorProfile
} from "@/lib/profile-service";
import { safeImageSrc } from "@/lib/security/url-sanitizer";
import {
	Briefcase, Building,
	Calendar,
	Camera,
	Clock,
	Home,
	IdCard,
	Mail, Phone,
	Shield,
	User
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect,useState } from "react";

export default function ModeratorProfilePage() {
  const { currentUser, userData } = useAuth();
  const router = useRouter();
  const { addToast } = useToast();
  const [profile, setProfile] = useState<ModeratorProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [showProfileUpdateModal, setShowProfileUpdateModal] = useState(false);

  useEffect(() => {
    if (userData && userData.role !== "moderator") {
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
        const data = await getUserProfile(currentUser.uid, 'moderator', token);

        if (!data) {
          setNotFound(true);
        } else {
          const resolvedPhoto =
            data.profilePhotoUrl ||
            userData?.profilePhotoUrl ||
            undefined;
          setProfile({ ...(data as ModeratorProfile), profilePhotoUrl: resolvedPhoto });
        }
      } catch (err) {
        console.error('Error fetching profile:', err);
        setError('Failed to load profile. Please try again.');
      } finally {
        setLoading(false);
      }
    }

    fetchProfile();
  }, [currentUser, userData, router]);

  // Handle direct profile image update (no approval needed for moderators)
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
          targetType: 'moderator',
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

  const moderatorCode = profile?.employeeId || 'N/A';
  const moderatorInitials = (profile?.fullName || 'Moderator')
    .split(' ')
    .map((n) => n[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);

  return (
    <ProfileShell loading={loading} error={error} notFound={notFound}>
      {profile && (
        <div className="flex-1 bg-gray-50 dark:bg-gray-950 py-4 sm:py-8 px-3 sm:px-4 pb-12">
          <div className="max-w-7xl mx-auto space-y-0">

            {/* Moderator ID Card */}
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
                      <Shield className="h-4 w-4" />
                    </div>
                    <div className="leading-tight">
                      <p className="text-[11px] sm:text-xs font-bold tracking-wide text-slate-900 dark:text-white">
                        ADTU ITMS
                      </p>
                      <p className="text-[10px] font-medium text-slate-600 dark:text-blue-100">
                        Moderator ID Card
                      </p>
                    </div>
                  </div>

                  <Badge className="bg-blue-600 hover:bg-blue-600 text-white border-0 text-[11px] font-semibold px-2.5 py-0.5 rounded-full shadow-xs shrink-0">
                    Moderator
                  </Badge>
                </div>
              </div>

              {/* ID Body */}
              <div className="px-5 sm:px-8 pb-6">
                {/* Centered Circular Portrait overlapping banner + Name & Employee ID */}
                <div className="flex flex-col items-center text-center -mt-12 sm:-mt-14 relative z-10">
                  <div className="relative">
                    <Avatar className="h-24 w-24 sm:h-28 sm:w-28 rounded-full border-4 border-white dark:border-gray-900 shadow-md bg-white dark:bg-slate-800">
                      <AvatarImage
                        src={profile.profilePhotoUrl ? (safeImageSrc(profile.profilePhotoUrl, '') || undefined) : undefined}
                        alt={profile.fullName}
                        className="object-cover rounded-full"
                      />
                      <AvatarFallback className="rounded-full text-2xl sm:text-3xl font-bold bg-blue-600 text-white">
                        {moderatorInitials}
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
                    {moderatorCode}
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
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                    <InfoRow label="Email" value={profile.email} icon={Mail} valueClassName="truncate" />
                    <InfoRow label="Phone" value={profile.phone} icon={Phone} />
                    <InfoRow label="Alternate phone" value={profile.altPhone} icon={Phone} />
                    <InfoRow label="Date of birth" value={formatDate(profile.dob)} icon={Calendar} />
                    <InfoRow label="Aadhaar number" value={profile.aadharNumber} icon={Shield} />
                    <InfoRow label="Address" value={profile.address} icon={Home} valueClassName="break-words" />
                  </div>
                </CardContent>
              </Card>

              {/* Moderator Information */}
              <Card className="group relative overflow-hidden border border-slate-200/80 dark:border-white/10 shadow-sm hover:shadow-md transition-shadow duration-200 bg-white dark:bg-gray-900 pt-0 gap-0 mb-4 sm:mb-6 rounded-2xl">
                <div className="bg-sky-50/70 dark:bg-sky-950/20 border-b border-sky-200/60 dark:border-sky-800/30 p-4 sm:p-5">
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-xl bg-sky-100/80 text-sky-700 dark:bg-sky-500/15 dark:text-sky-400">
                      <Shield className="h-4 w-4 sm:h-5 sm:w-5" />
                    </div>
                    <div>
                      <h3 className="text-base sm:text-lg font-semibold text-slate-900 dark:text-white">Moderator information</h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Service details</p>
                    </div>
                  </div>
                </div>
                <CardContent className="p-4 sm:p-6 space-y-3 sm:space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                    <InfoRow label="Joining Date" value={formatDate(profile.joiningDate)} icon={Calendar} />
                    <InfoRow label="Years of Service" value={profile.yearsOfService} icon={Clock} />
                    <InfoRow label="Managing Team" value="Transportation - AdtU" icon={Building} />
                    <InfoRow label="Employee ID" value={profile.employeeId} icon={Briefcase} />
                  </div>
                </CardContent>
              </Card>

              {/* Service Summary (Swapped before Account Information) */}
              <Card className="group relative overflow-hidden border border-slate-200/80 dark:border-white/10 shadow-sm hover:shadow-md transition-shadow duration-200 bg-white dark:bg-gray-900 pt-0 gap-0 mb-4 sm:mb-6 rounded-2xl">
                <div className="bg-slate-50/90 dark:bg-white/[0.03] border-b border-slate-200/80 dark:border-white/10 p-4 sm:p-5">
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-xl bg-blue-100/70 text-blue-700 dark:bg-blue-500/15 dark:text-blue-400">
                      <Briefcase className="h-4 w-4 sm:h-5 sm:w-5" />
                    </div>
                    <div>
                      <h3 className="text-base sm:text-lg font-semibold text-slate-900 dark:text-white">Service summary</h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Moderator overview</p>
                    </div>
                  </div>
                </div>
                <CardContent className="p-4 sm:p-6">
                  <div className="grid grid-cols-2 gap-3 sm:gap-4">
                    <div className="p-3 sm:p-4 bg-gradient-to-r from-orange-50 to-red-50 dark:from-orange-950/30 dark:to-red-950/30 rounded-xl border border-orange-200 dark:border-orange-800 hover:shadow-md transition-shadow flex flex-col items-center justify-center text-center gap-1.5">
                      <div className="p-2 rounded-lg bg-orange-100 dark:bg-orange-900/50">
                        <Calendar className="h-4 w-4 text-orange-600 dark:text-orange-400" />
                      </div>
                      <div className="text-xs sm:text-sm font-medium text-orange-600 dark:text-orange-400 truncate max-w-full">
                        {formatDate(profile.joiningDate)}
                      </div>
                      <div className="text-[10px] sm:text-xs text-orange-700 dark:text-orange-300">Joined date</div>
                    </div>
                    <div className="p-3 sm:p-4 bg-gradient-to-r from-green-50 to-emerald-50 dark:from-green-950/30 dark:to-emerald-950/30 rounded-xl border border-green-200 dark:border-green-800 hover:shadow-md transition-shadow flex flex-col items-center justify-center text-center gap-1.5">
                      <div className="p-2 rounded-lg bg-green-100 dark:bg-green-900/50">
                        <Clock className="h-4 w-4 text-green-600 dark:text-green-400" />
                      </div>
                      <div className="text-xs sm:text-sm font-medium text-green-600 dark:text-green-400 truncate max-w-full">
                        {profile.yearsOfService || 'N/A'}
                      </div>
                      <div className="text-[10px] sm:text-xs text-green-700 dark:text-green-300">Years of service</div>
                    </div>
                    <div className="p-3 sm:p-4 bg-gradient-to-r from-amber-50 to-yellow-50 dark:from-amber-950/30 dark:to-yellow-950/20 rounded-xl border border-amber-200 dark:border-amber-800/60 hover:shadow-md transition-shadow flex flex-col items-center justify-center text-center gap-1.5">
                      <div className="p-2 rounded-lg bg-amber-100 dark:bg-amber-900/40">
                        <Building className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                      </div>
                      <div className="text-xs sm:text-sm font-medium text-amber-700 dark:text-amber-300 truncate max-w-full">
                        Transportation
                      </div>
                      <div className="text-[10px] sm:text-xs text-amber-800 dark:text-amber-300/80">Managing team</div>
                    </div>
                    <div className="p-3 sm:p-4 bg-gradient-to-r from-blue-50 to-cyan-50 dark:from-blue-950/30 dark:to-cyan-950/30 rounded-xl border border-blue-200 dark:border-blue-800 hover:shadow-md transition-shadow flex flex-col items-center justify-center text-center gap-1.5">
                      <div className="p-2 rounded-lg bg-blue-100 dark:bg-blue-900/50">
                        <IdCard className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                      </div>
                      <div className="text-xs sm:text-sm font-medium text-blue-600 dark:text-blue-400 truncate max-w-full">
                        {profile.employeeId || 'N/A'}
                      </div>
                      <div className="text-[10px] sm:text-xs text-blue-700 dark:text-blue-300">Employee ID</div>
                    </div>
                  </div>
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
                <CardContent className="p-4 sm:p-6 space-y-2">
                  <InfoRow label="Role" value="Moderator" icon={User} />
                  <InfoRow label="Approved by" value={profile.approvedBy || profile.createdBy || 'System'} icon={User} />
                  <InfoRow label="Created at" value={formatDate(profile.createdAt)} icon={Calendar} />
                  <InfoRow label="Last updated" value={formatDate(profile.updatedAt)} icon={Calendar} />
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
