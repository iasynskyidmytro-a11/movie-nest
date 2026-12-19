// `node:sqlite` exists since Node.js 22.5 and `@types/node` 20 does not describe
// it. Only what `export-sqlite-direct.ts` uses is declared. Not needed once
// `@types/node` is 22 or newer.
declare module 'node:sqlite' {
  export class DatabaseSync {
    constructor(path: string, options?: { readOnly?: boolean })
    prepare(sql: string): { all(): unknown[] }
    close(): void
  }
}
