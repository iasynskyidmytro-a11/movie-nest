// The light that crosses a title and the star it leaves on the last letter of the
// top line, drawn with copies of the title laid over it. The copies are added
// beside the title and stay there: the caller removes them with their parent.

export type Animate = (element: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) => Animation;

const UNLIT = 0.38; // the strength of the letters the light has not reached
const SLANT = (14 * Math.PI) / 180; // from the vertical, the top ahead
const EDGE = 'var(--shot-light)';
const CORE = '#fff';
const EASE = [0.4, 0, 0.6, 1] as const;
const STAR = '<svg viewBox="0 0 100 100"><path d="M50 0C51.5 36 64 48.5 100 50 64 51.5 51.5 64 50 100 48.5 64 36 51.5 0 50 36 48.5 48.5 36 50 0Z"/></svg>';

// The lines of the title as the browser broke them, relative to the heading.
export function linesOf(heading: HTMLElement) {
  const box = heading.getBoundingClientRect();
  const lineHeight = parseFloat(getComputedStyle(heading).lineHeight);
  const range = document.createRange();
  range.selectNodeContents(heading);
  const rects = [...range.getClientRects()].filter((rect) => rect.width >= 1);
  const middles = rects.map((rect) => rect.top + rect.height / 2 - box.top);
  const x = Math.min(...rects.map((rect) => rect.left)) - box.left;
  const y = Math.min(...middles) - lineHeight / 2;
  return {
    x,
    y,
    width:  Math.max(...rects.map((rect) => rect.right)) - box.left - x,
    height: Math.max(...middles) + lineHeight / 2 - y,
    lineHeight,
  };
}

// One light over all the lines at once, from left to right. The title waits half
// dark, and what the light has passed stays lit.
export function lightUp(heading: HTMLElement, { delay, duration }: { delay: number; duration: number }, animate: Animate): void {
  const { x, y: top, width, height, lineHeight } = linesOf(heading);
  const em = parseFloat(getComputedStyle(heading).fontSize);
  const beam = Math.min(5 * em, Math.max(1.8 * em, width * 0.4));
  const way = width + beam;
  // A little lower than the lines, to take in the tails of g, p and y.
  const y = top + em * 0.1;
  const angle = `${90 + (SLANT * 180) / Math.PI}deg`;
  const timing = { delay, duration, easing: `cubic-bezier(${EASE.join()})` };

  // A strip that ends where the light is: opaque behind it, soft at its front.
  // Its colour stops are counted along the slanted line of the gradient.
  const lit = copyOf(heading);
  const stop = (at: number) =>
    `${(way * Math.cos(SLANT) + height * Math.sin(SLANT)) / 2 + (at - way / 2) * Math.cos(SLANT)}px`;
  lit.style.maskImage = `linear-gradient(${angle}, #000 ${stop(way - beam * 0.6)}, transparent ${stop(way)})`;
  lit.style.maskSize = `${way}px ${height + 1}px`;
  animate(lit, [{ maskPosition: `${x - way}px ${y}px` }, { maskPosition: `${x}px ${y}px` }], timing);
  const end = delay + duration;
  animate(heading, [{ opacity: UNLIT }, { opacity: UNLIT, offset: 1 - 160 / end }, { opacity: 1 }], {
    duration: end, easing: 'linear', fill: 'none',
  });

  const light = copyOf(heading);
  light.classList.replace('opening-shot-white', 'opening-shot-light');
  light.style.backgroundImage =
    `linear-gradient(${angle}, transparent, ${EDGE} 30%, ${CORE} 43%, ${CORE} 57%, ${EDGE} 70%, transparent)`;
  light.style.backgroundSize = `${beam}px ${height}px`;
  animate(light, [{ backgroundPosition: `${x - beam}px ${y}px` }, { backgroundPosition: `${x + width}px ${y}px` }], timing);

  const corner = cornerOfTopLine(heading);
  if (!corner) return;
  // The light is this far ahead in the top line.
  const ahead = (Math.tan(SLANT) * (height - lineHeight)) / 2;
  const share = Math.min(1, (corner.x - ahead - x + beam / 2) / way);
  const star = document.createElement('div');
  star.className = 'opening-shot-star';
  star.innerHTML = STAR;
  Object.assign(star.style, { left: `${corner.x}px`, top: `${corner.y}px`, fontSize: `${em}px` });
  heading.parentElement!.append(star);
  animate(star, [
    { opacity: 0, transform: 'scale(.15) rotate(-25deg)', easing: 'cubic-bezier(.2,.8,.3,1)' },
    { opacity: 1, transform: 'none', offset: 0.26, easing: 'cubic-bezier(.4,0,.6,1)' },
    { opacity: 0, transform: 'scale(.35) rotate(22deg)' },
  ], { delay: delay + duration * timeOf(share) - 60, duration: 430, easing: 'linear' });
}

function copyOf(heading: HTMLElement): HTMLElement {
  const copy = heading.cloneNode(true) as HTMLElement;
  heading.parentElement!.append(copy);
  return copy;
}

// When, from 0 to 1, the light has covered `share` of its way.
function timeOf(share: number): number {
  const [x1, y1, x2, y2] = EASE;
  const at = (a: number, b: number, t: number) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
  let from = 0;
  let to = 1;
  for (let i = 0; i < 20; i++) {
    const middle = (from + to) / 2;
    if (at(y1, y2, middle) < share) from = middle;
    else to = middle;
  }
  return at(x1, x2, from);
}

// The upper right corner of the last letter of the top line, as it is drawn: "e"
// is lower than "T".
function cornerOfTopLine(heading: HTMLElement): { x: number; y: number } | null {
  const text = heading.firstChild;
  if (!(text instanceof Text)) return null;
  const range = document.createRange();
  let last: { letter: string; rect: DOMRect } | null = null;
  let at = 0;
  for (const letter of text.data) {
    range.setStart(text, at);
    range.setEnd(text, at += letter.length);
    const rect = range.getBoundingClientRect();
    if (!letter.trim() || rect.width === 0) continue;
    if (last && rect.top > last.rect.top + last.rect.height / 2) break;
    last = { letter, rect };
  }
  const context = document.createElement('canvas').getContext('2d');
  if (!last || !context) return null;
  const box = heading.getBoundingClientRect();
  const { fontWeight, fontSize, fontFamily } = getComputedStyle(heading);
  context.font = `${fontWeight} ${fontSize} ${fontFamily}`;
  const drawn = context.measureText(last.letter);
  // Most letters are round or slanted there, so the point is a little inside.
  const inside = parseFloat(fontSize) * 0.06;
  return {
    x: last.rect.left - box.left + drawn.actualBoundingBoxRight - inside,
    y: last.rect.top - box.top + drawn.fontBoundingBoxAscent - drawn.actualBoundingBoxAscent + inside,
  };
}
