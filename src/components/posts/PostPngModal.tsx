import { useEffect, useState } from 'react';
import { Check, Copy, Download, Share2, X } from 'lucide-react';
import type { PostDTO } from '../../shared/types';
import { renderPostCardToPng, type PostPngExportResult } from '../../lib/postCardPng';
import { useNPostStore } from '../../stores/useNPostStore';

interface PostPngModalProps {
  post: PostDTO | null;
  onClose: () => void;
}

export function PostPngModal({ post, onClose }: PostPngModalProps) {
  const showToast = useNPostStore((s) => s.showToast);
  const [includeStats, setIncludeStats] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [result, setResult] = useState<PostPngExportResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!post) {
      setResult(null);
      setError(null);
      setCopied(false);
      return;
    }

    let cancelled = false;
    setRendering(true);
    setError(null);
    setCopied(false);

    renderPostCardToPng(post, { includeStats })
      .then((res) => {
        if (!cancelled) {
          setResult(res);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to generate PNG image.');
        }
      })
      .finally(() => {
        if (!cancelled) setRendering(false);
      });

    return () => {
      cancelled = true;
    };
  }, [post, includeStats]);

  if (!post) return null;

  const handleDownload = () => {
    if (!result) return;
    const blobUrl = URL.createObjectURL(result.blob);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = result.filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
    showToast('Post card PNG downloaded!', 'success');
  };

  const handleCopyImage = async () => {
    if (!result) return;
    try {
      if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
        handleDownload();
        return;
      }
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': result.blob }),
      ]);
      setCopied(true);
      showToast('PNG image copied to clipboard!', 'success');
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      handleDownload();
    }
  };

  const handleShareImage = async () => {
    if (!result) return;
    try {
      const file = new File([result.blob], result.filename, { type: 'image/png' });
      if (navigator.share && navigator.canShare?.({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: `Post by ${post.isAnonymous ? 'Anonymous' : post.author.displayName}`,
        });
        return;
      }
      handleDownload();
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      handleDownload();
    }
  };

  const canWebShareFiles =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Export post card as PNG"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-lg bg-[#181525] border border-white/10 rounded-t-3xl sm:rounded-3xl p-5 space-y-4 shadow-2xl max-h-[92dvh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1 bg-white/15 rounded-full mx-auto sm:hidden shrink-0" />

        <div className="flex items-center justify-between gap-3 shrink-0">
          <div>
            <h3 className="font-display text-base font-bold text-white">Save Card as PNG</h3>
            <p className="text-xs text-[#A5A0B5]">
              High-resolution card ready to download or share anywhere
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close PNG preview"
            className="min-h-[40px] min-w-[40px] rounded-xl flex items-center justify-center text-[#A5A0B5] hover:text-white hover:bg-white/5"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Style Switcher */}
        <div className="flex items-center justify-between gap-2 bg-[#12101C] p-1 rounded-xl border border-white/[0.06] shrink-0">
          <button
            type="button"
            onClick={() => setIncludeStats(false)}
            className={`flex-1 min-h-[38px] rounded-lg text-xs font-semibold transition-colors ${
              !includeStats
                ? 'bg-[#251E3D] text-white border border-white/10'
                : 'text-[#A5A0B5] hover:text-white'
            }`}
          >
            Clean Card
          </button>
          <button
            type="button"
            onClick={() => setIncludeStats(true)}
            className={`flex-1 min-h-[38px] rounded-lg text-xs font-semibold transition-colors ${
              includeStats
                ? 'bg-[#251E3D] text-white border border-white/10'
                : 'text-[#A5A0B5] hover:text-white'
            }`}
          >
            With Counts
          </button>
        </div>

        {/* Preview Container */}
        <div className="flex-1 min-h-[180px] overflow-y-auto rounded-2xl bg-[#0B0A10] border border-white/[0.06] p-3 flex items-center justify-center">
          {rendering && !result ? (
            <div className="py-12 text-xs text-[#A5A0B5] animate-pulse">
              Rendering high-DPI PNG card...
            </div>
          ) : error ? (
            <div className="py-10 text-center space-y-2">
              <p className="text-xs text-rose-400">{error}</p>
            </div>
          ) : result ? (
            <img
              src={result.dataUrl}
              alt="Rendered post card PNG preview"
              className={`w-full h-auto rounded-2xl shadow-lg select-auto transition-opacity ${
                rendering ? 'opacity-60' : 'opacity-100'
              }`}
            />
          ) : null}
        </div>

        {/* Action Buttons */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 shrink-0">
          <button
            type="button"
            disabled={!result || rendering}
            onClick={handleDownload}
            className="col-span-2 sm:col-span-1 min-h-[44px] px-4 py-2.5 rounded-xl npost-gradient disabled:opacity-40 text-xs font-semibold text-white flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <Download className="w-4 h-4 shrink-0" />
            <span>Download PNG</span>
          </button>

          <button
            type="button"
            disabled={!result || rendering}
            onClick={handleCopyImage}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#251E3D] hover:bg-[#2F264D] border border-white/10 disabled:opacity-40 text-xs font-semibold text-white flex items-center justify-center gap-2 whitespace-nowrap"
          >
            {copied ? (
              <>
                <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-4 h-4 shrink-0" />
                <span>Copy PNG</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={!result || rendering}
            onClick={canWebShareFiles ? handleShareImage : handleDownload}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#251E3D] hover:bg-[#2F264D] border border-white/10 disabled:opacity-40 text-xs font-semibold text-white flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <Share2 className="w-4 h-4 shrink-0" />
            <span>Share PNG</span>
          </button>
        </div>
      </div>
    </div>
  );
}
