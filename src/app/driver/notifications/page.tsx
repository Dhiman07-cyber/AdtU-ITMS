"use client";

import NotificationCardV2 from "@/components/NotificationCardV2";
import NotificationFormV2 from "@/components/NotificationFormV2";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/contexts/auth-context";
import { useNotifications } from "@/contexts/NotificationContext";
import { useToast } from "@/contexts/toast-context";
import { Bell, MapPin, MapPinOff, Megaphone, Plus, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

type DriverTabType = "notifications" | "notice" | "pickup" | "dropoff";

export default function DriverNotificationsPage() {
  const router = useRouter();
  const { currentUser, userData, loading: authLoading } = useAuth();
  const { addToast } = useToast();

  const {
    notifications: allNotifications,
    loading,
    markAsRead,
    markAllAsRead,
    refresh,
  } = useNotifications();

  const markedRef = useRef<Set<string>>(new Set());

  // Automatically mark all received notifications as read once when visiting the page
  useEffect(() => {
    if (loading || !currentUser) return;

    const unreadIds = allNotifications
      .filter(
        (n) =>
          !n.isRead &&
          !n.isDeletedGlobally &&
          n.sender.userId !== currentUser.uid &&
          !markedRef.current.has(n.id)
      )
      .map((n) => n.id);

    if (unreadIds.length === 0) return;

    unreadIds.forEach((id) => markedRef.current.add(id));
    void markAllAsRead(unreadIds).catch((err) => {
      console.error("Error auto-marking notifications as read:", err);
    });
  }, [loading, allNotifications, currentUser, markAllAsRead]);

  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [activeSection, setActiveSection] = useState<DriverTabType>("notifications");
  const [isRefreshing, setIsRefreshing] = useState(false);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    markedRef.current.clear();
    refresh();
    addToast("Notifications refreshed", "success");
    setIsRefreshing(false);
  };

  // Filter notifications by type for the 4 driver tabs
  const filteredNotifications = useMemo(() => {
    if (activeSection === "notifications") return allNotifications;
    return allNotifications.filter((n: any) => n.type === activeSection);
  }, [allNotifications, activeSection]);

  // Check authorization
  useEffect(() => {
    if (!authLoading && userData && userData.role !== "driver") {
      router.push(`/${userData.role}`);
    }
  }, [userData, router, authLoading]);

  const getTabIcon = (tab: DriverTabType) => {
    switch (tab) {
      case "notice":
        return <Megaphone className="h-5 w-5" />;
      case "pickup":
        return <MapPin className="h-5 w-5" />;
      case "dropoff":
        return <MapPinOff className="h-5 w-5" />;
      default:
        return <Bell className="h-5 w-5" />;
    }
  };

  const getEmptyLabel = (tab: DriverTabType) => {
    switch (tab) {
      case "notice":
        return "notice";
      case "pickup":
        return "pickup";
      case "dropoff":
        return "dropoff";
      default:
        return "";
    }
  };

  if (authLoading && !currentUser) {
    return (
      <div className="min-h-screen p-6 max-w-6xl mx-auto space-y-6 animate-pulse pt-20">
        <div className="h-10 w-48 bg-slate-200 dark:bg-zinc-800 rounded-md" />
        <div className="h-64 bg-slate-100 dark:bg-zinc-900 rounded-xl border border-slate-200 dark:border-zinc-800" />
      </div>
    );
  }

  return (
    <div className="flex-1 w-full max-w-full min-w-0 min-h-screen flex flex-col bg-[#FFF6F3] dark:bg-[#0A0D16] text-slate-800 dark:text-white transition-colors duration-200">
      <div className="max-w-6xl mx-auto px-3.5 sm:px-6 pt-3 sm:pt-5 pb-20 sm:pb-24 space-y-4 sm:space-y-6 w-full min-w-0">
        {/* Clean Plain Header (matching student notifications layout with driver blue accents) */}
        <div className="flex items-center justify-between gap-2.5 sm:gap-3">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
            <div className="p-2 rounded-xl bg-blue-500/10 text-blue-600 dark:bg-blue-500/10 dark:text-blue-400 shrink-0">
              <Bell className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1 space-y-0.5">
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight leading-tight">
                Notifications
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 leading-snug pr-1">
                Manage notices, pickup alerts, and dropoff updates
              </p>
            </div>
          </div>

          <div className="flex flex-col items-stretch gap-1.5 shrink-0">
            <Button
              size="sm"
              onClick={() => setCreateDialogOpen(true)}
              className="h-8 px-3 bg-blue-600 hover:bg-blue-700 text-white font-semibold text-xs rounded-lg shadow-xs transition-colors active:scale-95 whitespace-nowrap cursor-pointer inline-flex items-center justify-center gap-1.5"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" />
              <span>Create</span>
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={handleRefresh}
              disabled={isRefreshing}
              aria-label="Refresh notifications"
              className="h-8 px-3 bg-white dark:bg-[#0c101d] hover:bg-slate-50 dark:hover:bg-white/10 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-white/10 font-semibold text-xs rounded-lg transition-colors active:scale-95 whitespace-nowrap cursor-pointer inline-flex items-center justify-center gap-1.5"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 shrink-0 ${isRefreshing ? "animate-spin" : ""}`}
              />
              <span>Refresh</span>
            </Button>
          </div>
        </div>

        <Tabs
          defaultValue="notifications"
          value={activeSection}
          onValueChange={(value) => setActiveSection(value as DriverTabType)}
          className="space-y-4"
        >
          {/* Clean 4-Tab Bar (preserving driver's 4 tabs) */}
          <TabsList className="grid w-full grid-cols-4 gap-1.5 bg-white dark:bg-[#0c101d] border border-slate-200/80 dark:border-white/10 rounded-2xl p-1.5 shadow-sm h-auto">
            {(
              [
                { value: "notifications", label: "All", Icon: Bell },
                { value: "notice", label: "Notices", Icon: Megaphone },
                { value: "pickup", label: "Pickup", Icon: MapPin },
                { value: "dropoff", label: "Dropoff", Icon: MapPinOff },
              ] as const
            ).map(({ value, label, Icon }) => (
              <TabsTrigger
                key={value}
                value={value}
                className="flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-1.5 py-2.5 px-1 sm:px-3 rounded-xl font-semibold text-xs transition-colors duration-200 data-[state=active]:bg-blue-600 data-[state=active]:text-white data-[state=active]:shadow-sm text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white cursor-pointer"
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span className="text-[11px] sm:text-xs">{label}</span>
              </TabsTrigger>
            ))}
          </TabsList>

          <TabsContent value={activeSection} className="space-y-3">
            {loading && allNotifications.length === 0 ? (
              <div className="space-y-3 md:space-y-4">
                {[1, 2, 3].map((i) => (
                  <Card
                    key={i}
                    className="animate-pulse border-slate-200/80 dark:border-white/10 bg-white/80 dark:bg-[#0c101d]/80 p-4 rounded-2xl"
                  >
                    <div className="flex items-start gap-3">
                      <div className="w-10 h-10 rounded-full bg-slate-200 dark:bg-slate-800 shrink-0" />
                      <div className="space-y-2 flex-1">
                        <div className="h-4 w-48 bg-slate-200 dark:bg-slate-800 rounded" />
                        <div className="h-3 w-full bg-slate-100 dark:bg-slate-900 rounded" />
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
            ) : filteredNotifications.length === 0 ? (
              <Card className="border border-slate-200/80 dark:border-white/10 shadow-sm dark:shadow-xl bg-white dark:bg-[#0c101d] rounded-2xl md:rounded-3xl overflow-hidden">
                <CardContent className="py-14 sm:py-20 text-center space-y-4">
                  <div className="inline-flex p-4 sm:p-5 bg-blue-50 dark:bg-white/5 rounded-3xl border border-blue-100 dark:border-white/10 shadow-sm">
                    <div className="text-blue-600 dark:text-blue-400">
                      {getTabIcon(activeSection)}
                    </div>
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">
                      {activeSection === "notifications"
                        ? "No notifications"
                        : `No ${getEmptyLabel(activeSection)} notifications`}
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                      {activeSection === "notifications"
                        ? "You're all caught up. Broadcast notices or view alerts here."
                        : `You'll see ${getEmptyLabel(activeSection)} updates here as soon as they are posted.`}
                    </p>
                  </div>
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-4 md:space-y-6">
                {filteredNotifications.map((notification) => (
                  <div
                    key={notification.id}
                    style={{
                      contentVisibility: "auto",
                      containIntrinsicSize: "0 80px",
                    }}
                  >
                    <NotificationCardV2
                      notification={notification}
                      onMarkAsRead={markAsRead}
                      onRefresh={refresh}
                    />
                  </div>
                ))}
              </div>
            )}
          </TabsContent>
        </Tabs>

        {/* Create Notification Form (Self-managed Modal) */}
        <NotificationFormV2
          open={createDialogOpen}
          onClose={() => setCreateDialogOpen(false)}
          onSuccess={() => {
            setCreateDialogOpen(false);
            refresh();
          }}
        />
      </div>
    </div>
  );
}
