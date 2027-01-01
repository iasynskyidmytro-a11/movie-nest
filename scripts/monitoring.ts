// What the monitoring has collected, as Markdown. Reads only, and sends nothing but
// the message of `test`.
//
//   npm run monitoring                 a summary
//   npm run monitoring INC-XXXXXXXX    one incident
//   npm run monitoring 1234567890      the incident behind the code that a page showed
//   npm run monitoring test            one message to Telegram, and whether it was taken
//
// Reads the database that DATABASE_URL names. `test` asks no database; it takes the
// settings of the server.

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { createPrismaClient } from '../lib/create-prisma-client';
import { reasonOf } from '../lib/error-details';
import { openChannels } from '../lib/monitoring/channels';
import { readReport } from '../lib/monitoring/report';

const [what, ...more] = process.argv.slice(2);

async function testTelegram() {
  // Loaded here alone: lib/env.ts asks for the settings of a whole server, and a report needs none of them.
  const { readNoticeSettings } = await import('../lib/env');
  const { telegram } = openChannels(readNoticeSettings());
  const problem = telegram === null
    ? 'TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is not set, or not in the form of one'
    : await telegram('Movie Nest Monitoring\n\nA test message: the notices reach this chat.');
  if (problem === null) return console.log('Telegram has taken the message.');
  console.error(`Telegram has not taken the message: ${problem}`);
  process.exitCode = 1;
}

async function main() {
  if (what === 'test' && more.length === 0) return testTelegram();
  if (more.length > 0 || (what !== undefined && !/^(?:INC-[0-9A-Z]{8}|\d{1,20})$/i.test(what))) {
    console.error('Give nothing, the id of an incident (INC-...), the code that a page showed, or "test".');
    process.exitCode = 1;
    return;
  }
  const db = createPrismaClient({ connections: 1, statementTimeoutMs: 30_000 });
  try {
    console.log(await readReport(db, what));
  } catch (err) {
    // The text of an error can hold the address of the database.
    console.error(`The monitoring could not be read: ${reasonOf(err)}`);
    process.exitCode = 1;
  } finally {
    await db.$disconnect();
  }
}

void main();
