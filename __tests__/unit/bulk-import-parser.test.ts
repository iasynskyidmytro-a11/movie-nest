import { describe, it, expect } from 'vitest';
import {
  parseFilename,
  groupIntoImportItems,
  analyzeDirectory,
  isEpisodeLikeFilename,
  type FileEntry,
} from '@/lib/bulk-import-parser';

describe('parseFilename — single year, trailing', () => {
  it('underscore separators', () => {
    expect(parseFilename('the_dark_knight_2008.mkv')).toEqual({
      title: 'The Dark Knight',
      year: 2008,
      confidence: 'high',
    });
  });

  it('dot separators with quality tags', () => {
    expect(parseFilename('Inception.2010.1080p.BluRay.x264-RARBG.mp4')).toEqual({
      title: 'Inception',
      year: 2010,
      confidence: 'high',
    });
  });

  it('parenthesized year', () => {
    expect(parseFilename('The Matrix (1999).mkv')).toEqual({
      title: 'The Matrix',
      year: 1999,
      confidence: 'high',
    });
  });

  it('bracketed year', () => {
    expect(parseFilename('Pulp Fiction [1994].mp4')).toEqual({
      title: 'Pulp Fiction',
      year: 1994,
      confidence: 'high',
    });
  });

  it('plain space separator', () => {
    expect(parseFilename('Memento 2000.avi')).toEqual({
      title: 'Memento',
      year: 2000,
      confidence: 'high',
    });
  });

  it('mixed separators and full release-group salad', () => {
    expect(
      parseFilename('Mad.Max.Fury.Road.2015.2160p.UHD.BluRay.x265.HDR-RARBG.mkv'),
    ).toEqual({
      title: 'Mad Max Fury Road',
      year: 2015,
      confidence: 'high',
    });
  });
});

describe('parseFilename — multi-year ambiguity', () => {
  // The user's reported case: two trailing years, no middle year. Convention
  // is to pick the earlier as release and drop the later from title.
  it('the_primal_vision_1990_2001 (the user-reported case)', () => {
    expect(parseFilename('the_primal_vision_1990_2001')).toEqual({
      title: 'The Primal Vision',
      year: 1990,
      confidence: 'medium',
    });
  });

  it('two trailing years with extension', () => {
    expect(parseFilename('show_name_1985_1991.mkv')).toEqual({
      title: 'Show Name',
      year: 1985,
      confidence: 'medium',
    });
  });

  it('three trailing years — picks earliest, medium confidence', () => {
    expect(parseFilename('thing 1990 1995 2000.mp4')).toEqual({
      title: 'Thing',
      year: 1990,
      confidence: 'medium',
    });
  });

  // Two trailing in-range years (the common ambiguous shape, similar to
  // the_primal_vision case above). Picks earliest as release, drops the
  // later from title, marks medium so the user reviews. Reasoning: original
  // release year is more often what TMDB indexes; later year is usually
  // re-release / restoration / DVD-press / encoder year that the user
  // doesn't want as the canonical record.
  it('two trailing in-range years collapses to earliest', () => {
    expect(parseFilename('Some Doc 1985 (2010).mp4')).toEqual({
      title: 'Some Doc',
      year: 1985,
      confidence: 'medium',
    });
  });

  it('out-of-range year stays in title (Blade Runner 2049 case)', () => {
    // 2049 is past YEAR_MAX (currentYear + 1), so it's not a year candidate
    // and naturally stays in the title. The trailing 2017 is the release.
    expect(parseFilename('Blade.Runner.2049.2017.1080p.mkv')).toEqual({
      title: 'Blade Runner 2049',
      year: 2017,
      confidence: 'high',
    });
  });
});

