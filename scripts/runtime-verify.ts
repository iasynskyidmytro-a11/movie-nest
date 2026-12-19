/**
 * Post-migration runtime verification.
 * Read-only against the existing data; write checks happen in rollback-only transactions.
 * Safe to delete after run.
 */
import { PrismaClient } from '@prisma/client'

const prisma = new PrismaClient()

/** Thrown on purpose, to roll a transaction back after its checks. */
class RollbackOnPurpose extends Error {
  constructor(readonly created?: { mediaItemId: string; accountId: number }) {
    super('rolled back on purpose')
  }
}

async function main() {
  let failed = false
  const fail = (m: string) => { console.error('FAIL: ' + m); failed = true }
  const ok   = (m: string) => { console.log('OK:   ' + m) }

  // STEP 3 — Read queries
  console.log('\n=== Step 3: Read queries ===')
  const users      = await prisma.user.findMany()
  const mediaItems = await prisma.mediaItem.findMany({ take: 5 })
  const userMedia  = await prisma.userMedia.findMany({ take: 5, include: { mediaItem: true } })

  if (users.length > 0)      ok(`User.findMany(): ${users.length} rows`)
  else                        fail('User.findMany() returned 0 rows')
  if (mediaItems.length > 0) ok(`MediaItem.findMany(): ${mediaItems.length} rows (sample)`)
  else                        fail('MediaItem.findMany() returned 0 rows')
  if (userMedia.length > 0)  ok(`UserMedia.findMany() with include: ${userMedia.length} rows; first joined title="${userMedia[0].mediaItem.title}"`)
  else                        fail('UserMedia.findMany() returned 0 rows')

  const totalUM = await prisma.userMedia.count()
  console.log(`Note: total UserMedia in DB = ${totalUM}`)

  // STEP 4 — Write inside rollback transaction (Account uses serial id, MediaItem uses cuid)
  console.log('\n=== Step 4: Write + sequence (rollback-only) ===')
  const maxAccountIdBefore = (await prisma.account.aggregate({ _max: { id: true } }))._max.id ?? 0
  const accCountBefore     = await prisma.account.count()
  const miCountBefore      = await prisma.mediaItem.count()

  const writeResult = await prisma.$transaction(async (tx) => {
    // 4a. MediaItem insert (cuid PK; uses unique(tmdbId))
    const mi = await tx.mediaItem.create({
      data: {
        tmdbId:    -1 * (1 + Math.floor(Math.random() * 1_000_000_000)),
        mediaType: 'movie',
        title:     '__runtime_check__',
      },
    })
    // 4b. Synthetic User + Account to exercise the auto-increment sequence
    const u = await tx.user.create({
      data: { id: 'tmp_' + Math.random().toString(36).slice(2), email: `runtime_${Date.now()}@test.local` },
    })
    const a = await tx.account.create({
      data: { userId: u.id, type: 'oauth', provider: '__runtime_check__', providerAccountId: String(Date.now()) },
    })
    throw new RollbackOnPurpose({ mediaItemId: mi.id, accountId: a.id })
  }).catch((e: unknown) => {
    if (e instanceof RollbackOnPurpose && e.created) return e.created
    throw e
  })

  ok(`MediaItem insert succeeded inside tx (id=${writeResult.mediaItemId})`)
  // Sequences in PostgreSQL are non-transactional; previous rollback'd checks may have
  // already advanced it. Only collision-freeness matters: id must exceed any existing row.
  if (writeResult.accountId > maxAccountIdBefore) {
    ok(`Account sequence yielded id=${writeResult.accountId} > MAX(id)=${maxAccountIdBefore} (collision-free)`)
  } else {
    fail(`Account sequence yielded ${writeResult.accountId} <= MAX(id)=${maxAccountIdBefore} (collision risk)`)
  }

  const accCountAfter = await prisma.account.count()
  const miCountAfter  = await prisma.mediaItem.count()
  if (accCountAfter === accCountBefore) ok(`Rollback verified: Account count unchanged (${accCountAfter})`)
  else                                   fail(`Rollback FAILED: Account count drifted ${accCountBefore} -> ${accCountAfter}`)
  if (miCountAfter === miCountBefore)   ok(`Rollback verified: MediaItem count unchanged (${miCountAfter})`)
  else                                   fail(`Rollback FAILED: MediaItem count drifted ${miCountBefore} -> ${miCountAfter}`)

  // STEP 5 — Cascade delete inside rollback transaction
  console.log('\n=== Step 5: Cascade delete (rollback-only) ===')
  // Pick the user with the most UserMedia rows so the cascade is observable.
  const candidates = await prisma.user.findMany({
    include: { _count: { select: { userMedia: true, accounts: true } } },
    orderBy: { userMedia: { _count: 'desc' } },
    take: 1,
  })
  if (candidates.length === 0) {
    fail('No users found to test cascade')
  } else {
    const target = candidates[0]
    console.log(`Targeting user id=${target.id} (UserMedia=${target._count.userMedia}, Account=${target._count.accounts})`)

    const uCountBefore  = await prisma.user.count()
    const umCountBefore = await prisma.userMedia.count()
    const aCountBefore  = await prisma.account.count()
    const miAllBefore   = await prisma.mediaItem.count()

    await prisma.$transaction(async (tx) => {
      await tx.user.delete({ where: { id: target.id } })

      const uAfter         = await tx.user.count()
      const umForTarget    = await tx.userMedia.count({ where: { userId: target.id } })
      const aForTarget     = await tx.account.count({ where: { userId: target.id } })
      const miAllInTx      = await tx.mediaItem.count()

      if (uAfter === uCountBefore - 1)  ok(`User row deleted (count ${uCountBefore} -> ${uAfter})`)
      else                               fail(`User delete unexpected count: ${uAfter}`)
      if (umForTarget === 0)             ok(`Cascade: 0 UserMedia rows remain for target user (was ${target._count.userMedia})`)
      else                               fail(`Cascade FAILED: ${umForTarget} UserMedia rows still present for target`)
      if (aForTarget === 0)              ok(`Cascade: 0 Account rows remain for target user (was ${target._count.accounts})`)
      else                               fail(`Cascade FAILED: ${aForTarget} Account rows still present for target`)
      if (miAllInTx === miAllBefore)     ok(`Catalog preserved: MediaItem count unchanged inside tx (${miAllInTx})`)
      else                               fail(`Catalog FAILED: MediaItem count changed ${miAllBefore} -> ${miAllInTx}`)

      throw new RollbackOnPurpose()
    }).catch((e: unknown) => { if (!(e instanceof RollbackOnPurpose)) throw e })

    // Confirm rollback restored everything
    const uCountAfter  = await prisma.user.count()
    const umCountAfter = await prisma.userMedia.count()
    const aCountAfter  = await prisma.account.count()
    if (uCountAfter === uCountBefore)   ok(`Rollback restored User count (${uCountAfter})`)
    else                                 fail(`Rollback FAILED for User: ${uCountBefore} -> ${uCountAfter}`)
    if (umCountAfter === umCountBefore) ok(`Rollback restored UserMedia count (${umCountAfter})`)
    else                                 fail(`Rollback FAILED for UserMedia: ${umCountBefore} -> ${umCountAfter}`)
    if (aCountAfter === aCountBefore)   ok(`Rollback restored Account count (${aCountAfter})`)
    else                                 fail(`Rollback FAILED for Account: ${aCountBefore} -> ${aCountAfter}`)
  }

  console.log('')
  if (failed) { console.error('Runtime verification FAILED.'); process.exit(1) }
  console.log('Runtime verification passed.')
}

main()
  .catch((err: unknown) => { console.error(err); process.exit(1) })
  .finally(() => prisma.$disconnect())
