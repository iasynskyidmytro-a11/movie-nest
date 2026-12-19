/**
 * Shared TMDb enrichment mapping: the TV year range, the enrichment fields
 * (tagline, productionCompanies, budget, revenue) and the TV-only fields
 * (numberOfSeasons, numberOfEpisodes, episodeRunTime).
 */

import type { TmdbMovieDetails, TmdbTVDetails } from '@/types/tmdb';

// ─── TV year formatting ───────────────────────────────────────────────────────

export function buildTVYear(d: TmdbTVDetails): string | null {
  const startYear = d.first_air_date ? d.first_air_date.substring(0, 4) : null;
  if (!startYear) return null;

  const ongoing = d.in_production === true || d.status === 'Returning Series';
  if (ongoing) return `${startYear} - Ongoing`;

  const endYear = d.last_air_date ? d.last_air_date.substring(0, 4) : null;
  if (endYear) return endYear === startYear ? startYear : `${startYear} - ${endYear}`;

  return startYear;
}

// ─── Enrichment field extractors ─────────────────────────────────────────────

export function enrichmentFieldsForMovie(d: TmdbMovieDetails) {
  return {
    year:                d.release_date ? d.release_date.substring(0, 4) : null,
    tagline:             d.tagline || null,
    productionCompanies: d.production_companies?.length
      ? d.production_companies.map((c) => c.name).join(', ')
      : null,
    budget:  d.budget  ? BigInt(d.budget)  : null,
    revenue: d.revenue ? BigInt(d.revenue) : null,
  };
}

export function enrichmentFieldsForTV(d: TmdbTVDetails) {
  return {
    tagline:             d.tagline || null,
    productionCompanies: d.production_companies?.length
      ? d.production_companies.map((c) => c.name).join(', ')
      : null,
    budget:  d.budget  ? BigInt(d.budget)  : null,
    revenue: d.revenue ? BigInt(d.revenue) : null,
    numberOfSeasons:  d.number_of_seasons  ?? null,
    numberOfEpisodes: d.number_of_episodes ?? null,
    episodeRunTime:   d.episode_run_time?.[0] ?? null,
    year:             buildTVYear(d),
  };
}
