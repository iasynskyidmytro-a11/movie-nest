import { buildPosterUrl } from '@/lib/tmdb-image';

// The poster of the details pane: how wide its column is and which file it
// shows. One place for the pane (components/media-details.tsx) and its loading
// state (components/dashboard-skeleton.tsx), so the poster lands where the grey
// block was. Its height follows from the 2:3 frame.

// The DeepDive window: one width, `--poster-w` of app/globals.css - 420px, and
// 315px in windows up to 1080px tall.
export const POSTER_COLUMN_FIXED = 'w-[var(--poster-w)]';

// /nest, /wishlist and the Top 100: the same width, but at most 42% of the row it shares
// with the text, so a narrow pane takes from both; and more than 420px where
// the pane has room to spare. Then the smallest of three limits counts:
//   497px                  1.4 times the first area - the owner's choice by
//                          eye;
//   100% - 42rem           so that the text keeps 40rem, beside a 2rem gap;
//   var(--pane-h) - 47rem  so that a pane which has no scroll beside a poster of
//                          420px does not get one from a larger poster. It
//                          takes a pixel of width for each pixel of height:
//                          it gets higher itself, and the narrower text
//                          beside it gets longer.
// So it grows in a pane higher than 1172px, a window of about 1400px, and is
// at its largest, 497px, some 80px later; on screens up to 1080px tall it
// never grows. The 47rem is measured with titles of 2 to 104 characters and
// descriptions of up to 1000, in windows 1380 to 2160px tall. With it the larger
// poster alone brings a scroll, beside one row of frames, only under a
// description of more than 840 characters, or of 600 where every card is full as
// well (a dozen actors, seven companies, a tagline of two lines); with less than
// 47rem that begins sooner. Beside two rows: SECOND_ROW in backdrop-frames.tsx.
// Measure again after changing what stands above or under the poster, or in the
// cards.
// Below 640px of window the poster stands under the text (media-details.tsx).
export const POSTER_COLUMN =
  'w-[min(var(--poster-w),100%)] sm:w-[max(min(var(--poster-w),42%),min(497px,100%_-_42rem,var(--pane-h)_-_47rem))]';

// The same widths for the browser's choice of a file. `sizes` knows neither the
// row nor the variable, so they are counted from the window: 1294px is what
// stands beside the row plus 42rem, 61rem is 47rem plus the 14rem of
// `--pane-h`. A width that is a little off costs a heavier or a softer file, nothing
// else.
export const POSTER_SIZES_FIXED = '(max-height: 1080px) 315px, 420px';
export const POSTER_SIZES =
  '(max-height: 1080px) 315px, max(420px, min(497px, 100vw - 1294px, 100vh - 61rem))';

export function posterSrcSet(path: string): string {
  return `${buildPosterUrl(path, 'w500')} 500w, ${buildPosterUrl(path, 'w780')} 780w`;
}
