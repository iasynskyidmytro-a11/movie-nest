// Audit: how much background-refresh traffic the two-tier credits TTL
// (lib/person-cache.ts) saves on the current Person data.
//
// Counts mutually-exclusive age buckets and shows:
//   - stale-on-read totals under a single 30d rule ("old" in the output) vs
//     the two tiers ("new")
//   - the delta (= persons that flip from "would refresh" to "still fresh")
//   - the equivalent TMDb call savings (2 calls per skipped refresh)

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });
import { prisma } from '@/lib/prisma';

const POPULARITY_THRESHOLD = 5;
const NOW = Date.now();
const day = (n: number) => new Date(NOW - n * 86_400_000);

async function main() {
  const total = await prisma.person.count();
  const noSyncedAt = await prisma.person.count({
    where: { creditsSyncedAt: null },
  });
  const fresh30 = await prisma.person.count({
    where: { creditsSyncedAt: { gt: day(30) } },
  });
  const fresh30Hot = await prisma.person.count({
    where: {
      popularity: { gte: POPULARITY_THRESHOLD },
      creditsSyncedAt: { gt: day(30) },
    },
  });
  const fresh30Cold = await prisma.person.count({
    where: {
      OR: [
        { popularity: { lt: POPULARITY_THRESHOLD } },
        { popularity: null },
      ],
      creditsSyncedAt: { gt: day(30) },
    },
  });
  const aged31to90Hot = await prisma.person.count({
    where: {
      popularity: { gte: POPULARITY_THRESHOLD },
      creditsSyncedAt: { lte: day(30), gt: day(90) },
    },
  });
  const aged31to90Cold = await prisma.person.count({
    where: {
      OR: [
        { popularity: { lt: POPULARITY_THRESHOLD } },
        { popularity: null },
      ],
      creditsSyncedAt: { lte: day(30), gt: day(90) },
    },
  });
  const aged91plus = await prisma.person.count({
    where: { creditsSyncedAt: { lte: day(90) } },
  });

  const sumCheck =
    noSyncedAt + fresh30 + aged31to90Hot + aged31to90Cold + aged91plus;
  const staleOld = noSyncedAt + aged31to90Hot + aged31to90Cold + aged91plus;
  const staleNew = noSyncedAt + aged31to90Hot + aged91plus;
  const saved = staleOld - staleNew;

  const fmt = (n: number) => n.toLocaleString();

  console.log('═══════════════════════════════════════════════════════════');
  console.log('Person credits TTL audit — impact of two-tier rule');
  console.log('═══════════════════════════════════════════════════════════');
  console.log(`Total persons in DB:            ${fmt(total)}`);
  console.log(`Sum of buckets (sanity check):  ${fmt(sumCheck)}  ${sumCheck === total ? '✓' : '✗ MISMATCH'}`);
  console.log('');
  console.log('Buckets (mutually exclusive):');
  console.log(`  no creditsSyncedAt:                  ${fmt(noSyncedAt).padStart(7)}  → stale in BOTH rules`);
  console.log(`  synced ≤30d ago:                     ${fmt(fresh30).padStart(7)}  → fresh in BOTH rules`);
  console.log(`  synced 31-90d ago, hot (pop≥5):      ${fmt(aged31to90Hot).padStart(7)}  → stale in BOTH`);
  console.log(`  synced 31-90d ago, cold (pop<5/null):${fmt(aged31to90Cold).padStart(7)}  → STALE old, FRESH new  ← SAVINGS`);
  console.log(`  synced 91d+ ago:                     ${fmt(aged91plus).padStart(7)}  → stale in BOTH`);
  console.log('');
  console.log('───────────────────────────────────────────────────────────');
  console.log('Stale-on-read counts:');
  console.log('───────────────────────────────────────────────────────────');
  console.log(`Old rule (30d for everyone):    ${fmt(staleOld)}`);
  console.log(`New rule (30d hot / 90d cold):  ${fmt(staleNew)}`);
  console.log(`Δ saved from refresh:           ${fmt(saved)}  (= aged 31-90d cold persons)`);
  console.log('');
  console.log('TMDb calls avoided (per "every person opened once" cycle):');
  console.log(`  ${fmt(saved)} skipped refreshes × 2 calls (details + credits) = ${fmt(saved * 2)} TMDb calls`);
  console.log('');
  console.log('───────────────────────────────────────────────────────────');
  console.log('Projection — when current "fresh" persons age into 31-90d:');
  console.log('───────────────────────────────────────────────────────────');
  console.log(`Currently synced ≤30d, hot tier:   ${fmt(fresh30Hot).padStart(7)}  → will refresh at 31d under both rules`);
  console.log(`Currently synced ≤30d, cold tier:  ${fmt(fresh30Cold).padStart(7)}  → would refresh at 31d under OLD rule, waits to 91d under NEW`);
  console.log(`Future savings when these age:     ${fmt(fresh30Cold)} skipped refreshes (= ${fmt(fresh30Cold * 2)} TMDb calls)`);
  console.log('═══════════════════════════════════════════════════════════');
}

main()
  .catch((err: unknown) => {
    console.error('FATAL', err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