describe('parseFilename — single in-range year with trailing noise', () => {
  // Real-world filenames the parser failed on in early dogfood. The year is a
  // strong signal even when it sits in the middle of the name, surrounded by
  // release tags we can't strip; convention is to take the prefix as title,
  // the year as release, and mark medium so the UI flags it.
  it('Coyote Ugly 2000 Web Dlrip 265 (real failure case)', () => {
    expect(parseFilename('Coyote Ugly 2000 Web Dlrip 265')).toEqual({
      title: 'Coyote Ugly',
      year: 2000,
      confidence: 'medium',
    });
  });

  it('Coyote Ugly 2000 Web Dlrip', () => {
    // Same name without the trailing "265" — trailing tags fully stripped
    // by the tech-tag pass once `dlrip` is in the list, so this lands as
    // high confidence.
    expect(parseFilename('Coyote.Ugly.2000.Web-DLRip.mkv')).toEqual({
      title: 'Coyote Ugly',
      year: 2000,
      confidence: 'high',
    });
  });

  it('Bloodsport 1988 with AI upscale + custom-encoder gibberish', () => {
    expect(
      parseFilename('Bloodsport 1988 Bd Ai Upscale 3840x2160 Alq 11 Final'),
    ).toEqual({
      title: 'Bloodsport',
      year: 1988,
      confidence: 'medium',
    });
  });
});

describe('parseFilename — degenerate inputs', () => {
  it('no year at all → low confidence, year null', () => {
    const r = parseFilename('Some Movie Without Year.mkv');
    expect(r.year).toBeNull();
    expect(r.confidence).toBe('low');
    expect(r.title).toBe('Some Movie Without Year');
  });

  it('year out of range is ignored (treated as no year)', () => {
    // 1700 is below YEAR_MIN (1888).
    const r = parseFilename('Old Tale 1700.mkv');
    expect(r.year).toBeNull();
    expect(r.confidence).toBe('low');
  });

  it('only a year and tech tags collapses but does not crash', () => {
    const r = parseFilename('2010.1080p.x265.mkv');
    expect(r.year).toBe(2010);
    // Title is empty after stripping; parser falls back to the original stem.
    expect(r.title.length).toBeGreaterThan(0);
  });

  it('empty stem (only extension) returns sane result', () => {
    const r = parseFilename('.mkv');
    expect(r.year).toBeNull();
    expect(r.confidence).toBe('low');
  });
});

describe('parseFilename — title casing', () => {
  it('keeps small words lowercase in middle', () => {
    expect(parseFilename('the_lord_of_the_rings_2001.mkv').title).toBe(
      'The Lord of the Rings',
    );
  });

  it('preserves digit-bearing tokens verbatim', () => {
    // "300" is a movie title; the stem-as-token preserves digits.
    expect(parseFilename('300.2006.mkv').title).toBe('300');
  });

  it('first and last word always capitalized even if small', () => {
    expect(parseFilename('a_word_a_2000.mkv').title).toBe('A Word A');
  });
});

describe('parseFilename — release-group / tech-tag stripping', () => {
  it('strips bracketed release groups but keeps year-bearing brackets', () => {
    expect(parseFilename('Movie.2020.1080p.BluRay-[YIFY].mkv').year).toBe(2020);
    expect(parseFilename('Movie.2020.1080p.BluRay-[YIFY].mkv').title).toBe('Movie');
  });

  it('handles HEVC / x265 / web-dl tags', () => {
    expect(
      parseFilename('Dune.2021.WEB-DL.2160p.HEVC.x265.10bit.HDR.mkv'),
    ).toEqual({
      title: 'Dune',
      year: 2021,
      confidence: 'high',
    });
  });
});

