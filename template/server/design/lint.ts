import { designMdExists, DESIGN_MD_FILENAME } from '../../lib/design-md-helpers';
import { runDesignMdCli } from '../../lib/run-design-md-cli';
import { guardMutatingRoute } from '../../lib/api-guard';

export async function POST(req: Request) {
  const blocked = guardMutatingRoute(req);
  if (blocked) return blocked;

  if (!designMdExists()) {
    return Response.json(
      { ok: false, error: 'DESIGN.md not found at project root.' },
      { status: 404 },
    );
  }
  const result = await runDesignMdCli(['lint', DESIGN_MD_FILENAME]);
  return Response.json(result, { status: result.ok ? 200 : 200 });
}
