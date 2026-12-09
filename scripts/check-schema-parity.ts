import fs from 'fs'
import path from 'path'

const FORBIDDEN = path.join(process.cwd(), 'prisma', 'schema.postgresql.prisma')

if (fs.existsSync(FORBIDDEN)) {
  console.error('Duplicate Prisma schema detected.')
  console.error('Only prisma/schema.prisma is allowed.')
  process.exit(1)
}

console.log('Schema parity check passed.')