describe('groupIntoImportItems — movie classification', () => {
  it('handles flat folder of movies', () => {
    const entries: FileEntry[] = [
      { relativePath: 'Films/The Dark Knight (2008).mkv' },
      { relativePath: 'Films/Inception 2010.mp4' },
      { relativePath: 'Films/Memento.2000.mkv' },
    ];
    const items = groupIntoImportItems(entries);
    expect(items).toHaveLength(3);
    expect(items.every((i) => i.mediaType === 'movie')).toBe(true);
    expect(items.map((i) => i.title).sort()).toEqual([
      'Inception',
      'Memento',
      'The Dark Knight',
    ]);
  });

  it('does NOT promote the parent folder name to a candidate (non-disc)', () => {
    // Folder-name fallback is reserved for BDMV/VIDEO_TS structures only.
    // For a generic-stemmed file inside a title-bearing folder, the file's
    // own name is the parsing source — so the result is "Movie" / "Video"
    // (year=null), NOT "The Dark Knight" / "Inception". The
    // analyzeDirectory variant filters these into the skipped bucket; the
    // legacy groupIntoImportItems variant retains them as low-confidence
    // year=null rows. Either way the folder name never leaks in.
    const entries: FileEntry[] = [
      { relativePath: 'Films/The Dark Knight (2008)/movie.mkv' },
      { relativePath: 'Films/Inception (2010)/video.mp4' },
    ];
    const items = groupIntoImportItems(entries);
    expect(items.every((i) => i.year === null)).toBe(true);
    expect(items.some((i) => i.title === 'The Dark Knight')).toBe(false);
    expect(items.some((i) => i.title === 'Inception')).toBe(false);
  });

  it('episode-shaped filenames are treated as plain movies (no episode rollup)', () => {
    // Movie-only contract: `S01E01.mkv` is not special. It parses as a
    // regular video file with no year and a low-confidence title; series
    // consolidation no longer happens.
    const entries: FileEntry[] = [
      { relativePath: 'Library/Some Show/Season 1/S01E01.mkv' },
      { relativePath: 'Library/Some Show/Season 1/S01E02.mkv' },
    ];
    const items = groupIntoImportItems(entries);
    expect(items.every((i) => i.mediaType === 'movie')).toBe(true);
    // No item is mediaType 'tv' — sanity check on the contract.
    expect(items.some((i) => (i as { mediaType: string }).mediaType === 'tv')).toBe(false);
  });
});

describe('groupIntoImportItems — filtering', () => {
  it('skips non-video files', () => {
    const entries: FileEntry[] = [
      { relativePath: 'Films/Inception (2010).mkv' },
      { relativePath: 'Films/Inception (2010).srt' },
      { relativePath: 'Films/Inception (2010).nfo' },
      { relativePath: 'Films/Inception (2010).jpg' },
    ];
    const items = groupIntoImportItems(entries);
    expect(items).toHaveLength(1);
  });

  it('skips hidden files', () => {
    const entries: FileEntry[] = [
      { relativePath: 'Films/Inception (2010).mkv' },
      { relativePath: 'Films/.DS_Store' },
      { relativePath: 'Films/.hidden.mkv' },
    ];
    const items = groupIntoImportItems(entries);
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe('Inception');
  });

  it('ignores OS junk files alongside real entries', () => {
    const entries: FileEntry[] = [
      { relativePath: 'Films/Inception (2010).mkv' },
      { relativePath: 'Films/Thumbs.db' },
      { relativePath: 'Films/desktop.ini' },
    ];
    const items = groupIntoImportItems(entries);
    expect(items).toHaveLength(1);
  });
});

