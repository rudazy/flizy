import { randomBytes } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CLIENT_ERROR_MESSAGE, logApiError } from './apiError.ts';
import { sniffBackground } from './accountBackground.ts';
import { hasControlChars } from './sanitize.ts';
import {
  BUSINESS_CATEGORIES,
  CONTACT_MAX,
  DESCRIPTION_MAX,
  LOGO_MAX_BYTES,
  NAME_MAX,
  NAME_MIN,
  type BusinessCategory,
  type BusinessProfile,
  type ProfileProblem,
  type PublicBusiness,
} from './businessProfileFields.ts';

export { BUSINESS_CATEGORIES, LOGO_MAX_BYTES, type BusinessProfile, type ProfileProblem };

/**
 * The business profile (Merchant Mode slice 1): what a customer sees of a
 * business. Set by the account's owner from Account > Business while the
 * business switch is on (accounts.is_business); stored on accounts
 * (migration 20261211130000_business_profile.sql).
 *
 * Every field is optional. Text is checked at the door: no control or bidi
 * characters (a stored value is the one every screen shows), lengths as the
 * database checks them, the category from a fixed list. The verification
 * status is never written here: it stays 'unverified' until a real
 * verification step exists, and no screen shows a verified badge.
 *
 * The logo is a WebP, JPEG or PNG (never SVG) of at most 512 KB, sniffed from
 * its bytes the way backgrounds are (web/lib/accountBackground.ts), stored in
 * the private business-logos bucket under 32 random hex characters, and
 * streamed only while it is the current logo of a business
 * (/api/business/logo/[file]).
 */

export const LOGO_PATH_RE = /^[a-f0-9]{32}\.(webp|jpg|png)$/;
const BUCKET = 'business-logos';

export const PROFILE_SELECT =
  'is_business, business_name, business_category, business_description, business_logo_path, business_contact, business_verification_status, default_country_iso';

export type ProfileRow = {
  is_business?: boolean | null;
  business_name?: string | null;
  business_category?: string | null;
  business_description?: string | null;
  business_logo_path?: string | null;
  business_contact?: string | null;
  business_verification_status?: string | null;
  default_country_iso?: string | null;
};

export function profileOf(row: ProfileRow | null): BusinessProfile {
  const category = BUSINESS_CATEGORIES.includes(row?.business_category as BusinessCategory) ? (row?.business_category as BusinessCategory) : null;
  const path = row?.business_logo_path && LOGO_PATH_RE.test(row.business_logo_path) ? row.business_logo_path : null;
  return {
    name: row?.business_name || null,
    category,
    description: row?.business_description || null,
    contact: row?.business_contact || null,
    country: row?.default_country_iso || null,
    logoUrl: path ? `/api/business/logo/${path}` : null,
    verification: row?.business_verification_status === 'verified' ? 'verified' : 'unverified',
  };
}

/**
 * The profile fields to store from what the owner sent. An empty string
 * clears a field; a field left out is not touched.
 */
export function profilePatch(input: Record<string, unknown>): { ok: true; patch: Record<string, string | null> } | { ok: false; problem: ProfileProblem } {
  const patch: Record<string, string | null> = {};
  const text = (key: string): string | null | undefined => {
    if (!(key in input)) return undefined;
    const v = input[key];
    if (v == null) return null;
    if (typeof v !== 'string') return undefined;
    const t = v.replace(/\s+/g, ' ').trim();
    return t === '' ? null : t;
  };
  for (const key of ['name', 'description', 'contact'] as const) {
    const raw = input[key];
    if (typeof raw === 'string' && hasControlChars(raw.replace(/[\t ]/g, ''))) return { ok: false, problem: 'characters' };
  }
  const name = text('name');
  if (name !== undefined) {
    if (name !== null && (name.length < NAME_MIN || name.length > NAME_MAX)) return { ok: false, problem: 'name' };
    patch.business_name = name;
  }
  const description = text('description');
  if (description !== undefined) {
    if (description !== null && description.length > DESCRIPTION_MAX) return { ok: false, problem: 'description' };
    patch.business_description = description;
  }
  const contact = text('contact');
  if (contact !== undefined) {
    if (contact !== null && contact.length > CONTACT_MAX) return { ok: false, problem: 'contact' };
    patch.business_contact = contact;
  }
  if ('category' in input) {
    const c = input.category;
    if (c === null || c === '') patch.business_category = null;
    else if (typeof c === 'string' && BUSINESS_CATEGORIES.includes(c as BusinessCategory)) patch.business_category = c;
    else return { ok: false, problem: 'category' };
  }
  return { ok: true, patch };
}

type BucketApi = {
  upload: (path: string, body: Uint8Array, options: { contentType: string; upsert: boolean }) => Promise<{ error: { message?: string } | null }>;
  download: (path: string) => Promise<{ data: Blob | ArrayBuffer | Uint8Array | null; error: { message?: string } | null }>;
  remove: (paths: string[]) => Promise<{ error: { message?: string } | null }>;
};

function bucketOf(supabase: SupabaseClient): BucketApi {
  return supabase.storage.from(BUCKET) as unknown as BucketApi;
}

const CONTENT_TYPE = { webp: 'image/webp', jpeg: 'image/jpeg', png: 'image/png' } as const;

export type LogoDeps = { supabase: SupabaseClient; randomId?: () => string };
export type LogoResult = { status: number; body: { error?: string; logoUrl?: string | null } };

