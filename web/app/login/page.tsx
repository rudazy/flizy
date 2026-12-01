import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { pageMetadata } from '../../lib/seo';
import { localTitle } from '../../lib/i18n/server';
import { getAccountIdFromCookie } from '../../lib/cookies';
import { safeNext } from '../../lib/safeNext.ts';
import { LoginForm } from './LoginForm';
import { ExternalWalletProvider } from '../../components/ExternalWalletProvider';

export async function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    title: 'Log in to Flizy',
    tabTitle: await localTitle('title.login'),
    description:
      'Sign in to your Flizy account to manage trusted people, your unlock PIN, and the link code for WhatsApp or Telegram.',
    path: '/login',
  });
}

/** Already signed in: go where the link was headed instead of logging in twice. */
export default async function LoginPage(props: { searchParams: Promise<{ next?: string; door?: string }> }) {
  const searchParams = await props.searchParams;
  if (await getAccountIdFromCookie()) redirect(safeNext(searchParams?.next));
  // Email and password sign in on this page, in the form above the other options.
  // door=password is the same form, so an older link still lands here.
  // "Continue with Google" starts Google sign-in for an account that already
  // verified that email. A passkey says Coming soon. "Continue with a wallet"
  // connects the visitor's own wallet for wallet mode
  // (components/ExternalWalletProvider.tsx); it signs nobody in. The Privy
  // login door is not mounted.
  return (
    <ExternalWalletProvider>
      <LoginForm />
    </ExternalWalletProvider>
  );
}
