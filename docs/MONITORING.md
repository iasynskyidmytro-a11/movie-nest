# Monitoring: the log, the counters, the incidents and the notices

> What the server writes about a failure, what it counts and stores, how both are
> read, and what the owner is told. The reasons, and what an update of Next.js or Prisma has to check:
> `ARCHITECTURE_DECISIONS.md`, "The log has the kind of an error, not its text" and
> "Errors and counters are kept in PostgreSQL". What to do about a certain line:
> `agent-operations/DEBUGGING_GUIDE.md`.

## What there is

| What | How | Code |
|---|---|---|
| A failure that our code caught | `logError(where, err)` writes one line | `lib/log-error.ts` |
| An error of a route or a page that nobody caught | Next.js hands it over, and it gets the same line, with the pattern of the route and the code of the error | `instrumentation.ts`, `onRequestError` |
| An answer with `500` | A line of its own, also when no code of a route ran before it, as with a file missing from the build. An answer that broke off after it had begun with another status has a line too, and is not counted as one with `500` | `server.js` |
| The version that runs | One line at the start | `lib/app-version.ts` |
| How often things happen: errors, answers with `500`, requests to TMDb, the use of stored data, refusals with `429`, mails | Counters, written into the database every minute | `lib/monitoring/counters.ts`, their names: `counter-names.ts` |
| An error of the app's own code, with its places in the source and how often it came | An incident in the database | `lib/monitoring/incidents.ts` |
| All of that, read | `npm run monitoring` | `scripts/monitoring.ts` |
| A new incident, and a failure of PostgreSQL, of TMDb or of the mail | A message to the owner in Telegram ("The notices") | `lib/monitoring/notices.ts` |
| A server that stands still, and a Telegram that takes nothing | Healthchecks.io misses a signal and writes a mail | `lib/monitoring/channels.ts` |
| The code of an error for the person | The pages of an error show it as "Error code"; the line in the log has the same one when the error arose on the server | `app/(app)/error.tsx`, `app/(public)/error.tsx`, `app/global-error.tsx` |
| Whether this instance reaches its database | `GET /api/health`: `project-context/API_FLOW.md`, "Health check" | `app/api/health/route.ts` |

A few lines have the class and the code of the error alone: those of the health
check and of the request limits, and the warnings of the catalogue services about a
step that the app can do without. A mail error has a form of its own,
`describeMailFailure` in `lib/mailer.ts`.

The log stays in the output of the process, and the counters and incidents in the app's own
database. Two services outside get something, each only when its settings are there: Telegram
the messages, Healthchecks.io two signals without any content. An error that arises in the browser is written to the
console of that browser alone.

## A line of the log

An example with made-up numbers; in the log it is one line:

```
[request] GET /nest failed (render, digest 1122557655): PrismaClientUnknownRequestError 57014
  - PostgreSQL cancelled the statement, usually at its time limit; query userMedia.findMany (lib/library-list.ts:70:20)
```

| Part | What it says |
|---|---|
| `[request] GET /nest failed` | What failed, in fixed words of ours. An error that nobody caught has the method and the pattern of the route, never the address that was asked for |
| `render, digest ...` | Which kind of code it was, and the code that the page showed |
| `PrismaClientUnknownRequestError 57014` | The class of the error, its code when it has one (`P1001`), then the state of PostgreSQL, as here, or the HTTP status of TMDb. After `<` the same of its cause |
| `PostgreSQL cancelled the statement ...` | What that means, a phrase of ours |
| `query userMedia.findMany` | The model and the method of the call of Prisma |
| `lib/library-list.ts:70:20` | The places in our source that the error came through, the nearest first |

A part that is not known is left out.

**A failure that repeats itself is not written each time** outside development. The
first three lines are written in full, and so is the first one with a new stack, up to
five of them. After that one line a minute says how many more there were:

```
[request] GET /nest failed (render): TypeError - 41 more since the last line about it
```

After an hour without it the failure is told anew. This holds for the lines of
`logError`, those of `server.js` about an answer with `500`, those of Prisma about a
failed query and those about a repeated request to TMDb. Up to 200 different failures
are told apart; what is beyond that shares one line, "more than 200 different
failures". → `lib/monitoring/repetitions.ts`

## What may be printed

