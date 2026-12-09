import fs from 'fs'
import path from 'path'

const LOCK = path.join(process.cwd(), 'prisma', 'migrations', 'migration_lock.toml')

if (fs.existsSync(LOCK)) {
  console.error('Migration lock file detected.')
  console.error('Provider switching requires removing this file.')
  process.exit(1)
}

console.log('Migration lock check passed.')
