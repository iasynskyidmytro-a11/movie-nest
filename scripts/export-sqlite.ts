import 'dotenv/config'
import { createPrismaClient } from '../lib/create-prisma-client'
import fs from 'fs'
import path from 'path'

const prisma = createPrismaClient()
const OUT = path.join(process.cwd(), 'data-export')
const DB_PATH = path.join(process.cwd(), 'prisma', 'dev.db')

function bigIntReplacer(_key: string, val: unknown) {
  return typeof val === 'bigint' ? val.toString() : val
}

function write(filename: string, table: string, rows: unknown[]) {
  fs.writeFileSync(path.join(OUT, filename), JSON.stringify(rows, bigIntReplacer, 2))
  console.log(`Exported ${rows.length} rows from ${table} -> ${filename}`)
}

function backupDatabase() {
  if (!fs.existsSync(DB_PATH)) {
    throw new Error(`SQLite database not found at ${DB_PATH} - cannot back up before export.`)
  }
  const ts = new Date().toISOString().replace(/[:.]/g, '-')
  const backupPath = `${DB_PATH}.preMigration.${ts}`
  try {
    fs.copyFileSync(DB_PATH, backupPath)
  } catch (err) {
    throw new Error(`Backup failed: ${(err as Error).message}`)
  }
  console.log(`Backup created at ${backupPath}`)
}

async function main() {
  const startedAt = new Date()
  console.log(`Export started at ${startedAt.toISOString()}`)

  backupDatabase()

  fs.mkdirSync(OUT, { recursive: true })

  write('users.json',           'User',          await prisma.user.findMany())
  write('accounts.json',        'Account',       await prisma.account.findMany())
  write('media-items.json',     'MediaItem',     await prisma.mediaItem.findMany())
  write('user-media.json',      'UserMedia',     await prisma.userMedia.findMany())

  const finishedAt = new Date()
  console.log(`Export finished at ${finishedAt.toISOString()}`)
  console.log('Export completed successfully.')
}

main()
  .catch((err: unknown) => { console.error(err); process.exit(1) })
  .finally(() => prisma.$disconnect())
