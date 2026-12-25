'use client';

import { useEffectEvent, useLayoutEffect, useRef } from 'react';
import { buildPosterUrl } from '@/lib/tmdb-image';
import { lightUp, linesOf, type Animate } from '@/lib/title-light';
import type { MovieFromSearch } from '@/types/movie';
import '../styles/opening-shot.css';

// The entrance of a Random Pick. A frame of the picked title covers the details
// pane with the title in its middle, a light crosses the title, then the title
// goes to its place and the page comes up around it.
//
// It is played over the pane as it already stands in full, with `transform` and
// `opacity`, so nothing in the pane shifts or changes its size. The pane is found
// next to this element, and its parts by the marks `data-shot-*` of
// media-details.tsx. What the script adds goes into this element alone. In the
// pane it changes two things besides the animations: it scrolls the pane to its
// top, and clips the content (`overflow-y`) until the entrance is over.

// How long the shot waits, from the pick on, for the details and the picture.
// Then it goes on without them: the page must not stay covered because of a
// request that does not end.
const WAIT_LIMIT = 1200;
// From the beginning of the shot: the page begins to open; its title is in place.
const OPENS = 980;
const LANDS = OPENS + 580;

const EASE_OUT = 'cubic-bezier(.22,1,.36,1)';

interface OpeningShotProps {
  // The number of the pick: another one starts the shot over.
  pick: number;
  libraryId: string;
  // Null until they have arrived.
  details: MovieFromSearch | null;
  // At the end, at a click on the shot, and when it cannot be drawn. The caller
  // removes the element then.
  onComplete: () => void;
}

