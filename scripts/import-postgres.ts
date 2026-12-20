/**
 * Run AFTER switching DATABASE_URL to PostgreSQL and applying the schema.
 * Reads JSON files produced by export-sqlite.ts and inserts all rows.
 *
 * Rollback: restore DATABASE_URL to file:./dev.db in .env - SQLite is untouched.
 */
import 'dotenv/config'
import type { Prisma } from '@prisma/client'
import { createPrismaClient } from '../lib/create-prisma-client'
import fs from 'fs'
import path from 'path'

const prisma = createPrismaClient()
const DIR = path.join(process.cwd(), 'data-export')

function read<T>(filename: string): T[] {
  const full = path.join(DIR, filename)
  if (!fs.existsSync(full)) throw new Error(`Missing export file: ${full}\nRun npm run db:export first.`)
  return JSON.parse(fs.readFileSync(full, 'utf-8')) as T[]
}

async function main() {
  const startedAt = new Date()
  console.log(`Import started at ${startedAt.toISOString()}`)

  if (!fs.existsSync(DIR)) {
    throw new Error(
      `Export directory not found: ${DIR}. Run npm run db:export first.`
    )
  }

  // Read all JSON sources up front so row counts can be verified after import.
  // An export from an old database still has a `password` column, which the
  // User table no longer has.
  const users      = read<Prisma.UserCreateManyInput & { password?: unknown }>('users.json').map(({ password: _password, ...user }) => user)
  // OAuth tokens are not stored: keep only the account link from an old export.
  const accounts   = read<Prisma.AccountCreateManyInput>('accounts.json').map((a) => ({
    id: a.id, userId: a.userId, type: a.type, provider: a.provider, providerAccountId: a.providerAccountId,
  }))
  // JSON has no BigInt: the export wrote budget and revenue as strings.
  type ExportedMediaItem = Omit<Prisma.MediaItemCreateManyInput, 'budget' | 'revenue'> & { budget: string | null; revenue: string | null }
  const mediaItems = read<ExportedMediaItem>('media-items.json').map((item) => ({
    ...item,
    budget:  item.budget  != null ? BigInt(item.budget)  : null,
    revenue: item.revenue != null ? BigInt(item.revenue) : null,
  }))
  const userMedia  = read<Prisma.UserMediaCreateManyInput>('user-media.json')

  await prisma.$transaction(async (tx) => {
    // 1. User - no FK deps
    const userRes = await tx.user.createMany({ data: users })
    console.log(`Inserted ${userRes.count} rows into User`)

    // 2. Account - depends on User
    const accountRes = await tx.account.createMany({ data: accounts })
    console.log(`Inserted ${accountRes.count} rows into Account`)

    // Reset PostgreSQL sequence so future inserts don't collide.
    await tx.$executeRawUnsafe(
      `SELECT setval(pg_get_serial_sequence('"Account"', 'id'), COALESCE((SELECT MAX(id) FROM "Account"), 0) + 1, false)`
    )

    // 3. MediaItem - no FK deps; budget/revenue arrived as strings, re-wrapped above
    const mediaItemRes = await tx.mediaItem.createMany({ data: mediaItems })
    console.log(`Inserted ${mediaItemRes.count} rows into MediaItem`)

    // 4. UserMedia - depends on User + MediaItem
    const userMediaRes = await tx.userMedia.createMany({ data: userMedia })
    console.log(`Inserted ${userMediaRes.count} rows into UserMedia`)

    // Row-count verification: JSON length vs PostgreSQL table count.
    const checks: Array<[string, number, () => Promise<number>]> = [
      ['User',          users.length,      () => tx.user.count()],
      ['Account',       accounts.length,   () => tx.account.count()],
      ['MediaItem',     mediaItems.length, () => tx.mediaItem.count()],
      ['UserMedia',     userMedia.length,  () => tx.userMedia.count()],
    ]
    for (const [table, expected, getActual] of checks) {
      const actual = await getActual()
      if (actual !== expected) {
        throw new Error(`Row count mismatch for ${table}: expected ${expected}, got ${actual}`)
      }
      console.log(`Verified ${table}: ${actual} rows`)
    }
  }, { timeout: 60000 })

  const finishedAt = new Date()
  console.log(`Import finished at ${finishedAt.toISOString()}`)
  console.log('Import completed successfully.')
  console.log('All row counts verified.')
}

main()
  .catch((err: unknown) => { console.error(err); process.exit(1) })
  .finally(() => prisma.$disconnect())
