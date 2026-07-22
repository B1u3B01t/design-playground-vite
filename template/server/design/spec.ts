import { runDesignMdCli } from '../../lib/run-design-md-cli';

export async function GET() {
  const result = await runDesignMdCli(['spec']);
  return Response.json(result);
}
