import { PrismaClient } from '@prisma/client'

const prisma = new PrismaClient()

function bigIntReplacer(_k: string, v: unknown) {
  return typeof v === 'bigint' ? v.toString() : v
}

async function main() {
  const out: Record<string, unknown> = {}

  // 1. Row counts
  const [users, accounts, mediaItems, userMedia] = await Promise.all([
    prisma.user.count(),
    prisma.account.count(),
    prisma.mediaItem.count(),
    prisma.userMedia.count(),
  ])
  out.counts = { users, accounts, mediaItems, userMedia }

  // 2. Required-field nulls / invalid (using raw queries because Prisma forbids null where typed NOT NULL)
  out.invalid = {
    user_email_null_or_empty: await prisma.$queryRawUnsafe<Array<{ c: number }>>(
      `SELECT COUNT(*) as c FROM "User" WHERE email IS NULL OR TRIM(email) = ''`
    ),
    user_id_null_or_empty: await prisma.$queryRawUnsafe<Array<{ c: number }>>(
      `SELECT COUNT(*) as c FROM "User" WHERE id IS NULL OR TRIM(id) = ''`
    ),
    user_createdAt_null: await prisma.$queryRawUnsafe<Array<{ c: number }>>(
      `SELECT COUNT(*) as c FROM "User" WHERE createdAt IS NULL`
    ),
    account_required_nulls: await prisma.$queryRawUnsafe<Array<{ c: number }>>(
      `SELECT COUNT(*) as c FROM "Account" WHERE userId IS NULL OR type IS NULL OR provider IS NULL OR providerAccountId IS NULL`
    ),
    mediaItem_required_nulls: await prisma.$queryRawUnsafe<Array<{ c: number }>>(
      `SELECT COUNT(*) as c FROM "MediaItem" WHERE tmdbId IS NULL OR mediaType IS NULL OR title IS NULL OR createdAt IS NULL OR updatedAt IS NULL`
    ),
    userMedia_required_nulls: await prisma.$queryRawUnsafe<Array<{ c: number }>>(
      `SELECT COUNT(*) as c FROM "UserMedia" WHERE userId IS NULL OR mediaItemId IS NULL OR inWatchList IS NULL OR inWishList IS NULL OR createdAt IS NULL OR updatedAt IS NULL`
    ),
  }

  // 3. Orphans (FK integrity)
  out.orphans = {
    account_orphan_userId: await prisma.$queryRawUnsafe(
      `SELECT a.id, a.userId FROM "Account" a LEFT JOIN "User" u ON a.userId = u.id WHERE u.id IS NULL LIMIT 10`
    ),
    account_orphan_count: await prisma.$queryRawUnsafe(
      `SELECT COUNT(*) as c FROM "Account" a LEFT JOIN "User" u ON a.userId = u.id WHERE u.id IS NULL`
    ),
    userMedia_orphan_userId: await prisma.$queryRawUnsafe(
      `SELECT um.id, um.userId FROM "UserMedia" um LEFT JOIN "User" u ON um.userId = u.id WHERE u.id IS NULL LIMIT 10`
    ),
    userMedia_orphan_userId_count: await prisma.$queryRawUnsafe(
      `SELECT COUNT(*) as c FROM "UserMedia" um LEFT JOIN "User" u ON um.userId = u.id WHERE u.id IS NULL`
    ),
    userMedia_orphan_mediaItemId: await prisma.$queryRawUnsafe(
      `SELECT um.id, um.mediaItemId FROM "UserMedia" um LEFT JOIN "MediaItem" m ON um.mediaItemId = m.id WHERE m.id IS NULL LIMIT 10`
    ),
    userMedia_orphan_mediaItemId_count: await prisma.$queryRawUnsafe(
      `SELECT COUNT(*) as c FROM "UserMedia" um LEFT JOIN "MediaItem" m ON um.mediaItemId = m.id WHERE m.id IS NULL`
    ),
  }

  // 4. Duplicates / unique-constraint risks
  out.duplicates = {
    user_email_dupes: await prisma.$queryRawUnsafe(
      `SELECT email, COUNT(*) as c FROM "User" GROUP BY email HAVING COUNT(*) > 1`
    ),
    user_email_dupes_caseInsensitive: await prisma.$queryRawUnsafe(
      `SELECT LOWER(email) as e, COUNT(*) as c FROM "User" GROUP BY LOWER(email) HAVING COUNT(*) > 1`
    ),
    user_emailNormalized_dupes: await prisma.$queryRawUnsafe(
      `SELECT emailNormalized, COUNT(*) as c FROM "User" WHERE emailNormalized IS NOT NULL GROUP BY emailNormalized HAVING COUNT(*) > 1`
    ),
    user_emailNormalized_null_count: await prisma.$queryRawUnsafe(
      `SELECT COUNT(*) as c FROM "User" WHERE emailNormalized IS NULL`
    ),
    account_provider_dupes: await prisma.$queryRawUnsafe(
      `SELECT provider, providerAccountId, COUNT(*) as c FROM "Account" GROUP BY provider, providerAccountId HAVING COUNT(*) > 1`
    ),
    mediaItem_tmdbId_dupes: await prisma.$queryRawUnsafe(
      `SELECT tmdbId, COUNT(*) as c FROM "MediaItem" GROUP BY tmdbId HAVING COUNT(*) > 1`
    ),
    mediaItem_imdbId_dupes: await prisma.$queryRawUnsafe(
      `SELECT imdbId, COUNT(*) as c FROM "MediaItem" WHERE imdbId IS NOT NULL AND imdbId != '' GROUP BY imdbId HAVING COUNT(*) > 1`
    ),
    mediaItem_imdbId_null_count: await prisma.$queryRawUnsafe(
      `SELECT COUNT(*) as c FROM "MediaItem" WHERE imdbId IS NULL OR imdbId = ''`
    ),
    userMedia_pair_dupes: await prisma.$queryRawUnsafe(
      `SELECT userId, mediaItemId, COUNT(*) as c FROM "UserMedia" GROUP BY userId, mediaItemId HAVING COUNT(*) > 1`
    ),
  }

  // 5. PG compatibility risks
  out.compat = {
    account_id_min_max_count: await prisma.$queryRawUnsafe(
      `SELECT MIN(id) as min, MAX(id) as max, COUNT(*) as c FROM "Account"`
    ),
    bigint_budget_min_max: await prisma.$queryRawUnsafe(
      `SELECT MIN(budget) as min, MAX(budget) as max, COUNT(*) as c FROM "MediaItem" WHERE budget IS NOT NULL`
    ),
    bigint_revenue_min_max: await prisma.$queryRawUnsafe(
      `SELECT MIN(revenue) as min, MAX(revenue) as max, COUNT(*) as c FROM "MediaItem" WHERE revenue IS NOT NULL`
    ),
    bool_inWatchList_distinct: await prisma.$queryRawUnsafe(
      `SELECT inWatchList, COUNT(*) as c FROM "UserMedia" GROUP BY inWatchList`
    ),
    bool_inWishList_distinct: await prisma.$queryRawUnsafe(
      `SELECT inWishList, COUNT(*) as c FROM "UserMedia" GROUP BY inWishList`
    ),
    bool_trailerOfficial_distinct: await prisma.$queryRawUnsafe(
      `SELECT trailerOfficial, COUNT(*) as c FROM "MediaItem" GROUP BY trailerOfficial`
    ),
    mediaType_distinct: await prisma.$queryRawUnsafe(
      `SELECT mediaType, COUNT(*) as c FROM "MediaItem" GROUP BY mediaType`
    ),
    user_emptyString_email: await prisma.$queryRawUnsafe(
      `SELECT COUNT(*) as c FROM "User" WHERE email = ''`
    ),
    mediaItem_emptyString_title: await prisma.$queryRawUnsafe(
      `SELECT COUNT(*) as c FROM "MediaItem" WHERE title = ''`
    ),
    user_createdAt_sample: await prisma.$queryRawUnsafe(
      `SELECT id, createdAt, emailVerified FROM "User" LIMIT 3`
    ),
    mediaItem_dt_sample: await prisma.$queryRawUnsafe(
      `SELECT id, createdAt, updatedAt, tmdbSyncedAt FROM "MediaItem" LIMIT 3`
    ),
    userMedia_dt_sample: await prisma.$queryRawUnsafe(
      `SELECT id, createdAt, updatedAt FROM "UserMedia" LIMIT 3`
    ),
  }

  // 6. Account.id sequence preview
  out.account_id_list = await prisma.$queryRawUnsafe(
    `SELECT id FROM "Account" ORDER BY id`
  )

  console.log(JSON.stringify(out, bigIntReplacer, 2))
}

main()
  .catch((e: unknown) => { console.error(e); process.exit(1) })
  .finally(() => prisma.$disconnect())
