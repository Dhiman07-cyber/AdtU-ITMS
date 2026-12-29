/**
 * Moderator Permission Configuration
 * 
 * This defines all granular permissions that an admin can configure
 * for each moderator. Stored in Firestore at `moderators/{modId}/permissions`.
 * 
 * Security Note: These permissions are enforced BOTH client-side (for UX) 
 * AND server-side (in API routes) to prevent bypass.
 */

export interface ModeratorPermissions {
  // ═══════════════════════════════════════════════
  // STUDENT OPERATIONS
  // ═══════════════════════════════════════════════
  students: {
    canView: boolean;
    canAdd: boolean;
    canEdit: boolean;
    canDelete: boolean;
    canRevoke?: boolean;   // Revoke / restore student access
    canReassign: boolean;  // Student reassignment (smart-allocation)
  };

  // ═══════════════════════════════════════════════
  // DRIVER OPERATIONS
  // ═══════════════════════════════════════════════
  drivers: {
    canView: boolean;
    canAdd: boolean;
    canEdit: boolean;
    canDelete: boolean;
    canRevoke?: boolean;   // Revoke / restore driver access
    canReassign: boolean;  // Driver reassignment (driver-assignment)
    canManagePickupBlocks?: boolean; // Review & unblock driver pickup blocks
  };

  // ═══════════════════════════════════════════════
  // BUS OPERATIONS
  // ═══════════════════════════════════════════════
  buses: {
    canView: boolean;
    canAdd: boolean;
    canEdit: boolean;
    canDelete: boolean;
    canReassign: boolean;  // Bus route reassignment (route-allocation)
  };

  // ═══════════════════════════════════════════════
  // ROUTE OPERATIONS
  // ═══════════════════════════════════════════════
  routes: {
    canView: boolean;
    canAdd: boolean;
    canEdit: boolean;
    canDelete: boolean;
  };

  // ═══════════════════════════════════════════════
  // APPLICATION & VERIFICATION OPERATIONS
  // ═══════════════════════════════════════════════
  applications: {
    canView: boolean;
    canApprove: boolean;       // Approve student application forms
    canReject: boolean;         // Reject student application forms
    canGenerateVerificationCode: boolean;  // Generate/manage verification codes
    canAppearInModeratorList: boolean;      // Show in student apply form's moderator dropdown
  };

  // ═══════════════════════════════════════════════
  // OFFLINE PAYMENT OPERATIONS
  // ═══════════════════════════════════════════════
  payments: {
    canViewPendingRenewals: boolean;     // View pending renewal requests
    canViewTransactions: boolean;        // View transaction history
    canApproveOfflinePayment: boolean;   // Approve offline payments
    canRejectOfflinePayment: boolean;    // Reject offline payments
  };
}

/**
 * Default permissions for a newly added moderator.
 * By default, moderators can view everything but cannot modify or approve anything.
 * Admin must explicitly grant write/approve permissions.
 */
export const DEFAULT_MODERATOR_PERMISSIONS: ModeratorPermissions = {
  students: {
    canView: true,
    canAdd: false,
    canEdit: false,
    canDelete: false,
    canRevoke: false,
    canReassign: false,
  },
  drivers: {
    canView: true,
    canAdd: false,
    canEdit: false,
    canDelete: false,
    canRevoke: false,
    canReassign: false,
    canManagePickupBlocks: false,
  },
  buses: {
    canView: true,
    canAdd: false,
    canEdit: false,
    canDelete: false,
    canReassign: false,
  },
  routes: {
    canView: true,
    canAdd: false,
    canEdit: false,
    canDelete: false,
  },
  applications: {
    canView: true,
    canApprove: false,
    canReject: false,
    canGenerateVerificationCode: false,
    canAppearInModeratorList: false,
  },
  payments: {
    canViewPendingRenewals: true,
    canViewTransactions: true,
    canApproveOfflinePayment: false,
    canRejectOfflinePayment: false,
  },
};

/**
 * Full permissions preset - grants all permissions.
 * Used for trusted, senior moderators.
 */
export const FULL_MODERATOR_PERMISSIONS: ModeratorPermissions = {
  students: {
    canView: true,
    canAdd: true,
    canEdit: true,
    canDelete: true,
    canRevoke: true,
    canReassign: true,
  },
  drivers: {
    canView: true,
    canAdd: true,
    canEdit: true,
    canDelete: true,
    canRevoke: true,
    canReassign: true,
    canManagePickupBlocks: true,
  },
  buses: {
    canView: true,
    canAdd: true,
    canEdit: true,
    canDelete: true,
    canReassign: true,
  },
  routes: {
    canView: true,
    canAdd: true,
    canEdit: true,
    canDelete: true,
  },
  applications: {
    canView: true,
    canApprove: true,
    canReject: true,
    canGenerateVerificationCode: true,
    canAppearInModeratorList: true,
  },
  payments: {
    canViewPendingRenewals: true,
    canViewTransactions: true,
    canApproveOfflinePayment: true,
    canRejectOfflinePayment: true,
  },
};

