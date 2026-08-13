'use client';
import React, { useEffect, useState } from 'react';

/**
 * Gated lesson videos. Mounted on every skill page, so the static HTML is
 * identical for everyone; the URLs are fetched at runtime from /api/skill-video
 * and only ever reach a viewer allowed to see them (a teacher, or one of the
 * first 50 accounts). Renders nothing for everyone else — no player, no heading,
 * no trace that a video exists.
 *
 * A lesson is usually filmed in several takes, so this is a playlist: one iframe
 * for the selected part plus a row of part buttons.
 *
 * WHAT LOADS WHEN — three separate decisions, deliberately resolved differently:
 *  - the URL list is fetched on mount, because there is no other way to know
 *    whether this section should exist at all; it is a small gated JSON.
 *  - the Drive iframe mounts ONLY after the viewer asks. That is the expensive
 *    part: a full Google player, its own JS, and a network conversation we should
 *    not start on a page someone is only reading. `loading="lazy"` did not help —
 *    it defers fetching, not mounting.
 *  - playback is Drive's business once mounted.
 *
 * WHY THERE IS A FIT CONTROL. The player is a cross-origin Drive iframe, so this
 * page cannot measure the video's real proportions — that is a browser boundary,
 * not a missing library — and skillContent.json stores URLs with no dimensions.
 * Drive letterboxes rather than crops, so nothing is ever cut off; the actual
 * problem is a phone-shot vertical take rendering as a sliver inside a wide box.
 * Since it cannot be detected, the viewer picks, and the choice is remembered.
 */
const FIT_KEY = 'tsm-video-fit';
type Fit = 'wide' | 'tall';

function drivePreview(url: string): string | null {
  const m = url.match(/\/d\/([^/]+)/) ?? url.match(/[?&]id=([^&]+)/);
  return m ? `https://drive.google.com/file/d/${m[1]}/preview` : null;
}

type Clip = { url: string; ratio?: string };

export function SkillVideo({ slug }: { slug: string }) {
  const [videos, setVideos] = useState<Clip[]>([]);
  const [part, setPart] = useState(0);
  // The viewer has asked for the player. Resets per skill so navigating to another
  // page does not silently mount a second Drive player.
  const [open, setOpen] = useState(false);
  const [fit, setFit] = useState<Fit>('wide');

  // Read the remembered fit after mount, never during render — a localStorage read
  // in the render path diverges from the server markup and trips hydration.
  useEffect(() => {
    try {
      const v = localStorage.getItem(FIT_KEY);
      if (v === 'tall' || v === 'wide') setFit(v);
    } catch {
      /* private mode — the default is fine */
    }
  }, []);

  function chooseFit(next: Fit) {
    setFit(next);
    try {
      localStorage.setItem(FIT_KEY, next);
    } catch {
      /* private mode — the choice still applies for this visit */
    }
  }

  useEffect(() => {
    let alive = true;
    setPart(0);
    setOpen(false);
    fetch(`/api/skill-video?slug=${encodeURIComponent(slug)}`)
      .then((r) => (r.ok ? r.json() : { videos: [] }))
      .then((d) => {
        if (!alive) return;
        // The API may send either shape; normalise once here so the render path
        // never has to ask which it got.
        const raw = Array.isArray(d?.videos) ? d.videos : [];
        const list: Clip[] = raw.flatMap((v: unknown) => {
          if (typeof v === 'string') return v ? [{ url: v }] : [];
          if (v && typeof v === 'object' && typeof (v as Clip).url === 'string' && (v as Clip).url) {
            const { url, ratio } = v as Clip;
            return [ratio ? { url, ratio } : { url }];
          }
          return [];
        });
        setVideos(list);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [slug]);

  if (videos.length === 0) return null;
  const current = videos[Math.min(part, videos.length - 1)];
  const embed = drivePreview(current.url);
  // An authored ratio means the app KNOWS this clip's shape, so it sets the box and
  // the manual control disappears — there is nothing left to guess. Without one we
  // fall back to the viewer's remembered choice.
  const authored = current.ratio;

  return (
    <section className="tm-sec">
      <h2 className="tm-sh">
        Lesson video <span className="tm-teacher-badge">teachers</span>
        {videos.length > 1 && <span className="tm-vidcount">{videos.length} parts</span>}
      </h2>

      {videos.length > 1 && (
        <div className="tm-vidparts" role="tablist" aria-label="Lesson parts">
          {videos.map((_, i) => (
            <button
              key={i}
              type="button"
              role="tab"
              aria-selected={i === part}
              className={`tm-vidpart${i === part ? ' on' : ''}`}
              onClick={() => {
                setPart(i);
                // Switching parts while closed must not force the player open — the
                // viewer may just be picking which take to start with.
                if (open) setOpen(true);
              }}
            >
              {i + 1}
            </button>
          ))}
        </div>
      )}

      {embed && (
        <>
          <div
            className={`tm-skvideo${!authored && fit === 'tall' ? ' tall' : ''}`}
            style={authored ? ({ '--tm-vid-ratio': authored } as React.CSSProperties) : undefined}
          >
            {open ? (
              <iframe
                key={`${current}-${fit}`}
                src={embed}
                title={videos.length > 1 ? `Lesson video, part ${part + 1}` : 'Lesson video'}
                allow="autoplay; fullscreen"
                allowFullScreen
              />
            ) : (
              <button type="button" className="tm-vidposter" onClick={() => setOpen(true)}>
                <span className="tm-vidplay" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor">
                    <path d="M8 5.5v13l11-6.5z" />
                  </svg>
                </span>
                <span className="tm-vidposter-label">
                  Play lesson video{videos.length > 1 ? ` — part ${part + 1} of ${videos.length}` : ''}
                </span>
                <span className="tm-vidposter-note">Loads the Google Drive player</span>
              </button>
            )}
          </div>

          {open && !authored && (
            <div className="tm-vidfit" role="group" aria-label="Video shape">
              <span className="tm-vidfit-lbl">Shape</span>
              <button
                type="button"
                className={`tm-vidfit-btn${fit === 'wide' ? ' on' : ''}`}
                aria-pressed={fit === 'wide'}
                onClick={() => chooseFit('wide')}
              >
                Wide
              </button>
              <button
                type="button"
                className={`tm-vidfit-btn${fit === 'tall' ? ' on' : ''}`}
                aria-pressed={fit === 'tall'}
                onClick={() => chooseFit('tall')}
              >
                Tall
              </button>
            </div>
          )}
        </>
      )}
      <a className="tm-link-inline" href={current.url} target="_blank" rel="noopener noreferrer">
        Open in Google Drive →
      </a>
    </section>
  );
}
