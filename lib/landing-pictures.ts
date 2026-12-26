import type { PosterSize } from '@/lib/tmdb-image';

// The pictures of the app on the landing page (components/landing/pictures)
// hold the interface alone. Where the app shows a poster or a frame they are
// see-through, and the real one is loaded from TMDB and lies below: images of
// TMDB may be shown, but not kept in this public repository.

/** Where a poster or a frame lies, in the pixels of its picture. */
export type PictureWindow = {
  of:        `movie:${number}` | `collection:${number}` | `person:${number}`;
  kind:      'poster' | 'backdrop';
  size:      PosterSize;
  left:      number;
  top:       number;
  width:     number;
  height:    number;
  position?: string;
  radius?:   number;
};

// In the order in which they lie one above the other.
export const NEST_WINDOWS: readonly PictureWindow[] = [
  { of: 'movie:157336', kind: 'backdrop', size: 'w1280', left: -2.8, top: -2, width: 2016.8, height: 1518.2, position: 'top' }, // Interstellar
  { of: 'movie:157336', kind: 'poster', size: 'w500', left: 1331.6, top: 163.8, width: 630, height: 945, radius: 27 }, // Interstellar
];

export const FRANCHISES_WINDOWS: readonly PictureWindow[] = [
  { of: 'collection:230', kind: 'backdrop', size: 'w1280', left: 19.2, top: 0, width: 1972.8, height: 472.6, position: '50% 15%' }, // The Godfather Collection
  { of: 'collection:230', kind: 'poster', size: 'w342', left: 59.6, top: 185.6, width: 236.2, height: 354.4, radius: 20.2 }, // The Godfather Collection
  { of: 'movie:238', kind: 'poster', size: 'w92', left: 265.6, top: 693.6, width: 67.6, height: 101.2, radius: 10 }, // The Godfather
  { of: 'movie:240', kind: 'poster', size: 'w92', left: 265.6, top: 827.2, width: 67.6, height: 101.2, radius: 10 }, // The Godfather Part II
  { of: 'movie:242', kind: 'poster', size: 'w92', left: 265.6, top: 960.8, width: 67.6, height: 101.2, radius: 10 }, // The Godfather Part III
];

export const PEOPLE_WINDOWS: readonly PictureWindow[] = [
  { of: 'person:380', kind: 'poster', size: 'w500', left: 43, top: 234.5, width: 472.5, height: 708.8, radius: 20.3 }, // Robert De Niro
  { of: 'movie:475557', kind: 'poster', size: 'w185', left: 1599, top: 288.5, width: 200, height: 300, radius: 13.5 }, // Joker
  { of: 'movie:240', kind: 'poster', size: 'w185', left: 1819.3, top: 288.5, width: 200, height: 300, radius: 13.5 }, // The Godfather Part II
  { of: 'movie:769', kind: 'poster', size: 'w185', left: 2039.5, top: 288.5, width: 200, height: 300, radius: 13.5 }, // Goodfellas
  { of: 'movie:103', kind: 'poster', size: 'w185', left: 1599, top: 608.8, width: 200, height: 300, radius: 13.5 }, // Taxi Driver
  { of: 'movie:949', kind: 'poster', size: 'w185', left: 1819.3, top: 608.8, width: 200, height: 300, radius: 13.5 }, // Heat
  { of: 'movie:82693', kind: 'poster', size: 'w185', left: 2039.5, top: 608.8, width: 200, height: 300, radius: 13.5 }, // Silver Linings Playbook
  { of: 'movie:311', kind: 'poster', size: 'w185', left: 1599, top: 929, width: 200, height: 300, radius: 13.5 }, // Once Upon a Time in America
  { of: 'movie:51876', kind: 'poster', size: 'w185', left: 1819.3, top: 929, width: 200, height: 300, radius: 13.5 }, // Limitless
  { of: 'movie:524', kind: 'poster', size: 'w185', left: 2039.5, top: 929, width: 200, height: 300, radius: 13.5 }, // Casino
  { of: 'movie:398978', kind: 'poster', size: 'w185', left: 1599, top: 1249.3, width: 200, height: 300, radius: 13.5 }, // The Irishman
  { of: 'movie:117', kind: 'poster', size: 'w185', left: 1819.3, top: 1249.3, width: 200, height: 300, radius: 13.5 }, // The Untouchables
  { of: 'movie:184', kind: 'poster', size: 'w185', left: 2039.5, top: 1249.3, width: 200, height: 300, radius: 13.5 }, // Jackie Brown
];

export const TOP_WINDOWS: readonly PictureWindow[] = [
  { of: 'movie:299534', kind: 'backdrop', size: 'w780', left: 3, top: 95.2, width: 1435.8, height: 870, position: '50% 25%', radius: 20.2 }, // Avengers: Endgame
  { of: 'movie:19995', kind: 'poster', size: 'w342', left: 1459.2, top: 95.2, width: 707.8, height: 870, position: '50% 0%', radius: 20.2 }, // Avatar
  { of: 'movie:969681', kind: 'backdrop', size: 'w780', left: 2187.2, top: 95.2, width: 707.8, height: 424.8, position: '50% 25%', radius: 20.2 }, // Spider-Man: Brand New Day
  { of: 'movie:76600', kind: 'backdrop', size: 'w780', left: 2187.2, top: 540.4, width: 707.8, height: 424.8, position: '50% 25%', radius: 20.2 }, // Avatar: The Way of Water
  { of: 'movie:980477', kind: 'poster', size: 'w342', left: 3, top: 985.6, width: 465.2, height: 644.2, position: '50% 0%', radius: 20.2 }, // Ne Zha 2
  { of: 'movie:597', kind: 'poster', size: 'w342', left: 488.4, top: 985.6, width: 465.2, height: 644.2, position: '50% 0%', radius: 20.2 }, // Titanic
  { of: 'movie:140607', kind: 'poster', size: 'w342', left: 973.8, top: 985.6, width: 465.2, height: 644.2, position: '50% 0%', radius: 20.2 }, // Star Wars: The Force Awakens
  { of: 'movie:299536', kind: 'poster', size: 'w342', left: 1459.2, top: 985.6, width: 465.2, height: 644.2, position: '50% 0%', radius: 20.2 }, // Avengers: Infinity War
  { of: 'movie:634649', kind: 'poster', size: 'w342', left: 1944.6, top: 985.6, width: 465.2, height: 644.2, position: '50% 0%', radius: 20.2 }, // Spider-Man: No Way Home
  { of: 'movie:1084242', kind: 'poster', size: 'w342', left: 2429.8, top: 985.6, width: 465.2, height: 644.2, position: '50% 0%', radius: 20.2 }, // Zootopia 2
];
