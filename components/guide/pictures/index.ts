// Written by the script that takes the pictures of the guide, not by hand
// (docs/project-context/FEATURES.md, "The User Guide").
import type { StaticImageData } from 'next/image';
import type { GuidePictureName } from '@/lib/guide-pictures';
import addingDark from './adding-dark.webp';
import addingLight from './adding-light.webp';
import addingNarrowDark from './adding-narrow-dark.webp';
import addingNarrowLight from './adding-narrow-light.webp';
import afterFilteredDark from './after-filtered-dark.webp';
import afterFilteredLight from './after-filtered-light.webp';
import afterWatchlistDark from './after-watchlist-dark.webp';
import afterWatchlistLight from './after-watchlist-light.webp';
import bar1Dark from './bar-1-dark.webp';
import bar1Light from './bar-1-light.webp';
import bar2Dark from './bar-2-dark.webp';
import bar2Light from './bar-2-light.webp';
import bar3Dark from './bar-3-dark.webp';
import bar3Light from './bar-3-light.webp';
import bar4Dark from './bar-4-dark.webp';
import bar4Light from './bar-4-light.webp';
import bar5Dark from './bar-5-dark.webp';
import bar5Light from './bar-5-light.webp';
import bar6Dark from './bar-6-dark.webp';
import bar6Light from './bar-6-light.webp';
import barPickDark from './bar-pick-dark.webp';
import barPickLight from './bar-pick-light.webp';
import detailsDark from './details-dark.webp';
import detailsLight from './details-light.webp';
import detailsNarrowDark from './details-narrow-dark.webp';
import detailsNarrowLight from './details-narrow-light.webp';
import filtersDark from './filters-dark.webp';
import filtersLight from './filters-light.webp';
import filtersNarrowDark from './filters-narrow-dark.webp';
import filtersNarrowLight from './filters-narrow-light.webp';
import framesDark from './frames-dark.webp';
import framesLight from './frames-light.webp';
import framesNarrowDark from './frames-narrow-dark.webp';
import framesNarrowLight from './frames-narrow-light.webp';
import franchiseDark from './franchise-dark.webp';
import franchiseLight from './franchise-light.webp';
import franchiseNarrowDark from './franchise-narrow-dark.webp';
import franchiseNarrowLight from './franchise-narrow-light.webp';
import peopleDark from './people-dark.webp';
import peopleLight from './people-light.webp';
import peopleNarrowDark from './people-narrow-dark.webp';
import peopleNarrowLight from './people-narrow-light.webp';
import pickDark from './pick-dark.webp';
import pickLight from './pick-light.webp';
import topModeDark from './top-mode-dark.webp';
import topModeLight from './top-mode-light.webp';
import topSizeDark from './top-size-dark.webp';
import topSizeLight from './top-size-light.webp';
import topSortDark from './top-sort-dark.webp';
import topSortLight from './top-sort-light.webp';
import topTypeDark from './top-type-dark.webp';
import topTypeLight from './top-type-light.webp';
import topWallDark from './top-wall-dark.webp';
import topWallLight from './top-wall-light.webp';
import topWallNarrowDark from './top-wall-narrow-dark.webp';
import topWallNarrowLight from './top-wall-narrow-light.webp';

export const GUIDE_PICTURE_FILES: Record<GuidePictureName, { dark: StaticImageData; light: StaticImageData }> = {
  'adding': { dark: addingDark, light: addingLight },
  'adding-narrow': { dark: addingNarrowDark, light: addingNarrowLight },
  'after-filtered': { dark: afterFilteredDark, light: afterFilteredLight },
  'after-watchlist': { dark: afterWatchlistDark, light: afterWatchlistLight },
  'bar-1': { dark: bar1Dark, light: bar1Light },
  'bar-2': { dark: bar2Dark, light: bar2Light },
  'bar-3': { dark: bar3Dark, light: bar3Light },
  'bar-4': { dark: bar4Dark, light: bar4Light },
  'bar-5': { dark: bar5Dark, light: bar5Light },
  'bar-6': { dark: bar6Dark, light: bar6Light },
  'bar-pick': { dark: barPickDark, light: barPickLight },
  'details': { dark: detailsDark, light: detailsLight },
  'details-narrow': { dark: detailsNarrowDark, light: detailsNarrowLight },
  'filters': { dark: filtersDark, light: filtersLight },
  'filters-narrow': { dark: filtersNarrowDark, light: filtersNarrowLight },
  'frames': { dark: framesDark, light: framesLight },
  'frames-narrow': { dark: framesNarrowDark, light: framesNarrowLight },
  'franchise': { dark: franchiseDark, light: franchiseLight },
  'franchise-narrow': { dark: franchiseNarrowDark, light: franchiseNarrowLight },
  'people': { dark: peopleDark, light: peopleLight },
  'people-narrow': { dark: peopleNarrowDark, light: peopleNarrowLight },
  'pick': { dark: pickDark, light: pickLight },
  'top-mode': { dark: topModeDark, light: topModeLight },
  'top-size': { dark: topSizeDark, light: topSizeLight },
  'top-sort': { dark: topSortDark, light: topSortLight },
  'top-type': { dark: topTypeDark, light: topTypeLight },
  'top-wall': { dark: topWallDark, light: topWallLight },
  'top-wall-narrow': { dark: topWallNarrowDark, light: topWallNarrowLight },
};
