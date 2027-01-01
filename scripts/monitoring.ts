// What the monitoring has collected, as Markdown. Reads only.
//
//   npm run monitoring                 a summary
//   npm run monitoring INC-XXXXXXXX    one incident
//   npm run monitoring 1234567890      the incident behind the code that a page showed
//
// Reads the database that DATABASE_URL names.

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { createPrismaClient } from '../lib/create-prisma-client';
import { errorDetails } from '../lib/error-details';
import { readReport } from '../lib/monitoring/report';

const [what, ...more] = process.argv.slice(2);

async function main() {
  if (more.length > 0 || (what !== undefined && !/^(?:INC-[0-9A-Z]{8}|\d{1,20})$/i.test(what))) {
    console.error('Give nothing, the id of an incident (INC-...) or the code that a page showed.');
    process.exitCode = 1;
    return;
  }
  const db = createPrismaClient({ connections: 1, statementTimeoutMs: 30_000 });
  try {
    console.log(await readReport(db, what));
  } catch (err) {
    // The text of an error can hold the address of the database.
    const { kind, description } = errorDetails(err);
    console.error(`The monitoring could not be read: ${kind}${description ? ` - ${description}` : ''}`);
    process.exitCode = 1;
  } finally {
    await db.$disconnect();
  }
}

void main();