describe('groupIntoImportItems — dedup', () => {
  it('removes duplicate movies on (title, year)', () => {
    // Two filename shapes for the same movie — both parse to (Inception,
    // 2010) — dedup collapses to one row.
    const entries: FileEntry[] = [
      { relativePath: 'Films/Inception (2010).mkv' },
      { relativePath: 'Films/Inception.2010.1080p.mkv' },
    ];
    const items = groupIntoImportItems(entries);
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe('Inception');
    expect(items[0].year).toBe(2010);
    expect(items[0].mediaType).toBe('movie');
  });

  it('does not duplicate the disc-backup row against its mkv remux', () => {
    // Two entries point at the same movie via different shapes — `.mkv`
    // remux next to a Blu-ray BDMV directory. Dedup collapses them on
    // `(title, year, mediaType)`. The mkv parses to (Inception, 2010);
    // the disc-root parses the same. Result: one row, highest-confidence
    // wins.
    const entries: FileEntry[] = [
      { relativePath: 'Films/Inception (2010).mkv' },
      { relativePath: 'Films/Inception (2010)/BDMV/STREAM/00000.m2ts' },
    ];
    const items = groupIntoImportItems(entries);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      title: 'Inception',
      year: 2010,
      mediaType: 'movie',
    });
  });

  it('does not collapse same-title-different-year entries', () => {
    // Two different remakes of the same movie — must stay distinct.
    const entries: FileEntry[] = [
      { relativePath: 'Films/The Thing (1982).mkv' },
      { relativePath: 'Films/The Thing (2011).mkv' },
    ];
    const items = groupIntoImportItems(entries);
    expect(items).toHaveLength(2);
  });
});