These rules hold for the lines that Movie Nest writes itself. What Next.js, Node.js
or a library prints on its own does not pass through them, and they promise nothing
about it. Two settings keep part of that out of the log: Prisma prints no error
itself outside development (`lib/create-prisma-client.ts`), and in production
`quiet` in `server.js` keeps Next.js from printing an error that it hands to
`onRequestError`.

- **A list of what may be printed, and none of what has to be hidden.** A class
  or a code is printed when it is on a list or has a form that leaves no room for
  text. An unknown class is "Error". → `lib/error-kind.ts`
- **The text of an error, its other fields and its stack never get into a line of
  ours** outside development. They are read to choose among what is known: a phrase
  of ours, a name in the schema, a file that the build has. → `lib/error-details.ts`
- **One text is let through,** that of a `SettingError`: it is written for the log
  and never repeats the value that was found. → `lib/setting-error.ts`
- **The words of the caller** are fixed, and a value among them has to be on the
  list of `server-log-safety.test.ts`, with the reason why it is safe there. Where
  they hold a value, such as the number of a title, the caller gives a name without it
  as well: repetitions and incidents are put together by that one.
- **What is stored follows the same rules:** an incident has the kind of the error, the
  phrase about it, the model and the method of the query, places in the source, the
  version and the codes of the error pages. No account, address, title or text of an
  error.
- **Development prints the whole error,** when `NODE_ENV` is exactly
  `development`. When that is safe: `DEBUGGING_GUIDE.md`, "The log does not have
  the text of an error".
- **`logError` never throws.** Where a part of an error cannot be read, that part
  is missing from the line.

What a new line in the log has to follow:
`agent-operations/INVARIANTS_AND_GOTCHAS.md`, "Runtime assumptions".

## From the build to the source

The code of the server is minified, so a stack names places in the build.
`lib/source-position.ts` finds the place in the source by the source map that
`next build` writes beside each file. The maps are on the server only and are not
served.

- A map is read when a line of the log is written or an incident is stored, and
  nothing else runs meanwhile. So the place that was found is kept, 500 of them in a
  process, and a repeated error needs no second reading. The map itself takes much
  memory and is not kept.
- The time for it is limited: 500 ms in a minute, 100 ms in a row, and no map above
  4 MB. Only a map that has been begun is read to its end. When the time is used up a
  line has the place in the build; an incident gets the place in the source with one
  of the next minutes.
- A library that its path gives away needs no map and takes none of the 500.
- When a map is missing or cannot be read, the line has the place in the build,
  `.next/server/...`.

**Limits**

- Node.js records the ten nearest calls of a stack, those of the libraries among
  them, and the app does not raise that limit (`Error.stackTraceLimit`). So a line
  has ten places at the most and usually fewer. After a deep call the far end, such
  as the route that began it, can be missing.
- A place is as exact as the map of a minified file. The build puts a small
  function that is used once into its caller and joins statements: the line can
  then be that of the statement beside it, of the call, or of the end of the
  function.
- The stack of an error in a component can lack the page that uses it. The line
  has its route.
- An error out of a list of queries, `prisma.$transaction([...])`, has no place:
  the stack that Prisma gives it names none of our files. The line has the query.
- The build is looked for inside `.next` only.

## The counters

A call from the app adds one to a number in memory, and nothing more. Every minute a
timer writes what has changed, so no request waits for it. The monitoring runs in
production only, starts after everything else (`instrumentation.ts`) and has a
connection to the database of its own.

- **A counter runs from the start of the process and is never set back.** A row of
  `MonitoringCounter` holds its value at the end of an hour, for one process. What an
  hour brought is that value less the one before it. So a write whose outcome is not
  known is simply repeated, one that arrives late changes nothing, and several
  processes do not disturb each other.
- **Kept:** hours for 90 days, days for 2 years. A day (UTC) is worked out from the
  hours after it has ended, and the 80 before it once more with it, for a write that
  arrives late. Only a day whose value has changed is written again. Right after that,
  once a day, the size of the database and the number of titles, of users and of active
  users are written. They are also the mark up to which day this is done.
- **Active users** are the different people with activity in the 24 hours before that
  number is written, on however many devices, as the sessions show that are left then. An
  ended session is deleted, so a person who has ended all of them, by signing out for
  instance, can be missing.
- **The last old hour of a counter outlives the 90 days** as long as its process runs:
  the next one is counted from it. Without it a counter that has not moved for so long
  would bring its whole total again.
