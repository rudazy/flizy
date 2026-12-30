import { onrampClosed, onrampNotFound } from '../../../../lib/onramp/gate';

/**
 * Every /api/onramp/* path, webhooks included, while nothing is built behind
 * it. Off (the default), the gate answers 404 before anything is read. On,
 * there is still no endpoint, so it is a 404 too. Real endpoints get their own
 * route files, each opening with the same gate (test/onrampDormant.test.js).
 */

export const dynamic = 'force-dynamic';

function closed(): Response {
  return onrampClosed() ?? onrampNotFound();
}

export function GET(): Response {
  return closed();
}

export function HEAD(): Response {
  return closed();
}

export function OPTIONS(): Response {
  return closed();
}

export function POST(): Response {
  return closed();
}

export function PUT(): Response {
  return closed();
}

export function PATCH(): Response {
  return closed();
}

export function DELETE(): Response {
  return closed();
}
