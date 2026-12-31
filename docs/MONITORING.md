# Monitoring: errors and the log of the server

> What the server writes about a failure, how such a line is made and how it is
> read. The reasons, and what an update of Next.js or Prisma has to check:
> `ARCHITECTURE_DECISIONS.md`, "The log has the kind of an error, not its text".
> What to do about a certain line: `agent-operations/DEBUGGING_GUIDE.md`.

## What there is

| What | How | Code |
|---|---|---|
| A failure that our code caught | `logError(where, err)` writes one line | `lib/log-error.ts` |
| An error of a route or a page that nobody caught | Next.js hands it over, and it gets the same line, with the pattern of the route and the code of the error | `instrumentation.ts`, `onRequestError` |
| An answer with `500` | A line of its own, also when no code of a route ran before it, as with a file missing from the build | `server.js` |
| The version that runs | One line at the start | `lib/app-version.ts` |
| The code of an error for the person | The pages of an error show it as "Error code"; the line in the log has the same one when the error arose on the server | `app/(app)/error.tsx`, `app/(public)/error.tsx`, `app/global-error.tsx` |
| Whether this instance reaches its database | `GET /api/health`: `project-context/API_FLOW.md`, "Health check" | `app/api/health/route.ts` |

A few lines have the class and the code of the error alone: those of the health
check and of the request limits, and the warnings of the catalogue services about a
step that the app can do without. A mail error has a form of its own,
`describeMailFailure` in `lib/mailer.ts`.

The app writes to the output of its process and nowhere else: it does not store,
count or send errors. An error that arises in the browser is written to the
console of that browser.

## A line of the log

An example with made-up numbers; in the log it is one line:

```
[request] GET /nest failed (render, digest 1122557655): PrismaClientInitializationError P1001
  - the database server cannot be reached; query userMedia.findMany (app/(app)/nest/page.tsx:14:52)
```

| Part | What it says |
|---|---|
| `[request] GET /nest failed` | What failed, in fixed words of ours. An error that nobody caught has the method and the pattern of the route, never the address that was asked for |
| `render, digest ...` | Which kind of code it was, and the code that the page showed |
| `PrismaClientInitializationError P1001` | The class and the code of the error, then the state of PostgreSQL (`57014`) or the HTTP status of TMDb when there is one. After `<` the same of its cause |
| `the database server cannot be reached` | What that means, a phrase of ours |
| `query userMedia.findMany` | The model and the method of the call of Prisma |
| `app/(app)/nest/page.tsx:14:52` | The places in our source that the error came through, the nearest first |

A part that is not known is left out.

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
  list of `server-log-safety.test.ts`, with the reason why it is safe there.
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

- A map is read when an error is logged, and nothing else runs meanwhile. So the
  place that was found is kept, 500 of them in a process, and a repeated error
  needs no second reading. The map itself takes much memory and is not kept.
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

## Which version runs

A place in the source is read in the code of the version that runs. The server
names it at its start: `[server] version: commit ...` when the optional variable
`APP_COMMIT` holds the id of the commit, otherwise `build ...`, the number in
`.next/BUILD_ID`. A value that is not the id of a commit is left out with a
warning, which does not repeat it, and does not stop the start.