describe('analyzeDirectory — items + skip diagnostics', () => {
  it('returns expected items + skip reasons for a small mixed pick', () => {
    const entries: FileEntry[] = [
      { relativePath: 'Lib/Inception (2010).mkv' },
      { relativePath: 'Lib/Inception (2010).srt' },
      { relativePath: 'Lib/.DS_Store' },
    ];

    const { items, skipped } = analyzeDirectory(entries);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      title: 'Inception',
      year: 2010,
      mediaType: 'movie',
    });

    const reasons = skipped.map((s) => s.reason).sort();
    expect(reasons).toEqual(['hidden', 'not-video']);
  });

  it('drops no-year movie files into the skipped bucket (no longer in items)', () => {
    // Folder dumps frequently include random video assets without years —
    // app helpers, screen recordings, mod files. They land in the skipped
    // report so the preview list stays focused on real candidates. The
    // user can still find the source path under the "no-year" reason and
    // rename if a legitimate file got filtered.
    const entries: FileEntry[] = [
      { relativePath: 'Lib/Random Movie Without Year.mkv' },
      { relativePath: 'Lib/Main Menu Video Tmp.mp4' },
      { relativePath: 'Lib/Ml Tut Roads v2.mkv' },
    ];
    const { items, skipped } = analyzeDirectory(entries);
    expect(items).toHaveLength(0);
    expect(skipped).toHaveLength(3);
    expect(skipped.every((s) => s.reason === 'no-year')).toBe(true);
  });

  it('episode-shaped filenames are routed to series-episode skip', () => {
    // Movie-only contract: a file with an episode marker (S01E01) is
    // rejected up-front, even when the path looks TV-shaped. The matcher
    // never sees these files; the dialog labels the bucket "TV episode
    // files are not supported".
    const entries: FileEntry[] = [
      { relativePath: 'Lib/Some Show (2008)/Season 1/S01E01.mkv' },
      { relativePath: 'Lib/Some Show (2008)/Season 1/S01E02.mkv' },
    ];
    const { items, skipped } = analyzeDirectory(entries);
    expect(items).toHaveLength(0);
    expect(skipped.every((s) => s.reason === 'series-episode')).toBe(true);
    // Skipped reasons are strictly the movie-only union — no tv-episode-* leaks.
    expect(skipped.some((s) => /^tv-/.test(s.reason))).toBe(false);
  });

  it('series-shaped folder with title+year and episode-style files produces NO candidate', () => {
    // Real-world bug: `The Real Peaky Blinders (2022) [1080p] WEB-DLRip/`
    // with two episode files inside used to leak into the preview list
    // when the file stems happened to match GENERIC_STEMS (movie/video/...).
    // After the fix, folder-name fallback is reserved for BDMV/VIDEO_TS
    // structures only — a regular folder with episode-shaped files
    // produces ZERO movie candidates.
    const entries: FileEntry[] = [
      { relativePath: 'The Real Peaky Blinders (2022) [1080p] WEB-DLRip/episode1.mkv' },
      { relativePath: 'The Real Peaky Blinders (2022) [1080p] WEB-DLRip/episode2.mkv' },
    ];
    const { items, skipped } = analyzeDirectory(entries);
    expect(items).toHaveLength(0);
    // Both files produce 'no-year' skips; the folder name is never
    // promoted to a candidate.
    expect(skipped.every((s) => s.reason === 'no-year')).toBe(true);
    expect(skipped).toHaveLength(2);
  });

  it('generic-stem files (movie.mkv / video.mkv) inside title-bearing folder produce NO candidate', () => {
    // Folder-name fallback for generic-stemmed files used to bypass the
    // movie-only "video file with title + year" rule. Now the file's own
    // name is the source — and a generic stem has no parseable year.
    const entries: FileEntry[] = [
      { relativePath: 'Films/The Dark Knight (2008)/movie.mkv' },
      { relativePath: 'Films/Inception (2010)/video.mp4' },
      { relativePath: 'Lib/Show (2022)/main.mkv' },
    ];
    const { items, skipped } = analyzeDirectory(entries);
    expect(items).toHaveLength(0);
    expect(skipped.every((s) => s.reason === 'no-year')).toBe(true);
    expect(skipped).toHaveLength(3);
  });

  it('treats Blu-ray (BDMV) disc backup as one movie row', () => {
    // Standard Blu-ray rip layout — dozens of .m2ts streams in BDMV/STREAM/
    // plus PLAYLIST/CLIPINF metadata. Parser should produce ONE movie row
    // for the disc-root folder, ignoring the internals.
    const entries: FileEntry[] = [
      { relativePath: 'The Dark Knight (2008)/BDMV/STREAM/00000.m2ts' },
      { relativePath: 'The Dark Knight (2008)/BDMV/STREAM/00001.m2ts' },
      { relativePath: 'The Dark Knight (2008)/BDMV/STREAM/00002.m2ts' },
      { relativePath: 'The Dark Knight (2008)/BDMV/PLAYLIST/00000.mpls' },
      { relativePath: 'The Dark Knight (2008)/BDMV/CLIPINF/00000.clpi' },
      { relativePath: 'The Dark Knight (2008)/CERTIFICATE/id.bdmv' },
    ];
    const { items, skipped } = analyzeDirectory(entries);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      title: 'The Dark Knight',
      year: 2008,
      mediaType: 'movie',
      confidence: 'high',
    });
    // Disc internals should not pollute the skipped report — silently
    // dropped after the disc-root entry is created.
    expect(skipped.filter((s) => s.reason === 'not-video')).toHaveLength(0);
  });

  it('treats DVD (VIDEO_TS) disc backup as one movie row', () => {
    const entries: FileEntry[] = [
      { relativePath: 'Inception (2010)/VIDEO_TS/VIDEO_TS.IFO' },
      { relativePath: 'Inception (2010)/VIDEO_TS/VTS_01_0.IFO' },
      { relativePath: 'Inception (2010)/VIDEO_TS/VTS_01_1.VOB' },
      { relativePath: 'Inception (2010)/VIDEO_TS/VTS_01_2.VOB' },
    ];
    const { items } = analyzeDirectory(entries);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      title: 'Inception',
      year: 2010,
      mediaType: 'movie',
    });
  });

  it('disc detection works at picker root (folder + BDMV with no parent)', () => {
    // User picks the movie folder directly (`D:\Movie (2010)\` with BDMV
    // inside). Path becomes `Movie (2010)/BDMV/...` — 1 segment of parent
    // is enough to extract the title.
    const entries: FileEntry[] = [
      { relativePath: 'Movie (2010)/BDMV/STREAM/00001.m2ts' },
    ];
    const { items } = analyzeDirectory(entries);
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe('Movie');
    expect(items[0].year).toBe(2010);
    expect(items[0].mediaType).toBe('movie');
  });

  it('disc-root folder name with tech tags strips them before TMDB lookup', () => {
    // Regression: a Blu-ray folder named with scene-style tech tags
    // (`Inception (2010) [1080p] [BluRay]`) must reduce to the clean
    // `(Inception, 2010)` pair so the TMDB search doesn't get poisoned by
    // the brackets. Folder-name parsing flows through `parseFilename`,
    // which already calls `stripTechTags` — this test locks that in.
    const entries: FileEntry[] = [
      { relativePath: 'Inception (2010) [1080p] [BluRay]/BDMV/STREAM/00000.m2ts' },
    ];
    const { items } = analyzeDirectory(entries);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      title: 'Inception',
      year: 2010,
      mediaType: 'movie',
      confidence: 'high',
    });
  });

  it('skips disc-root with no-year folder name', () => {
    const entries: FileEntry[] = [
      { relativePath: 'Random Folder/BDMV/STREAM/00001.m2ts' },
    ];
    const { items, skipped } = analyzeDirectory(entries);
    expect(items).toHaveLength(0);
    expect(skipped.some((s) => s.reason === 'no-year' && s.relativePath === 'Random Folder')).toBe(true);
  });

  it('treats year-range disc folder as a movie row (no TV signal anymore)', () => {
    // `Folder 2008-2013/BDMV/...` — under the old parser this was a TV
    // signal. Movie-only: it parses as multi-year (earliest wins for the
    // year), emits a movie row at 2008.
    const entries: FileEntry[] = [
      { relativePath: 'Some Title 2008-2013/BDMV/STREAM/00000.m2ts' },
      { relativePath: 'Some Title 2008-2013/BDMV/STREAM/00001.m2ts' },
    ];
    const { items } = analyzeDirectory(entries);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      title: 'Some Title',
      mediaType: 'movie',
    });
    expect(items[0].year).toBe(2008);
  });

  it('multi-disc folders no longer consolidate (one row per disc-root)', () => {
    // Movie-only contract: the box-set parent rollup is gone. Each disc-
    // root that has a parseable year produces its own movie row; per-disc
    // folders without a year (`Disc 1`) land in skipped as 'no-year'.
    const entries: FileEntry[] = [
      { relativePath: 'Box (2008)/Disc 1/BDMV/STREAM/00000.m2ts' },
      { relativePath: 'Box (2008)/Disc 2/BDMV/STREAM/00000.m2ts' },
    ];
    const { items, skipped } = analyzeDirectory(entries);
    expect(items).toHaveLength(0);
    expect(skipped.every((s) => s.reason === 'no-year')).toBe(true);
    expect(skipped.some((s) => /^tv-/.test(s.reason))).toBe(false);
  });

  it('keeps single Blu-ray with single-year folder as movie (default)', () => {
    const entries: FileEntry[] = [
      { relativePath: 'The Dark Knight (2008)/BDMV/STREAM/00000.m2ts' },
    ];
    const { items } = analyzeDirectory(entries);
    expect(items).toHaveLength(1);
    expect(items[0].mediaType).toBe('movie');
  });

  it('dedupes a disc backup against its mkv remux of the same film', () => {
    // Power-user case: original BD backup + .mkv remux for streaming.
    // Should produce ONE row, not two — same (title, year, mediaType).
    const entries: FileEntry[] = [
      { relativePath: 'Library/Inception (2010)/BDMV/STREAM/00000.m2ts' },
      { relativePath: 'Library/Inception (2010).mkv' },
    ];
    const { items } = analyzeDirectory(entries);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      title: 'Inception',
      year: 2010,
      mediaType: 'movie',
    });
  });
});

