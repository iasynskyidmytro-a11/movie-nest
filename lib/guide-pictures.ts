// Written by the script that takes the pictures of the guide, not by hand
// (docs/project-context/FEATURES.md, "The User Guide").
import type { PictureWindow } from '@/lib/landing-pictures';

/** As on the home page, and of a series too. */
export interface GuidePictureWindow extends Omit<PictureWindow, 'of'> {
  of: `${'movie' | 'tv' | 'collection'}:${number}`;
}

/** All in the pixels of the app, where its text has 16px. */
export interface GuidePicturePlaces {
  width:   number;
  height:  number;
  /** Where the images of TMDB show, in the order in which they lie one above the other. */
  windows: readonly GuidePictureWindow[];
  /** The numbers that the text explains. */
  marks:   readonly { number: number; left: number; top: number }[];
}

export const GUIDE_PICTURES = {
  'adding': {
    width: 735, height: 269.6,
    windows: [
      { of: 'movie:571', kind: 'poster', size: 'w342', left: 13, top: 8, width: 169.8, height: 253.6, radius: 13 },
      { of: 'movie:539', kind: 'poster', size: 'w342', left: 192.8, top: 8, width: 169.8, height: 253.6, radius: 13 },
      { of: 'movie:213', kind: 'poster', size: 'w342', left: 372.5, top: 8, width: 169.8, height: 253.6, radius: 13 },
      { of: 'movie:426', kind: 'poster', size: 'w342', left: 552.3, top: 8, width: 169.8, height: 253.6, radius: 13 },
    ],
    marks: [],
  },
  'adding-narrow': {
    width: 181.8, height: 265.6,
    windows: [
      { of: 'movie:539', kind: 'poster', size: 'w342', left: 6, top: 6, width: 169.8, height: 253.6, radius: 13 },
    ],
    marks: [],
  },
  'after-filtered': {
    width: 386.8, height: 52,
    windows: [
      { of: 'tv:94605', kind: 'backdrop', size: 'w1280', left: -540.6, top: -764.2, width: 950.4, height: 950, position: '50% 0%' },
    ],
    marks: [],
  },
  'after-watchlist': {
    width: 386.8, height: 52,
    windows: [
      { of: 'movie:155', kind: 'backdrop', size: 'w1280', left: -540.6, top: -764.2, width: 950.4, height: 950, position: '50% 0%' },
    ],
    marks: [],
  },
  'bar-1': {
    width: 176, height: 40,
    windows: [],
    marks: [{ number: 1, left: 3, top: 3 }],
  },
  'bar-2': {
    width: 176, height: 40,
    windows: [],
    marks: [],
  },
  'bar-3': {
    width: 176, height: 40,
    windows: [],
    marks: [],
  },
  'bar-4': {
    width: 176, height: 40,
    windows: [],
    marks: [],
  },
  'bar-5': {
    width: 176, height: 40,
    windows: [],
    marks: [],
  },
  'bar-6': {
    width: 176, height: 40,
    windows: [],
    marks: [],
  },
  'bar-pick': {
    width: 355, height: 40,
    windows: [],
    marks: [{ number: 2, left: 41.3, top: 1 }, { number: 3, left: 354, top: -1 }],
  },
  'details': {
    width: 950.4, height: 882.3,
    windows: [
      { of: 'movie:155', kind: 'backdrop', size: 'w1280', left: 0, top: 0, width: 950.4, height: 950, position: '50% 0%' },
      { of: 'movie:155', kind: 'poster', size: 'w500', left: 545.6, top: 191, width: 376.8, height: 564.2, radius: 17 },
    ],
    marks: [],
  },
  'details-narrow': {
    width: 532.6, height: 665,
    windows: [
      { of: 'movie:155', kind: 'backdrop', size: 'w1280', left: 0, top: 0, width: 950.4, height: 950, position: '50% 0%' },
    ],
    marks: [],
  },
  'filters': {
    width: 1124, height: 342,
    windows: [
      { of: 'tv:1396', kind: 'backdrop', size: 'w1280', left: 545, top: 66, width: 1325, height: 998, position: '50% 0%' },
    ],
    marks: [],
  },
  'filters-narrow': {
    width: 184, height: 268,
    windows: [],
    marks: [],
  },
  'frames': {
    width: 950.4, height: 400,
    windows: [
      { of: 'movie:129', kind: 'backdrop', size: 'w1280', left: 0, top: 0, width: 950.4, height: 950, position: '50% 0%' },
      { of: 'movie:129', kind: 'poster', size: 'w500', left: 545.6, top: 191, width: 376.8, height: 564.2, radius: 17 },
    ],
    marks: [{ number: 1, left: 754.4, top: 70 }, { number: 2, left: 874.4, top: 70 }, { number: 3, left: 904.4, top: 70 }],
  },
  'frames-narrow': {
    width: 309, height: 80,
    windows: [
      { of: 'movie:129', kind: 'backdrop', size: 'w1280', left: -626.4, top: -7, width: 950.4, height: 950, position: '50% 0%' },
    ],
    marks: [{ number: 1, left: 128, top: 63 }, { number: 2, left: 248, top: 63 }, { number: 3, left: 278, top: 63 }],
  },
  'franchise': {
    width: 950.4, height: 665,
    windows: [
      { of: 'collection:230', kind: 'backdrop', size: 'w1280', left: 11, top: 1, width: 928.4, height: 280, position: '50% 15%' },
      { of: 'collection:230', kind: 'poster', size: 'w185', left: 34, top: 110, width: 142, height: 212, radius: 13 },
      { of: 'movie:238', kind: 'poster', size: 'w92', left: 156, top: 411, width: 42, height: 62, radius: 6 },
      { of: 'movie:240', kind: 'poster', size: 'w92', left: 156, top: 490, width: 42, height: 62, radius: 6 },
      { of: 'movie:242', kind: 'poster', size: 'w92', left: 156, top: 569, width: 42, height: 62, radius: 6 },
    ],
    marks: [],
  },
  'franchise-narrow': {
    width: 568, height: 685,
    windows: [
      { of: 'collection:230', kind: 'backdrop', size: 'w780', left: 11, top: 1, width: 546, height: 280, position: '50% 15%' },
      { of: 'collection:230', kind: 'poster', size: 'w185', left: 34, top: 110, width: 142, height: 212, radius: 13 },
      { of: 'movie:238', kind: 'poster', size: 'w92', left: 156, top: 439, width: 42, height: 62, radius: 6 },
      { of: 'movie:240', kind: 'poster', size: 'w92', left: 156, top: 518, width: 42, height: 62, radius: 6 },
      { of: 'movie:242', kind: 'poster', size: 'w92', left: 156, top: 597, width: 42, height: 62, radius: 6 },
    ],
    marks: [],
  },
  'people': {
    width: 755, height: 493.6,
    windows: [
      { of: 'movie:539', kind: 'poster', size: 'w342', left: 23, top: 233, width: 169.8, height: 253.6, radius: 13 },
      { of: 'movie:567', kind: 'poster', size: 'w342', left: 202.8, top: 233, width: 169.8, height: 253.6, radius: 13 },
      { of: 'movie:426', kind: 'poster', size: 'w342', left: 382.5, top: 233, width: 169.8, height: 253.6, radius: 13 },
      { of: 'movie:213', kind: 'poster', size: 'w342', left: 562.3, top: 233, width: 169.8, height: 253.6, radius: 13 },
    ],
    marks: [],
  },
  'people-narrow': {
    width: 387.5, height: 365.6,
    windows: [
      { of: 'movie:539', kind: 'poster', size: 'w342', left: 23, top: 105, width: 169.8, height: 253.6, radius: 13 },
      { of: 'movie:567', kind: 'poster', size: 'w342', left: 202.8, top: 105, width: 169.8, height: 253.6, radius: 13 },
      { of: 'movie:426', kind: 'poster', size: 'w342', left: 382.5, top: 105, width: 169.8, height: 253.6, radius: 13 },
    ],
    marks: [],
  },
  'pick': {
    width: 974.4, height: 330,
    windows: [
      { of: 'tv:94605', kind: 'backdrop', size: 'w1280', left: 10, top: 114, width: 950.4, height: 950, position: '50% 0%' },
      { of: 'tv:94605', kind: 'poster', size: 'w500', left: 555.6, top: 305, width: 376.8, height: 564.2, radius: 17 },
    ],
    marks: [{ number: 1, left: 138.4, top: 16 }, { number: 2, left: 646.7, top: 39 }, { number: 3, left: 959.4, top: 37 }],
  },
  'top-mode': {
    width: 215.4, height: 48,
    windows: [],
    marks: [],
  },
  'top-size': {
    width: 225.4, height: 48,
    windows: [],
    marks: [],
  },
  'top-sort': {
    width: 309.5, height: 48,
    windows: [],
    marks: [],
  },
  'top-type': {
    width: 219.7, height: 48,
    windows: [],
    marks: [],
  },
  'top-wall': {
    width: 1017.7, height: 555.8,
    windows: [
      { of: 'movie:299534', kind: 'backdrop', size: 'w1280', left: -1, top: -1, width: 676.5, height: 557.8, position: '50% 25%', radius: 13 },
      { of: 'movie:19995', kind: 'poster', size: 'w500', left: 685.5, top: -1, width: 333.3, height: 557.8, position: '50% 0%', radius: 13 },
    ],
    marks: [],
  },
  'top-wall-narrow': {
    width: 331.3, height: 555.8,
    windows: [
      { of: 'movie:19995', kind: 'poster', size: 'w500', left: -1, top: -1, width: 333.3, height: 557.8, position: '50% 0%', radius: 13 },
    ],
    marks: [],
  },
} satisfies Record<string, GuidePicturePlaces>;

export type GuidePictureName = keyof typeof GUIDE_PICTURES;
