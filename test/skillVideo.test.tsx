import React, { act } from 'react';
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { SkillVideo } from '@/src/components/SkillVideo';

// React 19's act() checks this flag; without it, act() logs a warning.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

const DRIVE = 'https://drive.google.com/file/d/ABC123/view?usp=sharing';

function mockVideos(videos: string[]) {
  globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ videos }) })) as unknown as typeof fetch;
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

async function render(slug = 'ocho-adelante') {
  await act(async () => {
    root.render(<SkillVideo slug={slug} />);
  });
  await act(async () => { await flush(); });
}

const iframes = () => container.querySelectorAll('iframe');
const poster = () => container.querySelector<HTMLButtonElement>('.tm-vidposter');

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  try { localStorage.clear(); } catch { /* ignore */ }
});

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  vi.restoreAllMocks();
});

describe('SkillVideo — loads on demand', () => {
  test('renders nothing at all when the viewer is not entitled to a video', async () => {
    mockVideos([]);
    await render();
    // No heading, no player, no trace that a video exists for this skill.
    expect(container.textContent).toBe('');
  });

  test('mounts NO Drive iframe before the viewer asks', async () => {
    mockVideos([DRIVE]);
    await render();
    // The whole point: the Google player is expensive and must not load on a page
    // someone is only reading. loading="lazy" defers fetching, not mounting.
    expect(iframes()).toHaveLength(0);
    expect(poster()).not.toBeNull();
  });

  test('mounts the iframe only after the poster is clicked', async () => {
    mockVideos([DRIVE]);
    await render();
    await act(async () => { poster()!.click(); await flush(); });
    expect(iframes()).toHaveLength(1);
    // Converted to Drive's embeddable /preview form, not the raw share URL.
    expect(iframes()[0].getAttribute('src')).toBe('https://drive.google.com/file/d/ABC123/preview');
  });

  test('navigating to another skill closes the player again', async () => {
    mockVideos([DRIVE]);
    await render('ocho-adelante');
    await act(async () => { poster()!.click(); await flush(); });
    expect(iframes()).toHaveLength(1);

    // Re-render for a different slug: a second Drive player must not silently mount.
    await act(async () => { root.render(<SkillVideo slug="sacada" />); });
    await act(async () => { await flush(); });
    expect(iframes()).toHaveLength(0);
  });
});

describe('SkillVideo — shape control', () => {
  test('the shape control only appears once the player is open', async () => {
    mockVideos([DRIVE]);
    await render();
    // Nothing to reshape while the poster is still showing.
    expect(container.querySelector('.tm-vidfit')).toBeNull();
    await act(async () => { poster()!.click(); await flush(); });
    expect(container.querySelector('.tm-vidfit')).not.toBeNull();
  });

  test('choosing Tall reshapes the box and is remembered', async () => {
    mockVideos([DRIVE]);
    await render();
    await act(async () => { poster()!.click(); await flush(); });

    const box = () => container.querySelector('.tm-skvideo')!;
    expect(box().className).not.toContain('tall');

    const tall = [...container.querySelectorAll<HTMLButtonElement>('.tm-vidfit-btn')]
      .find((b) => b.textContent?.trim() === 'Tall')!;
    await act(async () => { tall.click(); });

    expect(box().className).toContain('tall');
    expect(tall.getAttribute('aria-pressed')).toBe('true');
    // Remembered, so a viewer who shoots vertical does not re-pick on every skill.
    expect(localStorage.getItem('tsm-video-fit')).toBe('tall');
  });

  test('a remembered Tall choice is applied on the next skill page', async () => {
    localStorage.setItem('tsm-video-fit', 'tall');
    mockVideos([DRIVE]);
    await render();
    await act(async () => { poster()!.click(); await flush(); });
    expect(container.querySelector('.tm-skvideo')!.className).toContain('tall');
  });
});

describe('SkillVideo — authored ratio', () => {
  const TALL = { url: DRIVE, ratio: '9/16' };

  test('an authored ratio sets the box and REPLACES the manual control', async () => {
    // When the app knows the shape there is nothing left for the viewer to guess,
    // so the toggle disappears rather than offering a redundant choice.
    mockVideos([TALL] as unknown as string[]);
    await render();
    await act(async () => { poster()!.click(); await flush(); });
    const box = container.querySelector<HTMLElement>('.tm-skvideo')!;
    expect(box.style.getPropertyValue('--tm-vid-ratio')).toBe('9/16');
    expect(container.querySelector('.tm-vidfit')).toBeNull();
  });

  test('an authored ratio overrides a remembered Tall/Wide preference', async () => {
    localStorage.setItem('tsm-video-fit', 'tall');
    mockVideos([{ url: DRIVE, ratio: '4/3' }] as unknown as string[]);
    await render();
    await act(async () => { poster()!.click(); await flush(); });
    const box = container.querySelector<HTMLElement>('.tm-skvideo')!;
    expect(box.style.getPropertyValue('--tm-vid-ratio')).toBe('4/3');
    // The remembered preference must not also apply the .tall class on top.
    expect(box.className).not.toContain('tall');
  });

  test('a clip with no authored ratio still gets the viewer toggle', async () => {
    mockVideos([DRIVE]);
    await render();
    await act(async () => { poster()!.click(); await flush(); });
    expect(container.querySelector('.tm-vidfit')).not.toBeNull();
    expect(container.querySelector<HTMLElement>('.tm-skvideo')!.style.getPropertyValue('--tm-vid-ratio')).toBe('');
  });
});

describe('SkillVideo — multi-part playlist', () => {
  const THREE = [DRIVE, 'https://drive.google.com/file/d/DEF456/view', 'https://drive.google.com/file/d/GHI789/view'];

  test('switching part while closed does not force the player open', async () => {
    mockVideos(THREE);
    await render();
    const parts = container.querySelectorAll<HTMLButtonElement>('.tm-vidpart');
    expect(parts).toHaveLength(3);
    await act(async () => { parts[2].click(); });
    // Picking which take to start with is not the same as asking to load it.
    expect(iframes()).toHaveLength(0);
    expect(poster()!.textContent).toContain('part 3 of 3');
  });

  test('switching part while open swaps the iframe source', async () => {
    mockVideos(THREE);
    await render();
    await act(async () => { poster()!.click(); await flush(); });
    expect(iframes()[0].getAttribute('src')).toContain('ABC123');

    const parts = container.querySelectorAll<HTMLButtonElement>('.tm-vidpart');
    await act(async () => { parts[1].click(); });
    expect(iframes()).toHaveLength(1);
    expect(iframes()[0].getAttribute('src')).toContain('DEF456');
  });
});
