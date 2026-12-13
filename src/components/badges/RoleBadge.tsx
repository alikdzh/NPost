import { useEffect, useState } from 'react';
import { BadgeCheck, Code, Crown, Headset, Shield, ShieldCheck } from 'lucide-react';
import type { PublicUserSummary, RoleName } from '../../shared/types';

interface RoleBadgeProps {
  role: RoleName;
  size?: 'xs' | 'sm';
}

const ROLE_CONFIG: Record<
  Exclude<RoleName, 'USER'>,
  { label: string; Icon: typeof Shield; classes: string }
> = {
  SUPPORT: {
    label: 'SUPPORT',
    Icon: Headset,
    classes: 'bg-blue-500/15 text-blue-300 border border-blue-400/30',
  },
  MODERATOR: {
    label: 'MODERATOR',
    Icon: ShieldCheck,
    classes: 'bg-cyan-500/15 text-cyan-300 border border-cyan-400/30',
  },
  ADMIN: {
    label: 'ADMIN',
    Icon: Shield,
    classes: 'bg-[#8B35F5]/20 text-[#D4A6FF] border border-[#B14AFF]/40',
  },
  DEVELOPER: {
    label: 'DEVELOPER',
    Icon: Code,
    classes: 'bg-amber-500/15 text-amber-300 border border-amber-400/35',
  },
};

/**
 * Centralized public RoleBadge component.
 * Renders official NPost staff badges across feeds, profiles, comments, leaderboards, and admin tables.
 */
export function RoleBadge({ role, size = 'xs' }: RoleBadgeProps) {
  if (!role || role === 'USER') return null;
  const cfg = ROLE_CONFIG[role];
  if (!cfg) return null;
  const { Icon, label, classes } = cfg;

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md font-semibold tracking-wider uppercase whitespace-nowrap shrink-0 ${classes} ${
        size === 'sm' ? 'px-2 py-0.5 text-[10px]' : 'px-1.5 py-0.5 text-[9px]'
      }`}
      title={`Official NPost ${label}`}
    >
      <Icon className={size === 'sm' ? 'w-3 h-3' : 'w-2.5 h-2.5'} />
      <span>{label}</span>
    </span>
  );
}

export function VerifiedBadge({
  telegramVerified,
  isPremium,
}: {
  telegramVerified?: boolean;
  isPremium?: boolean;
}) {
  return (
    <>
      {telegramVerified && (
        <span title="Telegram Verified" className="inline-flex items-center shrink-0 text-sky-400">
          <BadgeCheck className="w-4 h-4" />
        </span>
      )}
      {isPremium && (
        <span title="NPost Premium" className="inline-flex items-center shrink-0 text-[#B14AFF]">
          <Crown className="w-3.5 h-3.5" />
        </span>
      )}
    </>
  );
}

export function UserAvatar({
  user,
  size = 'md',
  className = '',
}: {
  user: Pick<PublicUserSummary, 'avatarInitials' | 'avatarColor' | 'avatarUrl' | 'displayName'>;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [user.avatarUrl]);

  const dims =
    size === 'xs'
      ? 'w-7 h-7 text-xs'
      : size === 'sm'
        ? 'w-9 h-9 text-sm'
        : size === 'md'
          ? 'w-11 h-11 text-base'
          : size === 'lg'
            ? 'w-14 h-14 text-xl'
            : 'w-20 h-20 text-2xl';

  if (user.avatarUrl && !imgFailed) {
    return (
      <img
        src={user.avatarUrl}
        alt={user.displayName}
        referrerPolicy="no-referrer"
        onError={() => setImgFailed(true)}
        className={`${dims} rounded-full object-cover border border-white/15 shrink-0 ${className}`}
      />
    );
  }

  return (
    <div
      className={`${dims} rounded-full bg-gradient-to-br ${user.avatarColor} flex items-center justify-center font-display font-bold text-white border border-white/15 shrink-0 select-none ${className}`}
      aria-hidden="true"
    >
      {user.avatarInitials}
    </div>
  );
}