describe('isEpisodeLikeFilename — episode-marker rejection', () => {
  it('detects S01E01 family (with separators)', () => {
    expect(isEpisodeLikeFilename('Show.S01E01.mkv')).toBe(true);
    expect(isEpisodeLikeFilename('Show.S01.E01.mkv')).toBe(true);
    expect(isEpisodeLikeFilename('Show_S01_E01.mkv')).toBe(true);
    expect(isEpisodeLikeFilename('Show S01 E01.mkv')).toBe(true);
    expect(isEpisodeLikeFilename('SHOW.S05E14.mkv')).toBe(true);
  });

  it('detects S1E1 short form', () => {
    expect(isEpisodeLikeFilename('Show S1E1.mkv')).toBe(true);
    expect(isEpisodeLikeFilename('Show.S1.E1.mkv')).toBe(true);
  });

  it('detects NxNN format', () => {
    expect(isEpisodeLikeFilename('Show 1x01.mkv')).toBe(true);
    expect(isEpisodeLikeFilename('Show.01x012.mkv')).toBe(true);
    expect(isEpisodeLikeFilename('Show 2x05.mkv')).toBe(true);
  });

  it('detects "Season X Episode Y" format', () => {
    expect(isEpisodeLikeFilename('Show Season 1 Episode 1.mkv')).toBe(true);
    expect(isEpisodeLikeFilename('Show Season 01 Ep 01.mp4')).toBe(true);
  });

  it('does NOT match resolution tokens (1920x1080)', () => {
    // The 1-2 digit cap on the prefix prevents matching 4-digit resolution
    // tokens like "1920x1080".
    expect(isEpisodeLikeFilename('Movie.1920x1080.mkv')).toBe(false);
  });

  it('does NOT match movie sequels with year-like numbers', () => {
    // Real movies with numeric titles or sequels — must stay parseable.
    expect(isEpisodeLikeFilename('Blade Runner 2049 (2017).mkv')).toBe(false);
    expect(isEpisodeLikeFilename('2001 A Space Odyssey (1968).mkv')).toBe(false);
    expect(isEpisodeLikeFilename('The Matrix (1999).mkv')).toBe(false);
    expect(isEpisodeLikeFilename('Inception_2010_WEB-DL.mkv')).toBe(false);
    expect(isEpisodeLikeFilename('300.2006.mkv')).toBe(false);
    expect(isEpisodeLikeFilename('1917 (2019).mkv')).toBe(false);
  });

  it('does NOT match track-number-prefixed movie filenames', () => {
    // "01. Captain America - The First Avenger (2011)" — leading "01."
    // is a track number, not an episode marker.
    expect(
      isEpisodeLikeFilename(
        '01. Captain America - The First Avenger (2011) [1080p] BDRip.mkv',
      ),
    ).toBe(false);
  });
});

