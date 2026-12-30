import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/require-user';
import { logError } from '@/lib/log-error';
import { hasVisiblePart } from '@/lib/movie-collection-service';
import { prisma } from '@/lib/prisma';
import { isSameOrigin, forbiddenResponse } from '@/lib/request-security';
import { noStore } from '@/lib/no-store';

// ─── PATCH /api/collections/[id]/poster-override ──────────────────────────────
// Per-user franchise poster override in UserMovieCollection: the franchise
// twin of posterPathOverride in PATCH /api/movies/[id]. The same-origin
// (CSRF) check runs after auth, so a signed-out cross-origin request gets 401.
//
// Body: exactly { posterPath: string | null }; a string must have the TMDb
// file_path shape, so no arbitrary URL is stored. Anything else is 400.
// posterPathOverride is NOT NULL, so null deletes the row (idempotent) and a
// string upserts it. A missing or soft-deleted collection is 404, and so is one
// without a visible part (lib/adult-content.ts): nothing is written or reset
// there, and a choice made earlier stays for the day a part is visible again.
// 200 returns the effective posterPath (the override, or the cached default
// after a reset), so the caller can patch local state without a re-fetch.

const POSTER_PATH_RE = /^\/[A-Za-z0-9._-]+$/;

type Params = { params: Promise<{ id: string }> };

export const PATCH = noStore(async function PATCH(request: Request, { params }: Params) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }
  if (!isSameOrigin(request)) return forbiddenResponse();

  const { id: idStr } = await params;
  const id = Number.parseInt(idStr, 10);
  if (!Number.isFinite(id) || id <= 0) {
    return NextResponse.json({ error: 'Invalid collection id' }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid posterPath' }, { status: 400 });
  }
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Invalid posterPath' }, { status: 400 });
  }

  const raw = (body as { posterPath?: unknown }).posterPath;
  let posterPath: string | null;
  if (raw === null) {
    posterPath = null;
  } else if (typeof raw === 'string' && POSTER_PATH_RE.test(raw)) {
    posterPath = raw;
  } else {
    return NextResponse.json({ error: 'Invalid posterPath' }, { status: 400 });
  }

  try {
    // Without this check an upsert against a missing collection would
    // surface Prisma's P2003 FK violation as an opaque 500.
    const collection = await prisma.movieCollection.findUnique({
      where:  { id },
      select: { posterPath: true, partsJson: true, tmdbDeletedAt: true },
    });
    if (!collection || collection.tmdbDeletedAt || !(await hasVisiblePart(collection))) {
      return NextResponse.json({ error: 'Collection not found' }, { status: 404 });
    }

    if (posterPath === null) {
      // Reset: deleteMany is idempotent — zero matches → no-op, no
      // error. Avoids a separate findUnique to decide between delete
      // and no-op.
      await prisma.userMovieCollection.deleteMany({
        where: { userId, collectionId: id },
      });
      return NextResponse.json({ posterPath: collection.posterPath });
    }

    await prisma.userMovieCollection.upsert({
      where:  { userId_collectionId: { userId, collectionId: id } },
      create: { userId, collectionId: id, posterPathOverride: posterPath },
      update: { posterPathOverride: posterPath },
    });
    return NextResponse.json({ posterPath });
  } catch (err) {
    logError('[poster-override] PATCH failed', err);
    return NextResponse.json({ error: 'Failed to update' }, { status: 500 });
  }
});