/**
 * Store a new logo for a business and drop the old file. The account must be
 * a business now; the caller has already checked the session and the rate
 * limit.
 */
export async function uploadLogo(deps: LogoDeps, accountId: string, bytes: Uint8Array | null): Promise<LogoResult> {
  if (!bytes || bytes.length === 0) return { status: 400, body: { error: 'Choose an image.' } };
  if (bytes.length > LOGO_MAX_BYTES) return { status: 400, body: { error: 'That image is too large.' } };
  const kind = sniffBackground(bytes);
  if (!kind) return { status: 400, body: { error: 'Use a WebP, JPEG or PNG image.' } };

  const { data: row, error: readErr } = await deps.supabase.from('accounts').select('is_business, business_logo_path').eq('id', accountId).maybeSingle();
  if (readErr) {
    logApiError('business logo', readErr);
    return { status: 500, body: { error: CLIENT_ERROR_MESSAGE } };
  }
  const current = row as { is_business?: boolean | null; business_logo_path?: string | null } | null;
  if (!current?.is_business) return { status: 409, body: { error: 'Turn Business on first.' } };
  // Taken now: the row is not read again after the write.
  const old = current.business_logo_path || null;

  const id = (deps.randomId || (() => randomBytes(16).toString('hex')))();
  const path = `${id}.${kind === 'jpeg' ? 'jpg' : kind}`;
  if (!LOGO_PATH_RE.test(path) || path.includes(accountId)) {
    logApiError('business logo', new Error('logo path was not a random id'));
    return { status: 500, body: { error: CLIENT_ERROR_MESSAGE } };
  }
  const bucket = bucketOf(deps.supabase);
  const uploaded = await bucket.upload(path, bytes, { contentType: CONTENT_TYPE[kind], upsert: false });
  if (uploaded.error) {
    logApiError('business logo', uploaded.error);
    return { status: 500, body: { error: CLIENT_ERROR_MESSAGE } };
  }
  const { error: writeErr } = await deps.supabase.from('accounts').update({ business_logo_path: path }).eq('id', accountId);
  if (writeErr) {
    await bucket.remove([path]);
    logApiError('business logo', writeErr);
    return { status: 500, body: { error: CLIENT_ERROR_MESSAGE } };
  }
  if (old && LOGO_PATH_RE.test(old) && old !== path) await bucket.remove([old]);
  return { status: 200, body: { logoUrl: `/api/business/logo/${path}` } };
}

/** Remove the business's logo, file and all. */
export async function removeLogo(deps: LogoDeps, accountId: string): Promise<LogoResult> {
  const { data: row, error } = await deps.supabase.from('accounts').select('business_logo_path').eq('id', accountId).maybeSingle();
  if (error) {
    logApiError('business logo', error);
    return { status: 500, body: { error: CLIENT_ERROR_MESSAGE } };
  }
  const old = (row as { business_logo_path?: string | null } | null)?.business_logo_path || null;
  const { error: writeErr } = await deps.supabase.from('accounts').update({ business_logo_path: null }).eq('id', accountId);
  if (writeErr) {
    logApiError('business logo', writeErr);
    return { status: 500, body: { error: CLIENT_ERROR_MESSAGE } };
  }
  if (old && LOGO_PATH_RE.test(old)) await bucketOf(deps.supabase).remove([old]);
  return { status: 200, body: { logoUrl: null } };
}

/**
 * The logo file for /api/business/logo/[file]: only a well-formed name that
 * is the current logo of an open account that is a business now. Anything
 * else is 404, so a replaced logo, or one of a business that turned off or
 * closed, is not served.
 */
export async function readLogo(supabase: SupabaseClient, file: string): Promise<{ status: 200; bytes: Uint8Array; contentType: string } | { status: 404 }> {
  if (!LOGO_PATH_RE.test(file)) return { status: 404 };
  // A closed or deactivated account shows nothing, even before its row is purged.
  const { data, error } = await supabase
    .from('accounts')
    .select('id')
    .eq('business_logo_path', file)
    .eq('is_business', true)
    .is('deleted_at', null)
    .is('deactivated_at', null)
    .limit(1);
  if (error || !data || data.length === 0) return { status: 404 };
  const downloaded = await bucketOf(supabase).download(file);
  if (downloaded.error || !downloaded.data) return { status: 404 };
  const raw = downloaded.data;
  const bytes = raw instanceof Uint8Array ? raw : raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(await (raw as Blob).arrayBuffer());
  const kind = sniffBackground(bytes);
  if (!kind) return { status: 404 };
  return { status: 200, bytes, contentType: CONTENT_TYPE[kind] };
}

/**
 * A business as its pay page shows it, or null: only an open account with
 * Business on and a business name set. Never the contact or the verification
 * status. A read failure is null, so the pay page falls back to the account.
 */
export async function publicBusiness(supabase: SupabaseClient, accountId: string): Promise<PublicBusiness | null> {
  const { data, error } = await supabase
    .from('accounts')
    .select('is_business, business_name, business_category, business_logo_path, deleted_at, deactivated_at')
    .eq('id', accountId)
    .maybeSingle();
  if (error || !data) return null;
  const row = data as ProfileRow & { deleted_at?: string | null; deactivated_at?: string | null };
  if (!row.is_business || row.deleted_at || row.deactivated_at || !row.business_name) return null;
  const p = profileOf(row);
  return { name: row.business_name, category: p.category, logoUrl: p.logoUrl };
}