describe('analyzeDirectory — episode-marker rejection', () => {
  it('skips the user-reported S01E01 file (Real Peaky Blinders) as series-episode', () => {
    // Direct regression for the bug: a file that carries title+year AND an
    // episode marker used to slip through movie parsing because the title
    // and year were extractable. Now rejected up-front, never reaches the
    // matcher.
    const entries: FileEntry[] = [
      { relativePath: 'The_Real_Peaky_Blinders_2022_S01E01_iP_WEB-DL_rus_eng.mkv' },
    ];
    const { items, skipped } = analyzeDirectory(entries);
    expect(items).toHaveLength(0);
    expect(skipped).toHaveLength(1);
    expect(skipped[0].reason).toBe('series-episode');
  });

  it('skips S01.E01 (with dot separator) with year as series-episode', () => {
    const entries: FileEntry[] = [
      { relativePath: 'Show.2022.S01.E01.mkv' },
    ];
    const { items, skipped } = analyzeDirectory(entries);
    expect(items).toHaveLength(0);
    expect(skipped[0].reason).toBe('series-episode');
  });

  it('skips S1E1 short-form with year as series-episode', () => {
    const entries: FileEntry[] = [
      { relativePath: 'Show 2022 S1E1.mkv' },
    ];
    const { items, skipped } = analyzeDirectory(entries);
    expect(items).toHaveLength(0);
    expect(skipped[0].reason).toBe('series-episode');
  });

  it('skips 1x01 with year as series-episode', () => {
    const entries: FileEntry[] = [
      { relativePath: 'Show 2010 1x01.mkv' },
    ];
    const { items, skipped } = analyzeDirectory(entries);
    expect(items).toHaveLength(0);
    expect(skipped[0].reason).toBe('series-episode');
  });

  it('skips "Season 1 Episode 1" with year as series-episode', () => {
    const entries: FileEntry[] = [
      { relativePath: 'My Show 2022 Season 1 Episode 1.mkv' },
    ];
    const { items, skipped } = analyzeDirectory(entries);
    expect(items).toHaveLength(0);
    expect(skipped[0].reason).toBe('series-episode');
  });

  it('keeps Blade Runner 2049 (2017) as a movie', () => {
    const entries: FileEntry[] = [
      { relativePath: 'Blade Runner 2049 (2017).mkv' },
    ];
    const { items } = analyzeDirectory(entries);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      title: 'Blade Runner 2049',
      year: 2017,
      mediaType: 'movie',
    });
  });

  it('keeps 2001 A Space Odyssey (1968) as a movie', () => {
    const entries: FileEntry[] = [
      { relativePath: '2001 A Space Odyssey (1968).mkv' },
    ];
    const { items } = analyzeDirectory(entries);
    expect(items).toHaveLength(1);
    expect(items[0].year).toBe(1968);
    expect(items[0].mediaType).toBe('movie');
  });

  it('keeps track-number-prefixed movie (01. Captain America (2011)) as a movie', () => {
    const entries: FileEntry[] = [
      {
        relativePath:
          '01. Captain America - The First Avenger (2011) [1080p] BDRip.mkv',
      },
    ];
    const { items } = analyzeDirectory(entries);
    expect(items).toHaveLength(1);
    expect(items[0].year).toBe(2011);
    expect(items[0].mediaType).toBe('movie');
  });

  it('still recognises BDMV disc structures despite episode-marker filter', () => {
    // The filter runs only on regular video files; disc-internal files
    // (m2ts/vob) bypass it via the disc-internal pre-pass.
    const entries: FileEntry[] = [
      { relativePath: 'Interstellar (2014)/BDMV/STREAM/00001.m2ts' },
    ];
    const { items } = analyzeDirectory(entries);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      title: 'Interstellar',
      year: 2014,
      mediaType: 'movie',
    });
  });
});