- **A process brings that hour along** with the first row of every new hour. So it is
  there also when the process could not reach the database for more than 90 days and
  another one has deleted it with the rest.
- The use of stored data has a read of TMDb's data as one of three: served as stored,
  out of date, not there. "Old data served" comes on top of it, when TMDb failed or was
  not asked and what was stored went to the visitor all the same. An answer without it,
  such as an error or a 404 for something hidden, does not count.
- Whose an error is, is told by its class and its code: of the code, the database, TMDb, the
  mail, or broken off by a visitor or by Google. → `lib/monitoring/subsystem.ts`

## The incidents

An error of the app's own code becomes an incident, `INC-` and eight characters. A
failure of the database, of TMDb or of the mail is only counted: it is no mistake of the
place that met it.

- **What belongs together:** the same operation and the same kind of error. Further
  errors only raise its number. It keeps up to five different stacks and the last 50 codes
  that a page showed.
- **What is known of a stack never gets worse,** in whatever order several processes or
  versions write. It keeps the time and the version of its earliest error, and the places
  that name more of the source. When another version found those, the command names it:
  their lines are read in its code.
- **A new one** is written within seconds when the statements of this minute allow it
  ("When the database or the monitoring fails"), otherwise with one of the next
  minutes. Everything after that comes with the minute.
- **At most 50 new ones in 24 hours,** counted over all processes. The errors for which
  there is no place go to one common incident, "many different errors". Each asks for a
  place again after an hour.
- **The number of errors stays right** also when something is put together or left out:
  limits cost details and not the count.
- **It is closed 24 hours after its last error,** by a look at the database once an hour. That
  proves no correction, so nobody is told. A closed incident takes nothing more and is never
  opened again: the same error makes a new one, with an id and a notice of its own.

## The notices

| What | 🔴 It begins | 🟢 It is over |
|---|---|---|
| An incident | It is new | Not told |
| PostgreSQL | The writing of the monitoring failed in two minutes, one after the other, whatever the reason | The first writing that succeeds |
| TMDb | Its calls have only failed, three at the least, and 5 minutes lie between the first and the last: no answer, out of time, `429`, `5xx`, a token that is refused or missing, an answer that cannot be read | The first call with an answer, a `404` included |
| The mail | The first mail that fails, or the emails of the day are used up | The first mail that the server accepts |

- **Not told:** the repetition of an error, a `404`, a refusal of ours with `429`, any other
  `4xx` of TMDb, a mail server that refuses the address of the recipient, and mail that
  `MAIL_DAILY_LIMIT=0` has switched off.
- **One message a minute at the most,** and never while a request or the writing of the
  counters waits for it. One new thing is told with its details, several are one message with a
  line for each, ten of them and the number of the others.
- **A reminder** 🟠 names everything that is open, once a day at the most: when something of it
  was in no message for 24 hours. An incident without an error in the last 24 hours is no
  reason for one and is not named.
- **There is no queue.** An incident waits in the database (`noticeSentAt` is empty) until
  Telegram has confirmed a message about it, also when it was closed meanwhile. Of a service the
  memory holds how it is and what was told last. What Telegram did not take is tried again every
  minute, in the words that are true then.
- **A new incident** is told within about two minutes. It can take longer while new ones keep
  coming, or right after a start: writing and the work of the day go first.
- **What a message may hold** follows the rules of the log ("What may be printed"): fixed words,
  the pattern of a route, the kind of an error with our phrase, one place in the source, the
  version. `server-log-safety.test.ts` has the list of the values. The token and the addresses
  are in no line of the log: of a failed request it has the status or the kind of the error.

**The two signals** go to Healthchecks.io every 5 minutes, the first after 5 minutes of the
process, so a server that falls over again and again gives none.

- *Heartbeat*: the process is there. When it is missing, Healthchecks.io writes the mail.
- *Telegram delivery*: in order as long as no attempt has failed since Telegram took a message
  last, also with nothing to tell; a failure once the first attempt that failed since then is 15
  minutes old. Between the two nothing is sent. Only a message that was taken ends the failure.
  When nothing waits any more of what Telegram did not take, a short 🟢 "Telegram delivery" is
  tried every minute for that.

Only `{"ok":true}` of Telegram and `OK` of Healthchecks.io count as taken; every request has 10
seconds.

