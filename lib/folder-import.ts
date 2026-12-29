/**
 * Whether the server accepts a folder import. Both of its routes
 * (`app/api/movies/bulk-import`) answer 404 while this is `false`; the redirect
 * of `/transfer` in `proxy.ts` hides the page only, not the routes behind it.
 *
 * A constant, not an environment variable: a setting could open the import on
 * a server by accident. Opening it is a change of the code: this constant and
 * the redirect together, after the security of the import, the load it puts on
 * TMDb and the database, what it writes to the shared catalog and its known
 * defects have been assessed again.
 */
export const FOLDER_IMPORT_OPEN: boolean = false;
