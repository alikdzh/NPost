import { ALL_PERMISSIONS, PermissionKey, ROLE_HIERARCHY, RoleName } from '../../shared/types';

export const DEFAULT_ROLE_PERMISSIONS: Record<RoleName, PermissionKey[]> = {
  USER: [],
  SUPPORT: ['users.view', 'reports.manage', 'analytics.view'],
  MODERATOR: [
    'users.view',
    'posts.moderate',
    'comments.moderate',
    'reports.manage',
    'groups.manage',
    'analytics.view',
  ],
  ADMIN: [
    'users.view',
    'users.manage',
    'users.ban',
    'posts.moderate',
    'comments.moderate',
    'reports.manage',
    'streaks.manage',
    'groups.manage',
    'gifts.manage',
    'premium.manage',
    'achievements.manage',
    'analytics.view',
    'announcements.manage',
    'wallet.view',
    'audit_logs.view',
  ],
  DEVELOPER: [...ALL_PERMISSIONS],
};

export function isValidRole(role: string): role is RoleName {
  return role in ROLE_HIERARCHY;
}

export function isElevatedRole(role: RoleName): boolean {
  return role !== 'USER';
}

export function parseTelegramIdAllowlist(raw?: string): Set<string> {
  if (!raw) return new Set();
  const cleaned = raw.trim().replace(/^["']|["']$/g, '');
  if (!cleaned) return new Set();
  const ids = new Set<string>();
  for (const part of cleaned.split(/[\s,;]+/)) {
    const token = part.trim();
    if (/^\d{1,20}$/.test(token)) {
      ids.add(token);
    }
  }
  return ids;
}

export function resolveEnvAssignedRole(
  telegramId: string | number | null | undefined,
  env: NodeJS.ProcessEnv = process.env
): RoleName | null {
  if (telegramId === null || telegramId === undefined) return null;
  const normalizedId = String(telegramId).trim();
  if (!/^\d{1,20}$/.test(normalizedId)) return null;

  const developerIds = parseTelegramIdAllowlist(
    env.DEVELOPER_TELEGRAM_IDS || env.TELEGRAM_DEVELOPER_IDS
  );
  if (developerIds.has(normalizedId)) {
    return 'DEVELOPER';
  }

  const adminIds = parseTelegramIdAllowlist(
    env.ADMIN_TELEGRAM_IDS || env.TELEGRAM_ADMIN_IDS || env.ADMIN_IDS
  );
  if (adminIds.has(normalizedId)) {
    return 'ADMIN';
  }

  return null;
}

export function isEnvElevatedAdmin(
  telegramId: string | number | null | undefined,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return resolveEnvAssignedRole(telegramId, env) !== null;
}

export function hasPermission(
  role: RoleName,
  customPermissions: PermissionKey[] | null | undefined,
  required: PermissionKey
): boolean {
  if (role === 'DEVELOPER') return true;
  const effective = new Set<PermissionKey>([
    ...(DEFAULT_ROLE_PERMISSIONS[role] ?? []),
    ...(customPermissions ?? []),
  ]);
  return effective.has(required);
}

export interface RoleAssignmentCheck {
  allowed: boolean;
  reason?: string;
}

/**
 * Prevents privilege escalation:
 * - Only DEVELOPER can grant or revoke DEVELOPER role.
 * - Only DEVELOPER can modify another DEVELOPER's role.
 * - ADMIN can grant/revoke USER, SUPPORT, MODERATOR, and ADMIN (if roles.manage or users.manage is granted).
 * - Users cannot promote themselves to a higher role.
 */
export function canAssignRole(params: {
  actorId: string;
  actorRole: RoleName;
  actorPermissions: PermissionKey[];
  targetUserId: string;
  targetCurrentRole: RoleName;
  newRole: RoleName;
  developerConfirmationCode?: string;
  expectedDeveloperConfirmation?: string;
}): RoleAssignmentCheck {
  const {
    actorId,
    actorRole,
    actorPermissions,
    targetUserId,
    targetCurrentRole,
    newRole,
    developerConfirmationCode,
    expectedDeveloperConfirmation,
  } = params;

  if (!isValidRole(newRole)) {
    return { allowed: false, reason: 'Invalid target role.' };
  }

  if (actorId === targetUserId && ROLE_HIERARCHY[newRole] > ROLE_HIERARCHY[actorRole]) {
    return { allowed: false, reason: 'Self-privilege escalation is forbidden.' };
  }

  if (newRole === 'DEVELOPER' || targetCurrentRole === 'DEVELOPER') {
    if (actorRole !== 'DEVELOPER') {
      return {
        allowed: false,
        reason: 'Only an authorized DEVELOPER account can grant or revoke DEVELOPER privileges.',
      };
    }
    if (
      expectedDeveloperConfirmation &&
      developerConfirmationCode !== expectedDeveloperConfirmation
    ) {
      return {
        allowed: false,
        reason: 'Developer role modification requires additional verification confirmation.',
      };
    }
    return { allowed: true };
  }

  if (actorRole === 'DEVELOPER') {
    return { allowed: true };
  }

  if (
    !hasPermission(actorRole, actorPermissions, 'roles.manage') &&
    !hasPermission(actorRole, actorPermissions, 'users.manage')
  ) {
    return { allowed: false, reason: 'Insufficient permissions to assign roles.' };
  }

  if (ROLE_HIERARCHY[newRole] > ROLE_HIERARCHY[actorRole]) {
    return { allowed: false, reason: 'Cannot assign a role higher than your own.' };
  }

  if (ROLE_HIERARCHY[targetCurrentRole] > ROLE_HIERARCHY[actorRole]) {
    return { allowed: false, reason: 'Cannot modify a user with a higher role.' };
  }

  return { allowed: true };
}
