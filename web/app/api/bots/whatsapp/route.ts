import { NextResponse } from 'next/server';
import { botWaMeUrl } from '../../../../lib/botPublic';

/**
 * GET /api/bots/whatsapp: opens a WhatsApp chat with the Flizy bot. The public
 * pages link here instead of to wa.me, so the bot's number is never in their
 * HTML for a scraper to collect; it is read on the server and only reaches
 * someone who clicks. It only ever redirects to wa.me, or to the guide when no
 * number is configured.
 */
export function GET(req: Request) {
  const to = botWaMeUrl();
  const target = to && to.startsWith('https://wa.me/') ? to : new URL('/how-it-works', req.url).toString();
  const res = NextResponse.redirect(target, 302);
  res.headers.set('Cache-Control', 'no-store');
  res.headers.set('X-Robots-Tag', 'noindex');
  return res;
}
