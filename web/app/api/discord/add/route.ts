/**
 * GET /api/discord/add?to=server|account: sends the browser to Discord to add
 * Flizy to a server or to the person's own account (web/lib/discordInstall.ts).
 *
 * A redirect, so the page's buttons stay plain links and the client id is read
 * here, on the server. It only ever goes to discord.com. Answers 400 for
 * anything but the two targets, and 503 while Discord is not configured.
 */

import { NextResponse } from 'next/server';
import { discordInstallUrl } from '../../../../lib/discordInstall.ts';

export async function GET(req: Request) {
  const to = new URL(req.url).searchParams.get('to');
  if (to !== 'server' && to !== 'account') {
    return NextResponse.json({ error: 'Choose server or account.' }, { status: 400 });
  }
  const url = discordInstallUrl(to, process.env.DISCORD_OAUTH_CLIENT_ID);
  if (!url) return NextResponse.json({ error: 'Adding Flizy to Discord is not available right now.' }, { status: 503 });
  return NextResponse.redirect(url, 302);
}
