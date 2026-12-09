/**
 * One-off SQLite → JSON exporter using Node 22's built-in node:sqlite, for the
 * SQLite → PostgreSQL migration: the Prisma Client (provider=postgresql) cannot
 * read prisma/dev.db. The output has the same format as scripts/export-sqlite.ts,
 * so scripts/import-postgres.ts reads it. Safe to delete after the import.
 */
import { DatabaseSync } from 'node:sqlite'
import fs from 'fs'
import path from 'path'

const OUT     = path.join(process.cwd(), 'data-export')
const DB_PATH = path.join(process.cwd(), 'prisma', 'dev.db')

function backupDatabase() {
  if (!fs.existsSync(DB_PATH)) {
    throw new Error(`SQLite database not found at ${DB_PATH} - cannot back up before export.`)
  }
  const ts = new Date().toISOString().replace(/[:.]/g, '-')
  const backupPath = `${DB_PATH}.preMigration.${ts}`
  fs.copyFileSync(DB_PATH, backupPath)
  console.log(`Backup created at ${backupPath}`)
}

function bigIntReplacer(_k: string, v: unknown) {
  return typeof v === 'bigint' ? v.toString() : v
}

const BOOL_COLS: Record<string, string[]> = {
  UserMedia: ['inWatchList', 'inWishList'],
  MediaItem: ['trailerOfficial'],
}

// Prisma stores DateTime in SQLite as INTEGER milliseconds since epoch.
// We must restore ISO-8601 strings so Prisma's PG createMany accepts them.
const DATETIME_COLS: Record<string, string[]> = {
  User:          ['emailVerified', 'createdAt'],
  MediaItem:     ['tmdbSyncedAt', 'createdAt', 'updatedAt'],
  UserMedia:     ['createdAt', 'updatedAt'],
}

function toIso(v: unknown): string | null {
  if (v === null || v === undefined) return null
  const ms = typeof v === 'bigint' ? Number(v) : (v as number)
  return new Date(ms).toISOString()
}

function normalizeRows(table: string, rows: Record<string, unknown>[]) {
  const boolCols = BOOL_COLS[table] ?? []
  const dtCols   = DATETIME_COLS[table] ?? []
  return rows.map(r => {
    const out: Record<string, unknown> = { ...r }
    for (const col of boolCols) {
      if (out[col] === null || out[col] === undefined) continue
      out[col] = out[col] === 1 || out[col] === 1n || out[col] === true
    }
    for (const col of dtCols) {
      if (out[col] === null || out[col] === undefined) continue
      out[col] = toIso(out[col])
    }
    return out
  })
}

function dump(db: DatabaseSync, table: string, filename: string) {
  // SQLite returns BigInt for INTEGER columns when setReadBigInts is on.
  // We keep numbers (safe-range) for compactness; import-postgres.ts re-wraps
  // budget/revenue with BigInt() before insert.
  const rows = db.prepare(`SELECT * FROM "${table}"`).all() as Record<string, unknown>[]
  const normalized = normalizeRows(table, rows)
  fs.writeFileSync(path.join(OUT, filename), JSON.stringify(normalized, bigIntReplacer, 2))
  console.log(`Exported ${normalized.length} rows from ${table} -> ${filename}`)
}

function main() {
  const startedAt = new Date()
  console.log(`Export started at ${startedAt.toISOString()}`)

  backupDatabase()
  fs.mkdirSync(OUT, { recursive: true })

  const db = new DatabaseSync(DB_PATH, { readOnly: true })
  try {
    dump(db, 'User',          'users.json')
    dump(db, 'Account',       'accounts.json')
    dump(db, 'MediaItem',     'media-items.json')
    dump(db, 'UserMedia',     'user-media.json')
  } finally {
    db.close()
  }

  const finishedAt = new Date()
  console.log(`Export finished at ${finishedAt.toISOString()}`)
  console.log('Export completed successfully.')
}

try { main() } catch (err) { console.error(err); process.exit(1) }
