"use client";

import { SignOutButton } from "@/components/signout-button";
import { useTheme } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { useAppName } from "@/hooks/useAppName";
import { useAuth } from "@/contexts/auth-context";
import { Bus, FileText, Headphones, Moon, Sun, User } from "lucide-react";
import Link from "next/link";

export default function ApplyFormNavbar({
  isSubmitted = false,
}: {
  isSubmitted?: boolean;
} = {}) {
  const { currentUser, userData } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const appName = useAppName();

  const googleProvider = currentUser?.providerData?.find(p => p.providerId === 'google.com');
  const rawGoogleName = googleProvider?.displayName || currentUser?.displayName;
  const googleName = (rawGoogleName && !rawGoogleName.includes('@'))
    ? rawGoogleName
    : (userData?.name || "User");

  return (
    <nav className="fixed top-0 left-0 right-0 z-50 bg-white dark:bg-[#0c0e1a] border-b border-slate-200 dark:border-slate-800/60 transition-colors duration-150">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-14">
          {/* Logo and App Name - Left */}
          {isSubmitted ? (
            <div className="flex items-center space-x-2 select-none cursor-default">
              <div className="bg-rose-600 dark:bg-blue-600 p-1.5 rounded-lg shadow-sm">
                <Bus className="h-3.5 w-3.5 text-white" />
              </div>
              <span className="text-sm sm:text-base font-extrabold tracking-tight text-slate-900 dark:text-white">
                {appName}
              </span>
            </div>
          ) : (
            <Link
              href="/apply/form"
              className="flex items-center space-x-2 hover:opacity-85 transition-opacity"
            >
              <div className="bg-rose-600 dark:bg-blue-600 p-1.5 rounded-lg shadow-sm">
                <Bus className="h-3.5 w-3.5 text-white" />
              </div>
              <span className="text-sm sm:text-base font-extrabold tracking-tight text-slate-900 dark:text-white">
                {appName}
              </span>
            </Link>
          )}

          {/* Right side - Theme Toggle & Profile */}
          <div className="flex items-center space-x-2 sm:space-x-3">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={toggleTheme}
              aria-label="Toggle theme"
              className="rounded-full text-slate-700 dark:text-slate-200 hover:bg-rose-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              {theme === 'dark' ? (
                <Sun className="h-4 w-4 text-amber-400" />
              ) : (
                <Moon className="h-4 w-4 text-slate-700" />
              )}
            </Button>

            {/* Profile Dropdown */}
            {currentUser ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="rounded-full hover:bg-rose-50 dark:hover:bg-slate-800 transition-all duration-200 cursor-pointer"
                >
                  <User className="h-5 w-5 text-slate-700 dark:text-slate-200" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60 sm:w-64 max-w-[calc(100vw-2rem)] bg-white dark:bg-[#0c0e1a] border-slate-200 dark:border-slate-800 overflow-hidden">
                <DropdownMenuLabel className="font-normal p-2">
                  <div className="flex items-center space-x-2.5 min-w-0">
                    <div className="w-8 h-8 bg-rose-600 dark:bg-blue-600 rounded-full flex items-center justify-center flex-shrink-0">
                      <User className="h-4 w-4 text-white" />
                    </div>
                    <div className="flex-1 min-w-0 overflow-hidden">
                      <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-gray-100 truncate">
                        {googleName}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-gray-400 truncate">
                        {userData?.email || currentUser?.email}
                      </p>
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-rose-100 text-rose-800 dark:bg-blue-950 dark:text-blue-200 mt-1 max-w-full truncate">
                        {isSubmitted ? 'Application Submitted' : 'Applying for Bus Service'}
                      </span>
                    </div>
                  </div>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                {isSubmitted ? (
                  <>
                    <DropdownMenuItem
                      disabled
                      aria-disabled="true"
                      onSelect={(e) => e.preventDefault()}
                      className="flex items-center gap-2 text-xs font-medium opacity-50 cursor-not-allowed"
                    >
                      <FileText className="h-4 w-4 text-rose-600 dark:text-blue-400" />
                      Application Form
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled
                      aria-disabled="true"
                      onSelect={(e) => e.preventDefault()}
                      className="flex items-center gap-2 text-xs font-medium opacity-50 cursor-not-allowed"
                    >
                      <Headphones className="h-4 w-4 text-rose-600 dark:text-blue-400" />
                      Contact Support
                    </DropdownMenuItem>
                  </>
                ) : (
                  <>
                    <DropdownMenuItem asChild className="cursor-pointer">
                      <Link href="/apply/form" className="flex items-center gap-2 text-xs font-medium">
                        <FileText className="h-4 w-4 text-rose-600 dark:text-blue-400" />
                        Application Form
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild className="cursor-pointer">
                      <Link href="/contact" className="flex items-center gap-2 text-xs font-medium">
                        <Headphones className="h-4 w-4 text-rose-600 dark:text-blue-400" />
                        Contact Support
                      </Link>
                    </DropdownMenuItem>
                  </>
                )}
                <DropdownMenuSeparator />
                <div className="p-1">
                  <SignOutButton variant="ghost" size="sm" showText={true} />
                </div>
              </DropdownMenuContent>
            </DropdownMenu>
            ) : (
              <div className="h-9 w-9 rounded-full flex items-center justify-center text-slate-400 dark:text-slate-600" aria-hidden="true">
                <User className="h-5 w-5" />
              </div>
            )}
          </div>
        </div>
      </div>
    </nav>
  );
}
