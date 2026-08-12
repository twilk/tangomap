import { auth } from '@/auth';
import { db } from '@/db';
import { themePreset, profile } from '@/db/schema';
import { and, eq, ne, sql } from 'drizzle-orm';
import { parseTheme } from '@/src/lib/theme';
import { isValidPresetName, sanitizePresetName } from '@/src/lib/presets';
import { isMissingTable } from '@/src/lib/dbSafe';

type Ctx = { params: Promise<{ id: string }> };

/** A rejected PATCH. Thrown inside the transaction so the whole thing rolls back. */
class PatchError extends Error {
  constructor(public readonly status: number, public readonly code: string) {
    super(code);
  }
}

async function owned(userId: string, id: string) {
  const row = await db.query.themePreset.findFirst({ where: and(eq(themePreset.id, id), eq(themePreset.userId, userId)) });
  return row ?? null;
}

export async function PATCH(req: Request, { params }: Ctx) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: 'unauthorized' }, { status: 401 });
  const userId = session.user.id;
  const { id } = await params;

  // Deploy-safe: every theme_preset touch below (owned() lookup, sibling read,
  // sibling-clear + main update) raises 42P01 until migration 0004 creates the table.
  // The owned() lookup is the first touch, so a missing table short-circuits to 503
  // not_ready before the profile upsert ever runs. Any other error re-throws so real
  // bugs are never swallowed.
  try {
    const row = await owned(userId, id);
    if (!row) return Response.json({ error: 'not_found' }, { status: 404 });

    let body: { name?: unknown; isShared?: unknown; setActive?: unknown };
    try { const p = await req.json(); if (!p || typeof p !== 'object' || Array.isArray(p)) throw 0; body = p; }
    catch { return Response.json({ error: 'invalid_body' }, { status: 400 }); }

    // Everything that reads-then-writes runs in ONE transaction under a per-user
    // advisory lock. A transaction alone is not enough: at READ COMMITTED two concurrent
    // PATCHes can both see no duplicate name, or both clear each other's shared flag and
    // then both set their own, leaving 0 or 2 shared. The lock serialises per user; it is
    // released when the transaction ends, including on rollback.
    //
    // Validation failures THROW rather than return, so a rejected PATCH rolls the whole
    // thing back. Previously a corrupt_preset 422 could commit a rename on its way out.
    const set: Record<string, unknown> = {};

    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${userId}))`);

      if (body.name !== undefined) {
        if (!isValidPresetName(body.name)) throw new PatchError(400, 'invalid_name');
        const name = sanitizePresetName(body.name as string);
        const siblings = await tx.query.themePreset.findMany({
          where: and(eq(themePreset.userId, userId), ne(themePreset.id, id)),
        });
        if (siblings.some((sib) => sib.name.toLowerCase() === name.toLowerCase())) {
          throw new PatchError(409, 'duplicate');
        }
        set.name = name;
      }

      if (body.isShared === true) {
        const prof = await tx.query.profile.findFirst({ where: eq(profile.userId, userId) });
        // Sharing is gated on a HANDLE ONLY — not isPublic. A dancer can share a theme to
        // the community gallery without publishing their (isPublic) DNA page; the handle is
        // all the gallery needs to attribute it.
        if (!prof?.handle) throw new PatchError(409, 'needs_handle');
        // 0-or-1 shared per user: clear the others, then set this one, atomically.
        await tx.update(themePreset).set({ isShared: false })
          .where(and(eq(themePreset.userId, userId), ne(themePreset.id, id)));
        set.isShared = true;
      } else if (body.isShared === false) {
        set.isShared = false;
      }

      // Only bump the preset row when its DEFINITION actually changed (name/isShared).
      // A pure {setActive:true} PATCH must NOT touch updatedAt — the Phase 4 gallery sorts
      // desc(updatedAt), so re-applying your own shared preset must not re-float it.
      if (Object.keys(set).length > 0) {
        set.updatedAt = new Date();
        await tx.update(themePreset).set(set)
          .where(and(eq(themePreset.id, id), eq(themePreset.userId, userId)));
      }

      if (body.setActive === true) {
        const seeds = parseTheme(row.seeds);
        // Stored seeds no longer parse — don't report success while doing nothing, and
        // don't leave a half-applied rename behind either.
        if (!seeds) throw new PatchError(422, 'corrupt_preset');
        await tx.insert(profile).values({ userId, customTheme: seeds, customThemeUpdatedAt: new Date() })
          .onConflictDoUpdate({
            target: profile.userId,
            set: { customTheme: seeds, customThemeUpdatedAt: new Date() },
          });
      }
    });

    return Response.json({ ok: true });
  } catch (err) {
    if (err instanceof PatchError) return Response.json({ error: err.code }, { status: err.status });
    if (isMissingTable(err)) return Response.json({ error: 'not_ready' }, { status: 503 });
    throw err;
  }
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: 'unauthorized' }, { status: 401 });
  const { id } = await params;
  // Deploy-safe: the owned() lookup + delete raise 42P01 until migration 0004 creates
  // theme_preset — return a clean 503 not_ready rather than 500. Other errors re-throw.
  try {
    const row = await owned(session.user.id, id);
    if (!row) return Response.json({ error: 'not_found' }, { status: 404 });
    await db.delete(themePreset).where(and(eq(themePreset.id, id), eq(themePreset.userId, session.user.id)));
    return Response.json({ ok: true });
  } catch (err) {
    if (isMissingTable(err)) return Response.json({ error: 'not_ready' }, { status: 503 });
    throw err;
  }
}
