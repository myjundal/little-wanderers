import { requireRevenueContext } from '@/lib/revenue-access';
import { isSameOriginRequest } from '@/lib/request-origin';
import { previewOpenPlayCatalog, syncOpenPlayCatalog } from '@/lib/square-open-play-pricing';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };

export async function GET() {
  const context = await requireRevenueContext();
  if (!context.ok) return context.response;
  try { return Response.json({ ok: true, ...await previewOpenPlayCatalog() }, { headers }); }
  catch { return Response.json({ ok: false, error: 'Unable to read Square pricing.' }, { status: 503, headers }); }
}

export async function POST(request: Request) {
  const context = await requireRevenueContext();
  if (!context.ok) return context.response;
  if (!isSameOriginRequest(request)) return Response.json({ ok: false, error: 'Forbidden.' }, { status: 403, headers });
  const body = await request.json().catch(() => null);
  if (body?.confirmation !== 'SYNC OPEN PLAY PRICING') return Response.json({ ok: false, error: 'Confirm the pricing sync.' }, { status: 400, headers });
  try {
    return Response.json({ ok: true, ...await syncOpenPlayCatalog(body.updates, body.create_free_item ?? false) }, { headers });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error && !error.message.startsWith('Square request') ? error.message : 'Square pricing sync needs review. Preview before retrying.' }, { status: 409, headers });
  }
}