export function OpeningShot({ pick, libraryId, details, onComplete }: OpeningShotProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const pictureRef = useRef<HTMLDivElement>(null);
  // How much of the pane the shot before this one covered when it was cut short.
  const coveredRef = useRef(0);
  const currentDetails = useEffectEvent(() => details);
  const complete = useEffectEvent(onComplete);

  useLayoutEffect(() => {
    const stage = stageRef.current!;
    const frame = frameRef.current!;
    const picture = pictureRef.current!;
    const pane = stage.parentElement!;
    const deadline = performance.now() + WAIT_LIMIT;
    const animations: Animation[] = [];
    const leftovers: (() => void)[] = [];
    let isOver = false;

    const animate: Animate = (element, keyframes, options) => {
      const animation = element.animate(keyframes, { fill: 'both', easing: EASE_OUT, ...options });
      animations.push(animation);
      return animation;
    };

    // The user's own background of the title, else its backdrop; for a title that
    // has none, or whose background is off, the colours of the poster.
    async function showPicture(item: MovieFromSearch) {
      const backdrop = item.backdropHidden ? null : item.backdropPathOverride ?? item.backdropPath;
      const url = backdrop ? buildPosterUrl(backdrop, 'w1280') : buildPosterUrl(item.posterPath);
      if (url) {
        const image = new Image();
        image.src = url;
        // Fails for a file that cannot be had: the plain glow is shown instead.
        const isLoaded = await image.decode().then(() => true, () => false);
        if (isOver) return;
        if (isLoaded) {
          picture.style.backgroundImage = `url("${url}")`;
          picture.toggleAttribute('data-soft', !backdrop);
          leftovers.push(() => { picture.style.backgroundImage = ''; picture.removeAttribute('data-soft'); });
        }
      }
      animate(picture, [{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
      animate(picture, [{ transform: 'scale(1.09)' }, { transform: 'none' }], { duration: 1800, easing: 'cubic-bezier(.2,.6,.3,1)' });
    }

    async function play() {
      const [topBar, bottomBar] = stage.querySelectorAll('.opening-shot-bar');
      const covered = animate(frame, [{ opacity: coveredRef.current }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
      animate(topBar, [{ transform: 'translateY(-100%)' }, { transform: 'none' }], { duration: 420 });
      animate(bottomBar, [{ transform: 'translateY(100%)' }, { transform: 'none' }], { duration: 420 });

      // The pane keeps the old title until it has faded out.
      const findContent = () => pane.querySelector<HTMLElement>(`[data-shot-content="${libraryId}"]`);
      let isPictureAsked = false;
      let isPictureSettled = false;
      while (!(isPictureSettled && findContent()) && performance.now() < deadline) {
        const item = currentDetails();
        if (item && !isPictureAsked) {
          isPictureAsked = true;
          void showPicture(item).then(() => { isPictureSettled = true; });
        }
        await new Promise(requestAnimationFrame);
        if (isOver) return;
      }
      await covered.finished;
      const content = findContent();
      if (!content) return;

      open(content, topBar, bottomBar);
      await Promise.all(animations.map((animation) => animation.finished));
    }

    function open(content: HTMLElement, topBar: Element, bottomBar: Element) {
      content.parentElement!.scrollTop = 0;
      // A card that comes from below must not lengthen the scroll of the pane.
      content.style.overflowY = 'clip';
      leftovers.push(() => { content.style.overflowY = ''; });

      const header = [...content.querySelectorAll<HTMLElement>('[data-shot-header]')].find(isShown)!;
      const heading = header.querySelector('h2')!;
      const title = heading.parentElement!;
      flyTitle(title, heading);

      const fadeIn = (element: Element, delay: number, duration: number) =>
        animate(element, [{ opacity: 0 }, { opacity: 1 }], { delay, duration, easing: 'ease-out' });
      const moveIn = (element: Element, from: string, delay: number, duration: number) =>
        animate(element, [{ transform: from }, { transform: 'none' }], { delay, duration });

      const lift = { delay: OPENS, duration: 460, easing: 'cubic-bezier(.5,0,.3,1)', fill: 'forwards' } as const;
      animate(frame, [{ opacity: 1 }, { opacity: 0 }], { ...lift, duration: 640, easing: 'cubic-bezier(.4,0,.4,1)' });
      animate(topBar, [{ transform: 'none' }, { transform: 'translateY(-101%)' }], lift);
      animate(bottomBar, [{ transform: 'none' }, { transform: 'translateY(101%)' }], lift);
      // From here on a click is meant for the page.
      const uncover = setTimeout(() => { stage.style.pointerEvents = 'none'; }, OPENS + 120);
      leftovers.push(() => { clearTimeout(uncover); stage.style.pointerEvents = ''; });

      // What stands under the title waits until the title has passed over it.
      afterTitle(title, header).forEach((element, i) => fadeIn(element, LANDS - 160 + i * 50, 360));
      shownChildren(content.querySelector('[data-shot-info]')).forEach((card, i) => {
        fadeIn(card, OPENS + 330 + i * 55, 380);
        moveIn(card, 'translateY(26px)', OPENS + 330 + i * 55, 540);
      });
      const [poster, ...actions] = shownChildren(content.querySelector('[data-shot-poster]'));
      fadeIn(poster, OPENS + 100, 460);
      moveIn(poster, 'scale(.955)', OPENS + 100, 700);
      for (const element of actions) {
        fadeIn(element, OPENS + 260, 420);
        moveIn(element, 'translateY(14px)', OPENS + 260, 560);
      }
    }

    // The title of the shot is a copy of the title of the page, only larger: the
    // same lines. On its way it turns from white into the title of the page, which
    // takes its place at the end.
    function flyTitle(title: HTMLElement, heading: HTMLElement) {
      const lines = linesOf(heading);
      const at = title.getBoundingClientRect();
      const base = stage.getBoundingClientRect();
      const left = at.left - base.left;
      const top = at.top - base.top;
      const width = lines.x + lines.width;
      const height = lines.y + lines.height;
      const scale = Math.min(2, (base.width * 0.84) / width, (base.height * 0.44) / height);
      const centre = `translate(${base.width / 2 - left - (scale * width) / 2}px, ${base.height / 2 - top - (scale * height) / 2}px)`;

      const flying = title.cloneNode(true) as HTMLElement;
      flying.classList.add('opening-shot-title');
      Object.assign(flying.style, { left: `${left}px`, top: `${top}px`, width: `${at.width}px` });
      const themed = flying.querySelector('h2')!;
      const white = themed.cloneNode(true) as HTMLElement;
      white.classList.add('opening-shot-white');
      flying.append(white);
      stage.append(flying);
      leftovers.push(() => flying.remove());

      // Before the title is enlarged: the light is measured and drawn in the
      // title's own size and grows with it.
      lightUp(white, { delay: 260, duration: 700 }, animate);

      animate(flying, [{ transform: `${centre} scale(${scale})` }, { transform: 'none' }], {
        delay: OPENS, duration: LANDS - OPENS, easing: 'cubic-bezier(.6,0,.15,1)',
      });
      animate(flying, [
        { opacity: 0, transform: `${centre} scale(${scale * 1.05})` },
        { opacity: 1, transform: `${centre} scale(${scale})` },
      ], { delay: 60, duration: 460, fill: 'backwards' });
      animate(themed, [{ opacity: 0 }, { opacity: 1 }], { delay: OPENS + 150, duration: 160, easing: 'linear' });
      for (const copy of flying.querySelectorAll('.opening-shot-white')) {
        animate(copy, [{ opacity: 1 }, { opacity: 0 }], { delay: OPENS + 220, duration: 200, easing: 'linear', fill: 'forwards' });
      }
      animate(flying, [{ opacity: 0 }, { opacity: 0 }], { delay: LANDS, duration: 1, fill: 'forwards' });
      animate(title, [{ opacity: 0 }, { opacity: 0 }], { duration: LANDS, fill: 'none' });
    }

    const skip = () => { if (!isOver) complete(); };
    stage.addEventListener('click', skip);
    play().catch((error: unknown) => {
      // An animation that was cancelled below ends here too.
      if (!isOver) console.error('The opening shot could not be drawn:', error);
    }).finally(skip);

    return () => {
      isOver = true;
      coveredRef.current = Number(getComputedStyle(frame).opacity);
      stage.removeEventListener('click', skip);
      animations.forEach((animation) => animation.cancel());
      leftovers.forEach((remove) => remove());
    };
  }, [pick, libraryId]);

  return (
    <div ref={stageRef} className="opening-shot" aria-hidden="true">
      <div ref={frameRef} className="opening-shot-frame">
        <div ref={pictureRef} className="opening-shot-picture" />
        <div className="opening-shot-shade" />
      </div>
      <div className="opening-shot-bar top-0" />
      <div className="opening-shot-bar bottom-0" />
    </div>
  );
}

const isShown = (element: Element) => element.getClientRects().length > 0;
const shownChildren = (element: Element | null) => [...element?.children ?? []].filter(isShown);

// What follows the title in the header, from the nearest on.
function afterTitle(title: Element, header: Element): Element[] {
  const found: Element[] = [];
  for (let element = title; element !== header; element = element.parentElement!) {
    for (let next = element.nextElementSibling; next; next = next.nextElementSibling) found.push(next);
  }
  return found.filter(isShown);
}
