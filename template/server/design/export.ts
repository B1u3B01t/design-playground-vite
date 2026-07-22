import { designMdExists, DESIGN_MD_FILENAME } from '../../lib/design-md-helpers';
import { runDesignMdCli } from '../../lib/run-design-md-cli';
import { guardMutatingRoute } from '../../lib/api-guard';

export async function POST(req: Request) {
  const blocked = guardMutatingRoute(req);
  if (blocked) return blocked;

  if (!designMdExists()) {
    return Response.json({ ok: false, error: 'DESIGN.md not found.' }, { status: 404 });
  }
  let body: { format?: string } | null = null;
  try {
    body = await req.json();
  } catch {
    /* allow empty body — default format */
  }
  const format = body?.format === 'dtcg' ? 'dtcg' : 'tailwind';
  const result = await runDesignMdCli(['export', '--format', format, DESIGN_MD_FILENAME]);
  return Response.json({ ...result, format });
}
