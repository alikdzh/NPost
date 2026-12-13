import { useEffect, useState } from 'react';
import { Check, Minus, Plus } from 'lucide-react';
import type { PublicUserSummary } from '../shared/types';
import { apiFetch } from '../lib/api';
import { useNPostStore } from '../stores/useNPostStore';
import { AppShell } from '../components/layout/AppShell';
import { UserAvatar } from '../components/badges/RoleBadge';

export function CreateGroupScreen() {
  const { openModal, showToast } = useNPostStore();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<'PUBLIC' | 'INVITE_ONLY'>('PUBLIC');
  const [minMembersPerDay, setMinMembersPerDay] = useState(3);
  const [people, setPeople] = useState<PublicUserSummary[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    apiFetch<{ people: PublicUserSummary[] }>('/api/v1/explore')
      .then((res) => setPeople(res.people.slice(0, 8)))
      .catch(() => undefined);
  }, []);

  const toggleInvite = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || submitting) return;
    setSubmitting(true);
    try {
      const res = await apiFetch<{ group: { id: string; name: string } }>('/api/v1/streaks/groups', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim(),
          visibility,
          minMembersPerDay,
          invitedUserIds: selectedIds,
        }),
      });
      openModal({ kind: 'GROUP_READY', groupId: res.group.id, groupName: res.group.name });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to create group.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AppShell title="Create Group" showBack>
      <form onSubmit={handleCreate} className="p-4 space-y-5 max-w-lg mx-auto">
        <p className="text-xs text-[#A5A0B5]">Start a shared challenge with your people.</p>

        <div>
          <label
            htmlFor="group-name"
            className="block text-[11px] font-semibold tracking-wider uppercase text-[#706B80] mb-1.5"
          >
            Group Name
          </label>
          <input
            id="group-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. The 7AM Club"
            required
            maxLength={50}
            className="w-full bg-[#181525] border border-white/10 rounded-xl px-3.5 py-3 text-sm text-white placeholder-[#706B80] focus:outline-none focus:border-[#B14AFF]"
          />
        </div>

        <div>
          <label
            htmlFor="group-desc"
            className="block text-[11px] font-semibold tracking-wider uppercase text-[#706B80] mb-1.5"
          >
            Description (Optional)
          </label>
          <textarea
            id="group-desc"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="A little consistency goes a long way."
            rows={2}
            maxLength={160}
            className="w-full bg-[#181525] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white placeholder-[#706B80] focus:outline-none focus:border-[#B14AFF]"
          />
        </div>

        <div>
          <span className="block text-[11px] font-semibold tracking-wider uppercase text-[#706B80] mb-1.5">
            Group Visibility
          </span>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ['PUBLIC', 'Public'],
                ['INVITE_ONLY', 'Invite Only'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setVisibility(key)}
                className={`py-2.5 rounded-xl text-xs font-semibold border min-h-[42px] ${
                  visibility === key
                    ? 'bg-[#8B35F5]/20 border-[#B14AFF] text-white'
                    : 'bg-[#181525] border-white/10 text-[#A5A0B5]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="npost-card rounded-2xl p-4 flex items-center justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
              Daily Participation
            </p>
            <p className="text-xs text-white mt-0.5">Minimum members per day</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Decrease minimum members"
              onClick={() => setMinMembersPerDay((v) => Math.max(2, v - 1))}
              className="w-9 h-9 rounded-lg bg-[#211B32] flex items-center justify-center text-white"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <span className="font-mono-num text-sm font-bold text-white w-6 text-center">
              {minMembersPerDay}
            </span>
            <button
              type="button"
              aria-label="Increase minimum members"
              onClick={() => setMinMembersPerDay((v) => Math.min(10, v + 1))}
              className="w-9 h-9 rounded-lg bg-[#211B32] flex items-center justify-center text-white"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="space-y-2">
          <span className="block text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
            Invite People ({selectedIds.length} selected)
          </span>
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            {people.map((p) => {
              const selected = selectedIds.includes(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => toggleInvite(p.id)}
                  className={`flex items-center gap-2 px-3 py-2 rounded-xl border shrink-0 transition-colors ${
                    selected
                      ? 'bg-[#8B35F5]/20 border-[#B14AFF] text-white'
                      : 'bg-[#181525] border-white/10 text-[#A5A0B5]'
                  }`}
                >
                  <UserAvatar user={p} size="xs" />
                  <span className="text-xs font-medium">{p.displayName.split(' ')[0]}</span>
                  {selected && <Check className="w-3.5 h-3.5 text-[#B14AFF]" />}
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2 pt-2">
          <button
            type="submit"
            disabled={!name.trim() || submitting}
            className="w-full py-3.5 rounded-xl npost-gradient disabled:opacity-40 text-sm font-semibold text-white min-h-[48px]"
          >
            {submitting ? 'Creating...' : 'Create'}
          </button>
          <p className="text-[11px] text-center text-[#706B80]">
            To enable a group streak in Telegram, add the NPost bot to your Telegram group.
          </p>
        </div>
      </form>
    </AppShell>
  );
}