/**
 * Zero permissions preset - all actions revoked/disabled.
 * Used when moderator access is suspended or revoked.
 */
export const ZERO_MODERATOR_PERMISSIONS: ModeratorPermissions = {
  students: {
    canView: false,
    canAdd: false,
    canEdit: false,
    canDelete: false,
    canReassign: false,
  },
  drivers: {
    canView: false,
    canAdd: false,
    canEdit: false,
    canDelete: false,
    canReassign: false,
    canManagePickupBlocks: false,
  },
  buses: {
    canView: false,
    canAdd: false,
    canEdit: false,
    canDelete: false,
    canReassign: false,
  },
  routes: {
    canView: false,
    canAdd: false,
    canEdit: false,
    canDelete: false,
  },
  applications: {
    canView: false,
    canApprove: false,
    canReject: false,
    canGenerateVerificationCode: false,
    canAppearInModeratorList: false,
  },
  payments: {
    canViewPendingRenewals: false,
    canViewTransactions: false,
    canApproveOfflinePayment: false,
    canRejectOfflinePayment: false,
  },
};

/**
 * Merge partial permissions with defaults for backward compatibility.
 */
export function mergeWithDefaults(partial?: Partial<ModeratorPermissions>): ModeratorPermissions {
  return {
    students: { ...DEFAULT_MODERATOR_PERMISSIONS.students, ...(partial?.students || {}) },
    drivers: { ...DEFAULT_MODERATOR_PERMISSIONS.drivers, ...(partial?.drivers || {}) },
    buses: { ...DEFAULT_MODERATOR_PERMISSIONS.buses, ...(partial?.buses || {}) },
    routes: { ...DEFAULT_MODERATOR_PERMISSIONS.routes, ...(partial?.routes || {}) },
    applications: { ...DEFAULT_MODERATOR_PERMISSIONS.applications, ...(partial?.applications || {}) },
    payments: { ...DEFAULT_MODERATOR_PERMISSIONS.payments, ...(partial?.payments || {}) },
  };
}

/**
 * Permission category labels for the UI
 */
export const PERMISSION_CATEGORIES = {
  students: {
    label: 'Student Management',
    icon: 'Users',
    color: 'blue',
    permissions: {
      canView: 'View Students',
      canAdd: 'Add Students',
      canEdit: 'Edit Students',
      canDelete: 'Delete Students',
      canRevoke: 'Revoke / Restore Access',
      canReassign: 'Student Reassignment',
    },
  },
  applications: {
    label: 'Student Applications',
    icon: 'ClipboardCheck',
    color: 'orange',
    permissions: {
      canView: 'View Applications',
      canApprove: 'Approve / Reject Applications',
    },
  },
  payments: {
    label: 'Student Payment Operations',
    icon: 'CreditCard',
    color: 'purple',
    permissions: {
      canViewPendingRenewals: 'View Pending Renewal Requests',
      canViewTransactions: 'View Transaction History',
      canApproveOfflinePayment: 'Approve Offline Payments',
      canRejectOfflinePayment: 'Reject Offline Payments',
    },
  },
  drivers: {
    label: 'Driver Management',
    icon: 'UserCog',
    color: 'indigo',
    permissions: {
      canView: 'View Drivers',
      canAdd: 'Add Drivers',
      canEdit: 'Edit Drivers',
      canDelete: 'Delete Drivers',
      canRevoke: 'Revoke / Restore Access',
      canReassign: 'Driver Reassignment',
      canManagePickupBlocks: 'Manage Pickup Blocks',
    },
  },
  buses: {
    label: 'Fleet Management',
    icon: 'Bus',
    color: 'amber',
    permissions: {
      canView: 'View Buses',
      canAdd: 'Add Buses',
      canEdit: 'Edit Buses',
      canDelete: 'Delete Buses',
      canReassign: 'Bus Route Reassignment',
    },
  },
  routes: {
    label: 'Route Management',
    icon: 'MapPin',
    color: 'emerald',
    permissions: {
      canView: 'View Routes',
      canAdd: 'Add Routes',
      canEdit: 'Edit Routes',
      canDelete: 'Delete Routes',
    },
  },
} as const;
