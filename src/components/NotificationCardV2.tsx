"use client";

import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card,CardContent } from '@/components/ui/card';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle
} from '@/components/ui/dialog';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAuth } from '@/contexts/auth-context';
import { useToast } from '@/contexts/toast-context';
import { UserNotificationView } from '@/lib/notifications/types';
import { format,formatDistanceToNow } from 'date-fns';
import {
	AlertCircle,
	Bell,
	Bus,
	Calendar,
	CheckCheck,
	Clock,
	Edit,
	Eye,
	Globe,
	MapPin,
	MessageSquare,
	MoreVertical,
	Trash2,
	User,
	X
} from 'lucide-react';
import { memo,useState } from 'react';
import NotificationFormV2 from './NotificationFormV2';

interface NotificationCardV2Props {
  notification: UserNotificationView;
  onMarkAsRead?: (id: string) => Promise<void>;
  onEdit?: (id: string, updates: { title?: string, content: string, metadata?: any }) => Promise<void>;
  onDeleteGlobally?: (id: string) => Promise<void>;
  onRefresh?: () => void;
}

function NotificationCardV2({
  notification,
  onMarkAsRead,
  onEdit,
  onDeleteGlobally,
  onRefresh,
}: NotificationCardV2Props) {
  const { currentUser, userData } = useAuth();
  const { addToast } = useToast();
  const [isViewDialogOpen, setIsViewDialogOpen] = useState(false);
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [loading, setLoading] = useState(false);

  const [didMarkAsRead, setDidMarkAsRead] = useState(false);
  const isSender = Boolean(currentUser?.uid && notification.sender?.userId === currentUser.uid);
  // Combine prop state with local state for instant UI updates; senders never see unread indicators
  const isEffectiveRead = isSender || notification.isRead || didMarkAsRead;

  const formatDate = (timestamp: any) => {
    if (!timestamp) return '';
    try {
      let date: Date;
      if (timestamp.toDate) date = timestamp.toDate();
      else if (timestamp.seconds) date = new Date(timestamp.seconds * 1000);
      else date = new Date(timestamp);
      return formatDistanceToNow(date, { addSuffix: true });
    } catch (error) { return ''; }
  };

  const formatExpiry = (timestamp: any) => {
    if (!timestamp) return null;
    try {
      let date: Date;
      if (timestamp.toDate) date = timestamp.toDate();
      else if (timestamp.seconds) date = new Date(timestamp.seconds * 1000);
      else date = new Date(timestamp);
      return format(date, 'MMM d, h:mm a');
    } catch (error) { return null; }
  };

  const formatFullDate = (timestamp: any) => {
    if (!timestamp) return '';
    try {
      let date: Date;
      if (timestamp.toDate) date = timestamp.toDate();
      else if (timestamp.seconds) date = new Date(timestamp.seconds * 1000);
      else date = new Date(timestamp);
      return format(date, 'MMMM d, yyyy • h:mm a');
    } catch (error) { return ''; }
  };

  // Determine the target role for visual accents
  const getTargetRole = () => {
    const { target } = notification;
    if (target.type === 'all_users') return 'all';
    if (target.roleFilter) return target.roleFilter;
    if (target.type === 'route_based' || target.type === 'bus_based') return 'student';
    return 'all';
  };

  const targetRole = getTargetRole();

  const roleThemes = {
    student: {
      color: "indigo",
      label: "Students",
      bg: "bg-indigo-500",
      lightBg: "bg-indigo-50/50",
      border: "border-indigo-100",
      accent: "from-indigo-500 to-blue-600",
      glow: "shadow-indigo-500/20"
    },
    driver: {
      color: "emerald",
      label: "Drivers",
      bg: "bg-emerald-500",
      lightBg: "bg-emerald-50/50",
      border: "border-emerald-100",
      accent: "from-emerald-500 to-teal-600",
      glow: "shadow-emerald-500/20"
    },
    moderator: {
      color: "purple",
      label: "Moderators",
      bg: "bg-purple-500",
      lightBg: "bg-purple-50/50",
      border: "border-purple-100",
      accent: "from-purple-500 to-pink-600",
      glow: "shadow-purple-500/20"
    },
    admin: {
      color: "rose",
      label: "Admins",
      bg: "bg-rose-500",
      lightBg: "bg-rose-50/50",
      border: "border-rose-100",
      accent: "from-rose-500 to-red-600",
      glow: "shadow-rose-500/20"
    },
    all: {
      color: "blue",
      label: "Everyone", // Fallback
      bg: "bg-blue-600",
      lightBg: "bg-blue-50/50",
      border: "border-blue-100",
      accent: "from-blue-600 to-indigo-700",
      glow: "shadow-blue-500/20"
    }
  };

  const typeThemes = {
    trip: { icon: Globe },
    notice: { icon: Bell },
    pickup: { icon: MapPin },
    dropoff: { icon: MapPin },
    announcement: { icon: AlertCircle },
    default: { icon: Bell }
  };

  const roleTheme = roleThemes[targetRole] || roleThemes.all;
  const ROLE_THEME_CLASSES: Record<string, {
    badgeOutline: string;
    dot: string;
    ring: string;
    badgeBg: string;
  }> = {
    indigo: {
      badgeOutline: "border-indigo-200 text-indigo-600 dark:border-indigo-800 dark:text-indigo-400",
      dot: "bg-indigo-500",
      ring: "ring-indigo-500/5",
      badgeBg: "bg-indigo-500 hover:bg-indigo-600",
    },
    emerald: {
      badgeOutline: "border-emerald-200 text-emerald-600 dark:border-emerald-800 dark:text-emerald-400",
      dot: "bg-emerald-500",
      ring: "ring-emerald-500/5",
      badgeBg: "bg-emerald-500 hover:bg-emerald-600",
    },
    purple: {
      badgeOutline: "border-purple-200 text-purple-600 dark:border-purple-800 dark:text-purple-400",
      dot: "bg-purple-500",
      ring: "ring-purple-500/5",
      badgeBg: "bg-purple-500 hover:bg-purple-600",
    },
    rose: {
      badgeOutline: "border-rose-200 text-rose-600 dark:border-rose-800 dark:text-rose-400",
      dot: "bg-rose-500",
      ring: "ring-rose-500/5",
      badgeBg: "bg-rose-500 hover:bg-rose-600",
    },
    blue: {
      badgeOutline: "border-blue-200 text-blue-600 dark:border-blue-800 dark:text-blue-400",
      dot: "bg-blue-500",
      ring: "ring-blue-500/5",
      badgeBg: "bg-blue-500 hover:bg-blue-600",
    },
    amber: {
      badgeOutline: "border-amber-200 text-amber-600 dark:border-amber-800 dark:text-amber-400",
      dot: "bg-amber-500",
      ring: "ring-amber-500/5",
      badgeBg: "bg-amber-500 hover:bg-amber-600",
    },
    slate: {
      badgeOutline: "border-slate-200 text-slate-600 dark:border-slate-800 dark:text-slate-400",
      dot: "bg-slate-500",
      ring: "ring-slate-500/5",
      badgeBg: "bg-slate-500 hover:bg-slate-600",
    },
  };
  const themeClasses = ROLE_THEME_CLASSES[roleTheme.color] || ROLE_THEME_CLASSES.blue;
  const typeTheme = typeThemes[notification.type] || typeThemes.default;
  const ThemeIcon = typeTheme.icon;

  const isFeedbackIssue = !!notification.metadata?.feedbackId;
  const isRenewalRequest = notification.title.toLowerCase().includes('renewal request');

  const parseMatrixFromContent = (content: string) => {
    const lines = content.split('\n');
    const matrix: any[] = [];
    lines.forEach(line => {
      const trimmed = line.trim();
      // Format is "Bus-X : Route Name (Stop 1, Stop 2)"
      if (trimmed.startsWith('Bus-') && trimmed.includes(' : ')) {
        const parts = trimmed.split(' : ');
        if (parts.length >= 2) {
          const busNumber = parts[0].trim();
          const rest = parts.slice(1).join(' : ').trim();
          let routeName = rest;
          let stops: any[] = [];
          
          if (rest.endsWith(')')) {
            // Find the matching opening parenthesis from the end
            let depth = 0;
            let matchIndex = -1;
            for (let i = rest.length - 1; i >= 0; i--) {
              if (rest[i] === ')') depth++;
              else if (rest[i] === '(') {
                depth--;
                if (depth === 0) {
                  matchIndex = i;
                  break;
                }
              }
            }

            if (matchIndex !== -1) {
              routeName = rest.substring(0, matchIndex).trim();
              const stopsStr = rest.substring(matchIndex + 1, rest.length - 1);
              stops = stopsStr.split(',').map((s: string) => ({ name: s.trim() }));
            } else {
              // Fallback if mismatched
              stops = [{ name: 'Standard Coverage' }];
            }
          }
          
          matrix.push({ busNumber, routeName, stops });
        }
      }
    });
    return matrix.length > 0 ? matrix : undefined;
  };

  const getMatrixData = () => {
    return (notification as any).metadata?.matrix || 
           (notification.type === 'dropoff' ? parseMatrixFromContent(notification.content) : undefined);
  };

  const getDisplayLabel = () => {
    if (targetRole !== 'all') return roleTheme.label;

    const userRole = userData?.role || (currentUser?.email?.includes('admin') ? 'admin' : 'student');

    if (userRole === 'admin' || userRole === 'moderator') return "";
    if (userRole === 'student') return "Campus Notice";
    if (userRole === 'driver') return "Fleet Notice";
    return "General Notice";
  };

  const displayLabel = getDisplayLabel();

  const handleMarkAsRead = async (skipRefresh = false) => {
    if (onMarkAsRead && !isEffectiveRead) {
      setLoading(true);
      try {
        await onMarkAsRead(notification.id);
        setDidMarkAsRead(true); // Visually mark as read instantly
        if (!skipRefresh) {
          onRefresh?.();
        }
      } catch (error) { addToast('Failed to mark as read', 'error'); }
      finally { setLoading(false); }
    }
  };

  const handleEdit = async (id: string, updates: { title?: string, content: string, metadata?: any }) => {
    setLoading(true);
    try {
      if (onEdit) {
        await onEdit(id, updates);
        // setIsEditDialogOpen(false); // Can be handled by form or here
        addToast('Updated successfully', 'success');
        onRefresh?.();
      }
    } catch (error) { addToast('Failed to update', 'error'); }
    finally { setLoading(false); }
  };

  const expiryDisplay = formatExpiry(notification.expiryAt);

  return (
    <>
      <Card
        className={`group relative flex flex-col overflow-hidden transition-colors duration-150 cursor-pointer rounded-xl border py-0 gap-0 ${!isEffectiveRead
          ? 'bg-blue-50/40 dark:bg-blue-950/15 border-blue-200 dark:border-blue-900/50 hover:bg-blue-50/70 dark:hover:bg-blue-950/25'
          : 'bg-[#F5F7F9] dark:bg-[#0d1117] border-slate-200 dark:border-slate-800 hover:bg-slate-100/80 dark:hover:bg-slate-900/80'
        }`}
        onClick={() => {
          setIsViewDialogOpen(true);
          if (!isEffectiveRead) handleMarkAsRead(true);
        }}
      >
        <CardContent className="px-4 py-3 space-y-2">
          {/* Header: Type, Time & Actions */}
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className={`p-2 rounded-lg bg-gradient-to-br ${roleTheme.accent} text-white shrink-0`}>
                <ThemeIcon className="h-3.5 w-3.5" />
              </div>
              <div className="flex items-center gap-2 min-w-0 flex-wrap">
                <span className="text-xs font-semibold text-blue-700 dark:text-blue-400">
                  {isFeedbackIssue
                    ? "Issues"
                    : isRenewalRequest
                      ? "Request"
                      : notification.type.charAt(0).toUpperCase() + notification.type.slice(1).toLowerCase()}
                </span>
                <span className="flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                  <Clock className="h-3 w-3" />
                  {formatDate(notification.createdAt)}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {!isEffectiveRead && (
                <span className={`flex h-2 w-2 rounded-full ${themeClasses.dot}`} />
              )}
              {(notification.canEdit || notification.canDeleteGlobally) && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
                    <Button variant="ghost" size="icon" className="h-8 w-8 rounded-lg text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer">
                      <MoreVertical className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-52 rounded-xl border-slate-200 dark:border-slate-800 shadow-lg bg-white dark:bg-slate-950 p-1">
                    <DropdownMenuItem className="py-2 rounded-lg font-medium text-xs cursor-pointer focus:bg-slate-100 dark:focus:bg-slate-900" onClick={() => {
                      setIsViewDialogOpen(true);
                      if (!isEffectiveRead) handleMarkAsRead(true);
                    }}>
                      <Eye className="h-3.5 w-3.5 mr-2.5 text-slate-500" /> View details
                    </DropdownMenuItem>
                    {!isEffectiveRead && (
                      <DropdownMenuItem className="py-2 rounded-lg font-medium text-xs cursor-pointer focus:bg-blue-50 dark:focus:bg-blue-900/40 text-blue-600" onClick={(e) => {
                        e.stopPropagation();
                        handleMarkAsRead();
                      }}>
                        <CheckCheck className="h-3.5 w-3.5 mr-2.5" /> Mark as read
                      </DropdownMenuItem>
                    )}
                    {notification.canEdit && (
                      <DropdownMenuItem className="py-2 rounded-lg font-medium text-xs cursor-pointer focus:bg-amber-50 dark:focus:bg-amber-900/40 text-amber-600" onClick={(e) => {
                        e.stopPropagation();
                        setIsEditDialogOpen(true);
                      }}>
                        <Edit className="h-3.5 w-3.5 mr-2.5" /> Edit
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuSeparator className="my-1" />
                    {notification.canDeleteGlobally && (
                      <DropdownMenuItem
                        className="py-2 rounded-lg font-medium text-xs cursor-pointer text-red-600 focus:bg-red-50 focus:text-red-700 dark:focus:bg-red-950/40 dark:focus:text-red-400"
                        onClick={(e) => {
                          e.stopPropagation();
                          setIsDeleteDialogOpen(true);
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5 mr-2.5" /> Delete
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          </div>

          {/* Title & Concise Preview */}
          <div className="space-y-1">
            <h3 className={`text-[15px] font-semibold leading-snug line-clamp-1 ${!isEffectiveRead ? 'text-slate-900 dark:text-white' : 'text-slate-800 dark:text-slate-200'}`}>
              {notification.title}
            </h3>
            <p className="text-[13px] leading-relaxed text-slate-600 dark:text-slate-400 line-clamp-1">
              {notification.content}
            </p>
          </div>

          {/* Footer: Sender & Expiry */}
          <div className="pt-2 flex items-center justify-between gap-3 border-t border-slate-200/70 dark:border-slate-800/70">
            <div className="flex items-center gap-2 min-w-0">
              <div className="h-6 w-6 rounded-full bg-blue-100 dark:bg-blue-950/60 flex items-center justify-center shrink-0">
                <User className="h-3 w-3 text-blue-600 dark:text-blue-400" />
              </div>
              <span className="text-xs font-medium text-slate-800 dark:text-slate-200 truncate">
                {isRenewalRequest ? `Student: ${notification.sender.userName}` : notification.sender.userName}
              </span>
              {!isRenewalRequest && notification.sender.userRole && (
                <Badge variant="secondary" className="h-4.5 text-[10px] font-medium px-1.5 bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300 capitalize">
                  {notification.sender.userRole.toLowerCase()}
                </Badge>
              )}
            </div>

            {expiryDisplay && (
              <div className="flex items-center gap-1 px-2 py-0.5 rounded-md bg-orange-50 dark:bg-orange-950/20 text-orange-700 dark:text-orange-400 border border-orange-200/60 dark:border-orange-900/30 shrink-0">
                <Clock className="h-3 w-3" />
                <span className="text-[11px] font-medium">{expiryDisplay}</span>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Enhanced View Dialog */}
      <Dialog
        open={isViewDialogOpen}
        onOpenChange={(open) => {
          setIsViewDialogOpen(open);
          // If closing and we marked as read locally, trigger real refresh now
          if (!open && didMarkAsRead) {
            onRefresh?.();
          }
        }}
      >
        <DialogContent
          showCloseButton={false}
          overlayClassName="z-[10000]"
          onWheel={(e) => e.stopPropagation()}
          className="z-[10001] w-[calc(100%-2rem)] max-w-[calc(100%-2rem)] sm:max-w-2xl p-0 gap-0 border border-slate-200 dark:border-white/10 rounded-2xl overflow-hidden bg-white dark:bg-[#0f1219] shadow-2xl"
        >
          <div className="relative flex flex-col max-h-[84dvh] sm:max-h-[88vh]">
            {/* Clean Soft Modal Header */}
            <div className="relative px-5 sm:px-6 pt-5 pb-4 bg-slate-50/90 dark:bg-white/[0.03] border-b border-slate-200/80 dark:border-white/10">
              {/* Close Button */}
              <button
                type="button"
                onClick={() => setIsViewDialogOpen(false)}
                aria-label="Close notification"
                className="absolute top-4 right-4 p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/10 transition-colors cursor-pointer"
              >
                <X className="h-4 w-4 sm:h-5 sm:w-5" />
              </button>

              {/* Icon + plain type label + date */}
              <div className="flex items-center justify-between gap-3 pr-8">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-blue-50 text-blue-600 border border-blue-200/70 dark:bg-blue-500/15 dark:text-blue-400 dark:border-blue-500/30 flex items-center justify-center shrink-0">
                    <ThemeIcon className="h-4 w-4 sm:h-5 sm:w-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900 dark:text-white">
                        {isFeedbackIssue ? "Issues" : isRenewalRequest ? "Request" : notification.type.charAt(0).toUpperCase() + notification.type.slice(1).toLowerCase()}
                      </span>
                      {!isEffectiveRead && (
                        <span className="text-[10px] font-semibold text-blue-700 dark:text-blue-300 bg-blue-100 dark:bg-blue-500/20 px-1.5 py-0.5 rounded-full">
                          New
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      <Calendar className="h-3 w-3 shrink-0" />
                      <span className="truncate">{formatFullDate(notification.createdAt)}</span>
                    </div>
                  </div>
                </div>

                {/* Desktop sender chip */}
                <div className="hidden sm:flex items-center gap-2 bg-white dark:bg-white/[0.04] px-3 py-1.5 rounded-xl border border-slate-200 dark:border-white/10 shrink-0">
                  <div className="h-7 w-7 rounded-full bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-300 flex items-center justify-center font-semibold text-xs">
                    {notification.sender.userName.charAt(0).toUpperCase()}
                  </div>
                  <div>
                    <p className="text-xs font-medium text-slate-900 dark:text-white leading-tight">
                      {isRenewalRequest ? `Student: ${notification.sender.userName}` : notification.sender.userName}
                    </p>
                    {!isRenewalRequest && notification.sender.userRole && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 capitalize leading-tight">
                        {notification.sender.userRole}
                      </p>
                    )}
                  </div>
                </div>
              </div>

              <DialogTitle className="text-lg sm:text-xl font-semibold text-slate-900 dark:text-white leading-snug mt-4 pr-6">
                {notification.title}
              </DialogTitle>
              <DialogDescription className="sr-only">
                Detailed view of the notification content
              </DialogDescription>
            </div>

            {/* Scrollable Content Area */}
            <div
              className="px-5 sm:px-6 py-5 overflow-y-auto custom-scrollbar overscroll-contain touch-pan-y flex-1"
              onWheel={(e) => e.stopPropagation()}
            >
              <div className="max-w-none">
                <div className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-wrap">
                  {isFeedbackIssue ? (
                    <div className="space-y-4">
                      {/* Reporter & Vehicle Metadata */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="rounded-xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200/80 dark:border-white/10 p-3 flex items-center gap-3">
                          <div className="p-2 rounded-lg bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400 shrink-0">
                            <User className="h-4 w-4" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Reporter</p>
                            <p className="text-sm font-medium text-slate-900 dark:text-white truncate">{notification.metadata?.feedbackSenderName || 'Unknown'}</p>
                          </div>
                        </div>

                        <div className="rounded-xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200/80 dark:border-white/10 p-3 flex items-center gap-3">
                          <div className="p-2 rounded-lg bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-400 shrink-0">
                            <Bus className="h-4 w-4" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Vehicle</p>
                            <p className="text-sm font-medium text-slate-900 dark:text-white truncate">
                              {notification.metadata?.feedbackBusId ? (
                                `Bus-${notification.metadata.feedbackBusId.split('_')[1] || notification.metadata.feedbackBusId} ${notification.metadata.feedbackBusPlate ? `(${notification.metadata.feedbackBusPlate})` : ''}`
                              ) : 'N/A'}
                            </p>
                          </div>
                        </div>
                      </div>

                      {/* Original Feedback */}
                      <div className="rounded-xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200/80 dark:border-white/10 p-4 space-y-2">
                        <div className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300">
                          <MessageSquare className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          <span>Original feedback</span>
                        </div>
                        <p className="text-sm leading-relaxed text-slate-800 dark:text-slate-200 break-words">
                          {notification.metadata?.originalFeedback || (
                            notification.content.includes('Original Feedback from')
                              ? notification.content.split('---')[0].split('):\n\n')[1]?.replace(/^"|"$/g, '')
                              : notification.content
                          )}
                        </p>
                      </div>

                      {/* Admin / Moderator Note */}
                      <div className="rounded-xl bg-blue-50/60 dark:bg-blue-500/10 border border-blue-200/70 dark:border-blue-500/25 p-4 space-y-2">
                        <div className="flex items-center gap-2 text-xs font-medium text-blue-700 dark:text-blue-300">
                          <AlertCircle className="h-4 w-4 shrink-0" />
                          <span>Note</span>
                        </div>
                        <p className="text-sm leading-relaxed text-slate-800 dark:text-slate-100 break-words">
                          {notification.metadata?.adminNote || (
                            notification.content.includes("Administrator's Note:")
                              ? notification.content.split("Administrator's Note:")[1]?.trim()
                              : "Review required."
                          )}
                        </p>
                      </div>
                    </div>
                  ) : (
                    (() => {
                      const matrixData = getMatrixData();
                      if (matrixData && matrixData.length > 0) {
                        const lines = notification.content.split('\n');
                        const introLines = lines.filter(line => !line.trim().startsWith('Bus-') && !line.includes(' : Route-'));
                        return introLines.join('\n').trim();
                      }
                      return notification.content;
                    })()
                  )}
                </div>

                {/* Premium Matrix Table */}
                {(() => {
                  const matrixData = getMatrixData();
                  if (!matrixData || matrixData.length === 0) return null;

                  return (
                    <div className="mt-4 sm:mt-8 mb-4 sm:mb-6 overflow-hidden rounded-xl sm:rounded-2xl border border-slate-200/60 dark:border-slate-800/60 shadow-lg sm:shadow-xl bg-white dark:bg-slate-900 animate-in fade-in slide-in-from-bottom-4 duration-700">
                      <div className={`px-2.5 sm:px-4 py-2 sm:py-3 bg-gradient-to-r ${roleTheme.accent} text-white flex items-center justify-between`}>
                        <div className="flex items-center gap-1.5 sm:gap-2">
                          <MapPin className="h-3 w-3 sm:h-4 sm:w-4" />
                          <span className="text-xs font-semibold">Dropoff matrix</span>
                        </div>
                        <Badge variant="outline" className="text-[10px] font-semibold border-white/20 text-white bg-white/10">{matrixData.length} buses</Badge>
                      </div>

                      {/* Mobile: Compact Card Layout, Desktop: Table */}
                      <div className="hidden sm:block overflow-x-auto custom-scrollbar">
                        <table className="w-full text-left border-collapse">
                          <thead>
                            <tr className="bg-slate-50/50 dark:bg-slate-800/30 border-b border-slate-200/40 dark:border-slate-800/40">
                              <th className="px-4 py-3 text-xs font-semibold text-slate-600 dark:text-slate-400 whitespace-nowrap">Service vehicle</th>
                              <th className="px-4 py-3 text-xs font-semibold text-slate-600 dark:text-slate-400 whitespace-nowrap">Assigned route</th>
                              <th className="px-4 py-3 text-xs font-semibold text-slate-600 dark:text-slate-400">Coverage & stops</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100/50 dark:divide-slate-800/50">
                            {matrixData.map((row: any, idx: number) => (
                              <tr key={idx} className="group/row hover:bg-slate-50/80 dark:hover:bg-slate-800/20 transition-colors">
                                <td className="px-4 py-4 min-w-[180px]">
                                  <div className={`inline-flex items-center gap-2.5 px-3 py-2 rounded-xl bg-gradient-to-br ${roleTheme.accent} text-[11px] font-black text-white shadow-lg transition-all group-hover/row:scale-[1.02] whitespace-nowrap`}>
                                    <div className="w-1.5 h-1.5 rounded-full bg-white/40 animate-pulse" />
                                    <span>{row.busNumber}</span>
                                    {row.plateNumber && (
                                      <span className="px-1.5 py-0.5 rounded-md bg-white/10 border border-white/10 text-[9px] font-bold text-white/90">({row.plateNumber})</span>
                                    )}
                                  </div>
                                </td>
                                <td className="px-4 py-4">
                                  <div className="flex flex-col">
                                    <span className="text-[13px] font-extrabold text-slate-900 dark:text-slate-100 whitespace-nowrap">{row.routeName}</span>
                                    <span className="text-[10px] font-medium text-slate-500">Verified schedule</span>
                                  </div>
                                </td>
                                <td className="px-4 py-4">
                                  <div className="flex flex-wrap gap-1.5">
                                    {row.stops?.map((stop: any, sIdx: number) => (
                                      <span key={sIdx} className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-white dark:bg-slate-800 text-[9px] font-bold text-slate-600 dark:text-slate-400 border border-slate-200/60 dark:border-slate-700/60 group-hover/row:border-blue-500/30 group-hover/row:text-blue-600 transition-all shadow-sm">
                                        {stop.name}
                                      </span>
                                    ))}
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      {/* Mobile: Compact Card View - No Horizontal Scroll */}
                      <div className="block sm:hidden divide-y divide-slate-100/50 dark:divide-slate-800/50">
                        {matrixData.map((row: any, idx: number) => (
                          <div key={idx} className="p-2.5 space-y-1.5">
                            {/* Bus + Route on same line */}
                            <div className="flex items-center justify-between gap-2">
                              <div className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-gradient-to-br ${roleTheme.accent} text-[8px] font-black text-white shadow-md`}>
                                <div className="w-1 h-1 rounded-full bg-white/40 animate-pulse" />
                                <span>{row.busNumber}</span>
                                {row.plateNumber && (
                                  <span className="text-[7px] text-white/80">({row.plateNumber})</span>
                                )}
                              </div>
                              <span className="text-[10px] font-extrabold text-slate-900 dark:text-slate-100">{row.routeName}</span>
                            </div>
                            {/* Stops as wrap - show all */}
                            <div className="flex flex-wrap gap-1">
                              {row.stops?.map((stop: any, sIdx: number) => (
                                <span key={sIdx} className="inline-flex items-center px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[7px] font-bold text-slate-500 dark:text-slate-400 border border-slate-200/40 dark:border-slate-700/40">
                                  {stop.name}
                                </span>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}
              </div>

            </div>

            {/* Modal Footer */}
            <div className="px-5 sm:px-6 py-4 border-t border-slate-200/80 dark:border-white/10 bg-slate-50/70 dark:bg-white/[0.02] flex flex-col sm:flex-row items-center justify-between gap-3">
              <div className="flex items-center gap-3 w-full sm:w-auto">
                {expiryDisplay && (
                  <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-orange-50 dark:bg-orange-950/20 text-orange-700 dark:text-orange-400 border border-orange-200/60 dark:border-orange-900/30 w-full sm:w-auto">
                    <Clock className="h-3.5 w-3.5 shrink-0" />
                    <span className="text-xs font-medium">
                      Expires {expiryDisplay}
                    </span>
                  </div>
                )}
              </div>

              <Button
                onClick={() => setIsViewDialogOpen(false)}
                className="w-full sm:w-auto h-10 px-6 bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-900 font-medium text-xs rounded-xl transition-colors cursor-pointer"
              >
                Close
              </Button>
            </div>
          </div >
        </DialogContent >
      </Dialog >

      {/* Edit Form */}
      < NotificationFormV2
        open={isEditDialogOpen}
        onClose={() => setIsEditDialogOpen(false)
        }
        mode="edit"
        initialData={notification}
        onEdit={handleEdit}
      />

      <AlertDialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
        <AlertDialogContent className="rounded-[24px] border-0 shadow-2xl p-6 sm:p-8 bg-white dark:bg-slate-950 max-w-[90vw] sm:max-w-md">
          <AlertDialogHeader>
            <div className="w-14 h-14 bg-red-50 dark:bg-red-900/20 rounded-2xl flex items-center justify-center mb-4 mx-auto">
              <Trash2 className="h-7 w-7 text-red-600" />
            </div>
            <AlertDialogTitle className="text-xl font-black text-center text-slate-900 dark:text-white tracking-tight">Destructive Action</AlertDialogTitle>
            <AlertDialogDescription className="text-slate-500 dark:text-slate-400 text-sm font-medium text-center leading-relaxed mt-2">
              This will permanently revoke access to this notification for <span className="text-red-600 font-bold">everyone</span>. This action is irreversible.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="mt-6 flex flex-col sm:flex-row gap-3 w-full">
            <AlertDialogCancel className="w-full sm:w-1/2 font-semibold text-xs rounded-lg border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 h-10 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white transition-colors">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => onDeleteGlobally?.(notification.id)}
              className="w-full sm:w-1/2 bg-red-600 hover:bg-red-700 text-white font-semibold text-xs rounded-lg h-10 transition-colors"
            >
              Confirm Deletion
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

// Memoized: cards only re-render when their own notification or handlers change,
// keeping tab switches and mark-as-read updates smooth even with long lists.
export default memo(NotificationCardV2);
