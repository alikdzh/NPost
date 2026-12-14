import { useCallback, useEffect, useRef, useState } from 'react';
import { Award, Camera, Check, Flame, Gift, RotateCcw, Share2, Shield, Sparkles } from 'lucide-react';
import type { PostDTO, UserProfileDTO } from '../shared/types';
import { apiFetch } from '../lib/api';
import { uploadProfileMedia } from '../lib/imageUpload';
import { useNPostStore } from '../stores/useNPostStore';
import { AppShell } from '../components/layout/AppShell';
import { RoleBadge, UserAvatar, VerifiedBadge } from '../components/badges/RoleBadge';
import { formatCompactNumber, PostCard } from '../components/posts/PostCard';

type ProfileTab = 'posts' | 'replies' | 'media' | 'likes' | 'achievements';

export function ProfileScreen({ username }: { username?: string }) {
  const { currentUser, navigate, refreshUser, showToast } = useNPostStore();
  const targetHandle = username || currentUser?.username || '';
  const [profile, setProfile] = useState<UserProfileDTO | null>(null);
  const [posts, setPosts] = useState<PostDTO[]>([]);
  const [likedPosts, setLikedPosts] = useState<PostDTO[]>([]);
  const [replies, setReplies] = useState<
    { id: string; content: string; createdAt: string; postId: string; postContent: string }[]
  >([]);
  const [activeTab, setActiveTab] = useState<ProfileTab>('achievements');
  const [editing, setEditing] = useState(false);
  const [editUsername, setEditUsername] = useState('');
  const [editName, setEditName] = useState('');
  const [editBio, setEditBio] = useState('');
  const [editAvatarUrl, setEditAvatarUrl] = useState<string | null>(null);
  const [editCoverUrl, setEditCoverUrl] = useState<string | null>(null);
  const [editCoverMimeType, setEditCoverMimeType] = useState<string | null>(null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [uploadingCover, setUploadingCover] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);

  const loadProfile = useCallback(async () => {
    if (!targetHandle) {
      setLoading(false);
      setProfile(null);
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch<{
        profile?: UserProfileDTO;
        posts?: PostDTO[];
        likedPosts?: PostDTO[];
        replies?: { id: string; content: string; createdAt: string; postId: string; postContent: string }[];
      }>(`/api/v1/profiles/${encodeURIComponent(targetHandle)}`);
      if (!res.profile) {
        setProfile(null);
        return;
      }
      setProfile(res.profile);
      setPosts(Array.isArray(res.posts) ? res.posts : []);
      setLikedPosts(Array.isArray(res.likedPosts) ? res.likedPosts : []);
      setReplies(Array.isArray(res.replies) ? res.replies : []);
      setEditUsername(res.profile.username || '');
      setEditName(res.profile.displayName || '');
      setEditBio(res.profile.bio || '');
      setEditAvatarUrl(
        res.profile.avatarUrl && res.profile.avatarUrl !== res.profile.telegramPhotoUrl
          ? res.profile.avatarUrl
          : null
      );
      setEditCoverUrl(res.profile.coverUrl ?? null);
      setEditCoverMimeType(res.profile.coverMimeType ?? null);
    } catch {
      setProfile(null);
    } finally {
      setLoading(false);
    }
  }, [targetHandle]);

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  const isOwnProfile = Boolean(currentUser && profile && currentUser.id === profile.id);

  const openEditModal = () => {
    if (!profile) return;
    setEditUsername(profile.username);
    setEditName(profile.displayName);
    setEditBio(profile.bio || '');
    setEditAvatarUrl(
      profile.avatarUrl && profile.avatarUrl !== profile.telegramPhotoUrl
        ? profile.avatarUrl
        : null
    );
    setEditCoverUrl(profile.coverUrl ?? null);
    setEditCoverMimeType(profile.coverMimeType ?? null);
    setEditing(true);
  };

  const handleMediaFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>,
    kind: 'avatar' | 'cover'
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (kind === 'avatar') setUploadingAvatar(true);
    else setUploadingCover(true);

    try {
      const uploaded = await uploadProfileMedia(file, kind);
      if (kind === 'avatar') {
        setEditAvatarUrl(uploaded.url);
      } else {
        setEditCoverUrl(uploaded.url);
        setEditCoverMimeType(uploaded.mimeType);
      }
      showToast(
        kind === 'avatar'
          ? 'Profile photo ready to save'
          : uploaded.mimeType.startsWith('video/')
            ? 'Cover video ready to save'
            : uploaded.mimeType === 'image/gif'
              ? 'Animated GIF cover ready to save'
              : 'Cover photo ready to save',
        'info'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to process media.', 'error');
    } finally {
      if (kind === 'avatar') setUploadingAvatar(false);
      else setUploadingCover(false);
    }
  };

  const handleToggleFollow = async () => {
    if (!profile) return;
    const res = await apiFetch<{ isFollowing: boolean }>(`/api/v1/follows/${profile.id}`, {
      method: 'POST',
    });
    setProfile({
      ...profile,
      isFollowing: res.isFollowing,
      followersCount: profile.followersCount + (res.isFollowing ? 1 : -1),
    });
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || uploadingAvatar || uploadingCover) return;
    setSaving(true);
    try {
      const res = await apiFetch<{ profile: UserProfileDTO }>('/api/v1/profiles/me', {
        method: 'PATCH',
        body: JSON.stringify({
          username: editUsername,
          displayName: editName,
          bio: editBio,
          avatarUrl: editAvatarUrl,
          coverUrl: editCoverUrl,
        }),
      });
      setProfile(res.profile);
      setEditing(false);
      await refreshUser();
      if (username && res.profile.username !== username) {
        navigate(`/profile/${res.profile.username}`);
      } else {
        await loadProfile();
      }
      showToast('Profile updated', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update profile.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const previewEffectiveAvatar = editAvatarUrl ?? profile?.telegramPhotoUrl ?? null;

  return (
    <AppShell title="Profile" showBack={!isOwnProfile && Boolean(username)}>
      {loading || !profile ? (
        <div className="p-6 text-sm text-[#A5A0B5]">Loading profile...</div>
      ) : (
        <div>
          {/* Cover Banner with Smooth Gradient Transitions & Camera Overlays */}
          <div
            className={`group h-36 sm:h-44 bg-gradient-to-br ${profile.coverGradient} relative transition-all duration-700 ease-out`}
          >
            <div className="absolute inset-0 overflow-hidden">
              {profile.coverUrl ? (
                profile.coverMimeType?.startsWith('video/') ? (
                  <video
                    src={profile.coverUrl}
                    aria-label={`${profile.displayName} cover video`}
                    autoPlay
                    loop
                    muted
                    playsInline
                    className="w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-[1.03]"
                  />
                ) : (
                  <img
                    src={profile.coverUrl}
                    alt={`${profile.displayName} cover`}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-[1.03]"
                  />
                )
              ) : profile.telegramPhotoUrl ? (
                <img
                  src={profile.telegramPhotoUrl}
                  alt={`${profile.displayName} Telegram cover`}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover opacity-50 scale-105 blur-[1px] transition-all duration-700 ease-out group-hover:opacity-65 group-hover:scale-110"
                />
              ) : (
                <div className="w-full h-full bg-[radial-gradient(ellipse_at_top_right,rgba(177,74,255,0.28),transparent_60%)] transition-opacity duration-700 ease-out group-hover:opacity-100 opacity-75" />
              )}

              {/* Smooth multi-stop gradient scrims */}
              <div className="absolute inset-0 bg-gradient-to-br from-[#8B35F5]/15 via-transparent to-[#B14AFF]/15 opacity-75 group-hover:opacity-100 transition-opacity duration-500 ease-out pointer-events-none" />
              <div className="absolute inset-0 bg-gradient-to-t from-[#09080F] via-[#09080F]/40 to-black/25 transition-opacity duration-500 ease-out pointer-events-none" />
              <div className="absolute bottom-0 inset-x-0 h-px bg-gradient-to-r from-transparent via-[#B14AFF]/35 to-transparent pointer-events-none" />
            </div>

            {isOwnProfile && (
              <button
                type="button"
                onClick={openEditModal}
                aria-label="Edit cover photo"
                className="absolute bottom-3.5 right-3.5 z-10 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#09080F]/75 backdrop-blur-md border border-white/15 text-[11px] font-semibold text-white shadow-lg shadow-black/40 hover:bg-[#8B35F5]/30 hover:border-[#B14AFF]/60 active:scale-95 transition-all duration-300 min-h-[36px]"
              >
                <Camera className="w-3.5 h-3.5 text-[#D4A6FF]" />
                <span>Edit cover</span>
              </button>
            )}

            <div className="absolute -bottom-10 left-4 z-10">
              {isOwnProfile ? (
                <button
                  type="button"
                  onClick={openEditModal}
                  aria-label="Edit profile photo"
                  className="relative block rounded-full group/avatar focus:outline-none focus-visible:ring-2 focus-visible:ring-[#B14AFF]"
                >
                  <UserAvatar
                    user={profile}
                    size="xl"
                    className="ring-4 ring-[#09080F] shadow-xl shadow-black/60 transition-transform duration-300 ease-out group-hover/avatar:scale-[1.02]"
                  />
                  <span
                    aria-hidden="true"
                    className="absolute inset-0 rounded-full bg-black/50 backdrop-blur-[1px] opacity-0 group-hover/avatar:opacity-100 group-focus-visible/avatar:opacity-100 transition-opacity duration-300 flex items-center justify-center"
                  >
                    <Camera className="w-5 h-5 text-white drop-shadow" />
                  </span>
                  <span
                    aria-hidden="true"
                    className="absolute -bottom-0.5 -right-0.5 w-7 h-7 rounded-full bg-[#181525] border border-white/25 text-white flex items-center justify-center shadow-lg transition-all duration-300 group-hover/avatar:bg-[#8B35F5] group-hover/avatar:border-[#B14AFF]"
                  >
                    <Camera className="w-3.5 h-3.5" />
                  </span>
                </button>
              ) : (
                <UserAvatar
                  user={profile}
                  size="xl"
                  className="ring-4 ring-[#09080F] shadow-xl shadow-black/60"
                />
              )}
            </div>
          </div>

          {/* Identity & Actions */}
          <div className="pt-12 px-4 pb-5 space-y-3 border-b border-white/[0.08]">
            {profile.telegramConnected && (
              <p className="text-[11px] font-semibold tracking-wider uppercase text-[#B14AFF]">
                Telegram Connected
              </p>
            )}

            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <h2 className="font-display text-xl font-bold text-white">
                    {profile.displayName}
                  </h2>
                  <VerifiedBadge
                    telegramVerified={profile.telegramVerified}
                    isPremium={profile.isPremium}
                  />
                  <RoleBadge role={profile.role} size="sm" />
                </div>
                <p className="text-xs text-[#706B80]">@{profile.username}</p>
              </div>

              <button
                type="button"
                onClick={async () => {
                  if (navigator.clipboard) {
                    await navigator.clipboard
                      .writeText(`${window.location.origin}/profile/${profile.username}`)
                      .catch(() => undefined);
                  }
                  showToast('Profile link copied', 'success');
                }}
                aria-label="Share profile"
                className="min-h-[38px] min-w-[38px] rounded-xl bg-[#181525] border border-white/10 flex items-center justify-center text-[#A5A0B5] hover:text-white"
              >
                <Share2 className="w-4 h-4" />
              </button>
            </div>

            {profile.bio && (
              <p className="text-sm text-[#A5A0B5] whitespace-pre-line leading-relaxed">
                {profile.bio}
              </p>
            )}

            <div className="flex items-center gap-5 text-xs tabular-nums">
              <span>
                <strong className="text-white font-semibold">
                  {formatCompactNumber(profile.followersCount)}
                </strong>{' '}
                <span className="text-[#706B80]">Followers</span>
              </span>
              <span>
                <strong className="text-white font-semibold">
                  {formatCompactNumber(profile.followingCount)}
                </strong>{' '}
                <span className="text-[#706B80]">Following</span>
              </span>
            </div>

            <div className="flex items-center gap-2.5 pt-1">
              {isOwnProfile ? (
                <>
                  <button
                    type="button"
                    onClick={openEditModal}
                    className="flex-1 py-2.5 rounded-xl bg-[#181525] border border-white/10 text-xs font-semibold text-white hover:bg-[#211B32] min-h-[42px]"
                  >
                    Edit profile
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('/premium')}
                    className="flex-1 py-2.5 rounded-xl npost-gradient text-xs font-semibold text-white min-h-[42px]"
                  >
                    {profile.isPremium ? 'Premium Active' : 'Get Premium'}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={handleToggleFollow}
                    className={`flex-1 py-2.5 rounded-xl text-xs font-semibold min-h-[42px] ${
                      profile.isFollowing
                        ? 'bg-[#181525] border border-white/10 text-white'
                        : 'npost-gradient text-white'
                    }`}
                  >
                    {profile.isFollowing ? 'Following' : 'Follow'}
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate(`/send-gift/${profile.id}`)}
                    className="flex-1 py-2.5 rounded-xl bg-[#211B32] border border-white/10 text-xs font-semibold text-white flex items-center justify-center gap-1.5 min-h-[42px]"
                  >
                    <Gift className="w-3.5 h-3.5 text-[#B14AFF]" />
                    <span>Send Gift</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Profile Tabs */}
          <div className="flex items-center justify-between px-4 border-b border-white/[0.08] overflow-x-auto">
            {(
              [
                ['posts', 'Posts'],
                ['replies', 'Replies'],
                ['media', 'Media'],
                ['likes', 'Likes'],
                ['achievements', 'Achievements'],
              ] as const
            ).map(([key, label]) => {
              const active = activeTab === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setActiveTab(key)}
                  className={`relative py-3 px-2 text-xs font-medium whitespace-nowrap shrink-0 ${
                    active ? 'text-white' : 'text-[#706B80] hover:text-[#A5A0B5]'
                  }`}
                >
                  <span>{label}</span>
                  {active && (
                    <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-[#B14AFF] rounded-full" />
                  )}
                </button>
              );
            })}
          </div>

          {/* Tab Content */}
          {activeTab === 'achievements' && (
            <div className="p-4 space-y-5">
              {/* Streak Showcase Card matching PDF Profile */}
              <div className="npost-card rounded-2xl p-4 space-y-4">
                <p className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
                  Streak Showcase
                </p>
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div>
                    <p className="font-display text-2xl font-bold text-white tabular-nums">
                      {profile.streakStats.currentDays}
                    </p>
                    <p className="text-[10px] text-[#706B80] uppercase mt-0.5">Current Days</p>
                  </div>
                  <div className="border-x border-white/[0.08]">
                    <p className="font-display text-2xl font-bold text-white tabular-nums">
                      {profile.streakStats.totalStreak}
                    </p>
                    <p className="text-[10px] text-[#706B80] uppercase mt-0.5">Total Streak</p>
                  </div>
                  <div>
                    <p className="font-display text-2xl font-bold text-white tabular-nums">
                      {profile.streakStats.longestStreak}
                    </p>
                    <p className="text-[10px] text-[#706B80] uppercase mt-0.5">Longest</p>
                  </div>
                </div>
                <p className="text-center text-xs text-[#A5A0B5] pt-2 border-t border-white/[0.06] tabular-nums">
                  Friend {profile.streakStats.friendDays}d · Couple{' '}
                  {profile.streakStats.coupleDays}d · Group {profile.streakStats.groupDays}d
                </p>
              </div>

              {/* Achievements Grid */}
              <div className="space-y-3">
                <h3 className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
                  Achievements
                </h3>
                <div className="grid grid-cols-3 gap-2.5">
                  {profile.achievements.map((ach) => (
                    <div
                      key={ach.id}
                      className={`rounded-2xl p-3 text-center border space-y-1.5 ${
                        ach.unlocked
                          ? 'bg-[#181525] border-[#B14AFF]/30'
                          : 'bg-[#12101C] border-white/[0.05] opacity-50'
                      }`}
                    >
                      <div className="w-8 h-8 rounded-xl mx-auto flex items-center justify-center bg-[#211B32] text-[#B14AFF]">
                        {ach.code === 'ADMIN' ? (
                          <Shield className="w-4 h-4" />
                        ) : ach.code.includes('DAY') ? (
                          <Flame className="w-4 h-4" />
                        ) : ach.unlocked ? (
                          <Award className="w-4 h-4" />
                        ) : (
                          <Sparkles className="w-4 h-4" />
                        )}
                      </div>
                      <p className="text-[10px] font-semibold text-white tracking-wide truncate">
                        {ach.title}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {activeTab === 'posts' && (
            <div>
              {posts.length === 0 ? (
                <p className="p-8 text-center text-sm text-[#706B80]">No posts published yet.</p>
              ) : (
                posts.map((p) => (
                  <PostCard
                    key={p.id}
                    post={p}
                    onUpdate={(upd) => setPosts((prev) => prev.map((x) => (x.id === upd.id ? upd : x)))}
                  />
                ))
              )}
            </div>
          )}

          {activeTab === 'media' && (
            <div>
              {posts.filter((p) => p.mediaUrls.length > 0).length === 0 ? (
                <p className="p-8 text-center text-sm text-[#706B80]">No media moments yet.</p>
              ) : (
                posts
                  .filter((p) => p.mediaUrls.length > 0)
                  .map((p) => (
                    <PostCard
                      key={p.id}
                      post={p}
                      onUpdate={(upd) =>
                        setPosts((prev) => prev.map((x) => (x.id === upd.id ? upd : x)))
                      }
                    />
                  ))
              )}
            </div>
          )}

          {activeTab === 'likes' && (
            <div>
              {likedPosts.length === 0 ? (
                <p className="p-8 text-center text-sm text-[#706B80]">No liked posts yet.</p>
              ) : (
                likedPosts.map((p) => (
                  <PostCard
                    key={p.id}
                    post={p}
                    onUpdate={(upd) =>
                      setLikedPosts((prev) => prev.map((x) => (x.id === upd.id ? upd : x)))
                    }
                  />
                ))
              )}
            </div>
          )}

          {activeTab === 'replies' && (
            <div className="divide-y divide-white/[0.06]">
              {replies.length === 0 ? (
                <p className="p-8 text-center text-sm text-[#706B80]">No replies yet.</p>
              ) : (
                replies.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => navigate(`/post/${r.postId}`)}
                    className="w-full p-4 text-left hover:bg-white/[0.02]"
                  >
                    <p className="text-xs text-[#706B80] truncate">On: {r.postContent}</p>
                    <p className="text-sm text-white mt-1">{r.content}</p>
                  </button>
                ))
              )}
            </div>
          )}

          {/* Edit Profile Modal */}
          {editing && (
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Edit profile"
              className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
            >
              <form
                onSubmit={handleSaveProfile}
                className="w-full sm:max-w-md max-h-[92vh] overflow-y-auto bg-[#12101C] border border-white/10 rounded-t-3xl sm:rounded-3xl p-5 sm:p-6 space-y-4"
              >
                <div className="flex items-center justify-between">
                  <h3 className="font-display text-lg font-bold text-white">Edit profile</h3>
                  <span className="text-[11px] text-[#706B80]">
                    {profile.telegramPhotoUrl ? 'Telegram default linked' : 'Custom photos'}
                  </span>
                </div>

                {/* Hidden File Inputs */}
                <input
                  ref={coverInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm"
                  aria-label="Upload cover media"
                  onChange={(e) => handleMediaFileChange(e, 'cover')}
                  className="hidden"
                />
                <input
                  ref={avatarInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  aria-label="Upload profile photo"
                  onChange={(e) => handleMediaFileChange(e, 'avatar')}
                  className="hidden"
                />

                {/* Cover Media Preview & Controls */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-[#A5A0B5]">
                      Cover <span className="text-[#706B80] font-normal">(Photo, GIF, MP4, WebM)</span>
                    </span>
                    {editCoverUrl && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditCoverUrl(null);
                          setEditCoverMimeType(null);
                        }}
                        className="inline-flex items-center gap-1 text-[11px] text-[#B14AFF] hover:text-white transition-colors"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>{profile.telegramPhotoUrl ? 'Use Telegram photo' : 'Reset cover'}</span>
                      </button>
                    )}
                  </div>
                  <div
                    className={`group/cov relative h-28 rounded-2xl overflow-hidden border border-white/10 bg-gradient-to-br ${profile.coverGradient}`}
                  >
                    {editCoverUrl ? (
                      editCoverMimeType?.startsWith('video/') ? (
                        <video
                          src={editCoverUrl}
                          aria-label="Cover video preview"
                          autoPlay
                          loop
                          muted
                          playsInline
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <img
                          src={editCoverUrl}
                          alt="Cover preview"
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      )
                    ) : profile.telegramPhotoUrl ? (
                      <img
                        src={profile.telegramPhotoUrl}
                        alt="Default Telegram cover preview"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover opacity-50 scale-105 blur-[1px]"
                      />
                    ) : null}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-black/25 to-black/20 flex items-center justify-center transition-colors duration-300 group-hover/cov:bg-black/45">
                      <button
                        type="button"
                        disabled={uploadingCover}
                        onClick={() => coverInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#09080F]/80 backdrop-blur-md border border-white/20 text-xs font-semibold text-white hover:bg-[#8B35F5]/30 hover:border-[#B14AFF]/60 transition-all min-h-[38px] disabled:opacity-60"
                      >
                        <Camera className="w-3.5 h-3.5 text-[#D4A6FF]" />
                        <span>{uploadingCover ? 'Uploading...' : 'Change cover'}</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Profile Picture Preview & Controls */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-[#A5A0B5]">Profile picture</span>
                    {editAvatarUrl && (
                      <button
                        type="button"
                        onClick={() => setEditAvatarUrl(null)}
                        className="inline-flex items-center gap-1 text-[11px] text-[#B14AFF] hover:text-white transition-colors"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>{profile.telegramPhotoUrl ? 'Use Telegram photo' : 'Reset photo'}</span>
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-3.5 p-3 rounded-2xl bg-[#181525] border border-white/[0.08]">
                    <button
                      type="button"
                      disabled={uploadingAvatar}
                      onClick={() => avatarInputRef.current?.click()}
                      aria-label="Choose profile photo"
                      className="relative rounded-full group/avpreview shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#B14AFF]"
                    >
                      <UserAvatar
                        user={{
                          displayName: editName || profile.displayName,
                          avatarInitials: (editName || profile.displayName).slice(0, 1).toUpperCase(),
                          avatarColor: profile.avatarColor,
                          avatarUrl: previewEffectiveAvatar,
                        }}
                        size="lg"
                      />
                      <span
                        aria-hidden="true"
                        className="absolute inset-0 rounded-full bg-black/50 opacity-0 group-hover/avpreview:opacity-100 transition-opacity flex items-center justify-center"
                      >
                        <Camera className="w-4 h-4 text-white" />
                      </span>
                    </button>
                    <div className="flex-1 min-w-0 space-y-1.5">
                      <p className="text-xs text-[#A5A0B5] leading-snug">
                        {editAvatarUrl
                          ? 'Custom profile photo selected.'
                          : profile.telegramPhotoUrl
                            ? 'Using your default Telegram profile photo.'
                            : 'Default initials active until you add a photo.'}
                      </p>
                      <button
                        type="button"
                        disabled={uploadingAvatar}
                        onClick={() => avatarInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#211B32] border border-white/15 text-xs font-semibold text-white hover:border-[#B14AFF]/50 transition-colors min-h-[36px] disabled:opacity-60"
                      >
                        <Camera className="w-3.5 h-3.5 text-[#D4A6FF]" />
                        <span>{uploadingAvatar ? 'Uploading...' : 'Change photo'}</span>
                      </button>
                    </div>
                  </div>
                </div>

                <div>
                  <label htmlFor="edit-username" className="block text-xs text-[#A5A0B5] mb-1">
                    Username
                  </label>
                  <input
                    id="edit-username"
                    value={editUsername}
                    onChange={(e) =>
                      setEditUsername(e.target.value.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase())
                    }
                    minLength={3}
                    maxLength={24}
                    required
                    className="w-full bg-[#181525] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white font-mono-num"
                  />
                </div>
                <div>
                  <label htmlFor="edit-name" className="block text-xs text-[#A5A0B5] mb-1">
                    Display name
                  </label>
                  <input
                    id="edit-name"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    required
                    className="w-full bg-[#181525] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white"
                  />
                </div>
                <div>
                  <label htmlFor="edit-bio" className="block text-xs text-[#A5A0B5] mb-1">
                    Bio
                  </label>
                  <textarea
                    id="edit-bio"
                    value={editBio}
                    onChange={(e) => setEditBio(e.target.value)}
                    rows={3}
                    maxLength={200}
                    className="w-full bg-[#181525] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white"
                  />
                </div>
                <div className="flex items-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setEditing(false)}
                    className="flex-1 py-2.5 rounded-xl bg-[#181525] text-xs font-semibold text-[#A5A0B5] min-h-[44px]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving || uploadingAvatar || uploadingCover}
                    className="flex-1 py-2.5 rounded-xl npost-gradient text-xs font-semibold text-white flex items-center justify-center gap-1.5 min-h-[44px] disabled:opacity-60"
                  >
                    <Check className="w-4 h-4" />
                    <span>{saving ? 'Saving...' : 'Save'}</span>
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      )}
    </AppShell>
  );
}