**The settings:** `TELEGRAM_BOT_TOKEN` with `TELEGRAM_CHAT_ID`, `HEALTHCHECKS_HEARTBEAT_URL`,
`HEALTHCHECKS_TELEGRAM_URL`. Without one, or with one in a wrong form, its channel is off, the
server starts, and a warning names the variable and not its value. `npm run monitoring test`
sends one message and says whether Telegram took it.

**Limits**

- After a restart a service that still fails is told of once more, and one that has recovered
  meanwhile is not. A failure of Telegram is forgotten too: its check is in order until the next
  message is not taken. A message can come twice when the answer of Telegram was lost, or the process
  ended before the mark was written.
- A service that failed and recovered while Telegram took nothing is not told of. One that fails
  and works by turns brings a message for each, one a minute at the most.
- TMDb that fails now and then is not told of: every answer in between ends the count.
- The end of a failure of TMDb or of the mail needs a call or a mail; until then it stays in the
  reminder.
- An error that suddenly comes far more often brings no message of its own.
- One process is assumed. Two at the same time can send a message twice.

## Reading it

`npm run monitoring` prints a summary: the open incidents, the counters of the last day
and the last week, the hours of that week with errors of the database, TMDb or the mail,
the use of stored data, the days. The errors of these three make no incident, so that
table is where their time is read. It proves neither that a service was down in an hour it
names nor that nothing failed in one it does not: the summary says why.
`npm run monitoring INC-...`, or the code that an error page showed in place of the id,
prints one incident with its stacks, the counters around its beginning and the incidents
near it. It is Markdown, says itself what its numbers leave open, and only reads. The
database is that of `DATABASE_URL`.

## When the database or the monitoring fails

- **The database cannot be reached:** the app answers as it would without the
  monitoring. The numbers stay in memory, 48 hours of them and 50 incidents, and are
  tried again every minute. One line says that writing has begun to fail, one that it works again.
- **The daily work fails** - the days, the state of the database, the deletion: the
  counters are written all the same, and it has lines of its own. When one step fails
  three times in a row, all that is left is put off until the next day, and a line names
  the step. Another one follows when all of it has been done again, and not when a counter
  was written.
- **More than 48 hours:** an hour that is older hands its numbers on to the next one. The
  sum stays right, by the hour and by the day, but the numbers then stand under a later
  hour, and can stand under a later day. The same happens when the computer was asleep. So
  nothing comes too late for its day, apart from what "Limits" says.
- **The process ends in order** (`SIGTERM`, `SIGINT`): from the signal on the monitoring
  begins no write and no step of the daily work; what is under way ends. It goes on
  collecting while the requests in progress finish, for 10 seconds at the most. Then it
  writes once what is left, in 2 seconds at the most: the numbers, new incidents, and the
  codes, stacks and times of those that are open already. That is not guaranteed: when not
  all of it was written, because of the database, the time or the number of statements, a
  line says that something can be missing. The process ends all the same, and its exit code
  does not depend on it.
- **It ends otherwise:** what the last minute brought is lost, and without the database all
  that was collected since it failed. A process that is killed after the signal loses what
  came since then as well.
- **The tables are missing:** the app works, and the log has the same one line.
- **What it may use:** one query at a time, not more than 15 statements in a minute, each
  with 2 seconds and up to 1,000 rows, those for the notices among them. The last write of a process that ends has up to 15
  more.
- **Telegram or Healthchecks.io fails:** the other one works as before, and the writing goes on.
  One line says that it begins and one that it is over, at most one of each in 10 minutes. The
  closing and the reading of incidents for the notices have such lines as well.
- After the stop signal nothing is sent any more. What was not told of an incident is told by the
  next process.
- An error of the monitoring itself is a line in the log and never an incident. It changes
  no answer, limit or mail, and a line of the log that it was asked about is written.

**Limits**

- A repeated or late write changes no count, but an unusually long interruption can. When a
  process was cut off or asleep for months while another one went on with the same database,
  events can be missing in the days or count twice.
- An incident begins with the first error of the process that opened it. An earlier one that
  another process writes later does not move the beginning; the time of its stack can show it.

## Which version runs

A place in the source is read in the code of the version that runs. The server
names it at its start: `[server] version: commit ...` when the optional variable
`APP_COMMIT` holds the id of the commit, otherwise `build ...`, the number in
`.next/BUILD_ID`. A value that is not the id of a commit is left out with a
warning, which does not repeat it, and does not stop the start.
