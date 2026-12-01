import { OPENAPI } from '../../../lib/devDocsContent';

/**
 * GET /developers/openapi.json: the Flizy Pay API's OpenAPI 3.1 document
 * (docs-site/openapi.json, through web/lib/generated/devDocs.json), for
 * client generators and API tools. Built once; public, like the docs.
 */
export const dynamic = 'force-static';

export function GET() {
  return new Response(`${JSON.stringify(OPENAPI, null, 2)}\n`, {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
  });
}