describe('movie-only contract (sanity)', () => {
  it('analyzeDirectory never emits a non-movie mediaType', () => {
    // Sweep through a mix of inputs that used to produce tv rows: episode
    // names, year-range disc folders, multi-disc parents. None should leak
    // a 'tv' mediaType now.
    const entries: FileEntry[] = [
      { relativePath: 'Films/The Dark Knight (2008).mkv' },
      { relativePath: 'Lib/Show (2008)/Season 1/S01E01.mkv' },
      { relativePath: 'Lib/Range 2008-2013/BDMV/STREAM/00000.m2ts' },
      { relativePath: 'Lib/Box (2008)/Disc 1/BDMV/STREAM/00000.m2ts' },
      { relativePath: 'Lib/Box (2008)/Disc 2/BDMV/STREAM/00000.m2ts' },
    ];
    const { items } = analyzeDirectory(entries);
    expect(items.every((i) => i.mediaType === 'movie')).toBe(true);
  });

  it('groupIntoImportItems never emits a non-movie mediaType', () => {
    const entries: FileEntry[] = [
      { relativePath: 'Films/Inception (2010).mkv' },
      { relativePath: 'Lib/Show/Season 1/S01E01.mkv' },
      { relativePath: 'Lib/Range 2008-2013/BDMV/STREAM/00000.m2ts' },
    ];
    const items = groupIntoImportItems(entries);
    expect(items.every((i) => i.mediaType === 'movie')).toBe(true);
  });
});
