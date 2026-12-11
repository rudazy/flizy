/**
 * The business profile's fields and limits, shared by the server
 * (web/lib/businessProfile.ts) and Account > Business. No imports, so the
 * browser can load it. The limits match the database checks in
 * 20261211130000_business_profile.sql.
 */

export const BUSINESS_CATEGORIES = ['food', 'retail', 'online_shop', 'services', 'digital', 'freelance', 'education', 'health', 'other'] as const;
export type BusinessCategory = (typeof BUSINESS_CATEGORIES)[number];

export const NAME_MIN = 2;
export const NAME_MAX = 50;
export const DESCRIPTION_MAX = 160;
export const CONTACT_MAX = 80;
export const LOGO_MAX_BYTES = 512 * 1024;

export type BusinessProfile = {
  name: string | null;
  category: BusinessCategory | null;
  description: string | null;
  contact: string | null;
  country: string | null;
  /** /api/business/logo/{file}, or null. */
  logoUrl: string | null;
  verification: 'unverified' | 'verified';
};

/** Why a profile save was refused: a key the panel words in the reader's language. */
export type ProfileProblem = 'name' | 'category' | 'description' | 'contact' | 'characters';

/** What a customer sees of a business on its pay page: never the contact or the verification status. */
export type PublicBusiness = {
  name: string;
  category: BusinessCategory | null;
  /** /api/business/logo/{file}, or null. */
  logoUrl: string | null;
};
