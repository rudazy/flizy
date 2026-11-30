'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { AppTopBar } from '../../../../../components/AppTopBar';
import { AppPage, AppSection } from '../../../../../components/AppSection';
import { LocalWhen } from '../../../../../components/LocalWhen';
import { ProfileLink } from '../../../../../components/ProfileLink';
import { useLocale } from '../../../../../components/LocaleProvider';

/**
 * Review entries and choose winners.
 *
 * Only reachable for the creator, and the API refuses anyone else on every call
 * regardless of what this page renders. Entries are not returned at all until the
 * task has closed, and never for a cancelled task, so the winner picker is only
 * rendered for a task under review.
 *
 * Finalising is one irreversible step, so it asks first and says exactly what is
 * about to happen.
 */

type Submission = {
  id: string;
  ref: number;
  username: string;
  url: string | null;
  text: string | null;
  verification: string;
  createdAt: string;
};

export default function ReviewPage() {
  const params = useParams<{ ref: string }>();
  const router = useRouter();
  const taskRef = Number(params?.ref);
  const { t, locale } = useLocale();
  // Read inside load, so a language change does not fetch the list again.
  const tRef = useRef(t);
  tRef.current = t;

  const [state, setState] = useState<string>('');
  const [winnersCount, setWinnersCount] = useState(0);
  const [subs, setSubs] = useState<Submission[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<{ winners: number; notified: number } | null>(null);
  const [cancelAsk, setCancelAsk] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  /**
   * Withdraw a live task. Rewards are not held by Flizy yet, so there is
   * nothing to refund; once rewards are locked up front, this must return them.
   */
  async function cancelTask() {
    if (cancelling) return;
    setCancelling(true);
    setError('');
    try {
      const res = await fetch(`/api/tasks/${taskRef}/cancel`, { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof body.error === 'string' ? body.error : t('review.errCancel'));
        return;
      }
      setCancelAsk(false);
      setState('cancelled');
    } catch {
      setError(t('review.errCancel'));
    } finally {
      setCancelling(false);
    }
  }

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await fetch(`/api/tasks/${taskRef}/submissions`);
      const body = await res.json();
      if (res.ok) {
        setSubs((body?.submissions || []) as Submission[]);
        setWinnersCount(Number(body?.winnersCount || 0));
        setState(String(body?.state || ''));
      } else if (/closes/i.test(String(body?.error || ''))) {
        // Still live. The list is withheld on purpose, so this is a status, not a failure.
        setState('live');
        setSubs([]);
        setError('');
      } else if (/cancelled/i.test(String(body?.error || ''))) {
        // Cancelled. The entries stay private for good, and there is nobody to pick.
        setState('cancelled');
        setSubs([]);
        setError('');
      } else {
        setError(body?.error || tRef.current('review.errLoad'));
        setSubs([]);
      }
    } catch {
      setError(tRef.current('review.errLoad'));
      setSubs([]);
    }
  }, [taskRef]);

  useEffect(() => {
    if (Number.isInteger(taskRef) && taskRef > 0) load();
  }, [taskRef, load]);

  function toggle(id: string) {
    setPicked((prev) => {
      if (prev.includes(id)) return prev.filter((p) => p !== id);
      if (prev.length >= winnersCount) return prev;
      return [...prev, id];
    });
  }

  async function finalize() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch(`/api/tasks/${taskRef}/winners`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          // Place comes from the order they were picked, which is the order shown
          // back to them in the confirmation.
          winners: picked.map((submissionId, i) => ({ submissionId, place: i + 1 })),
        }),
      });
      const body = await res.json();
      if (body?.ok) {
        setDone({ winners: Number(body.winners || 0), notified: Number(body.notified || 0) });
        router.refresh();
      } else {
        setError(body?.error || t('review.errPublish'));
      }
    } catch {
      setError(t('review.errPublishRetry'));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  if (done) {
    return (
      <AppPage lang={locale}>
        <AppTopBar title={t('review.title', { ref: String(taskRef) })} />
        <AppSection title={t('review.published')}>
          <div className="grid gap-2 text-sm text-muted">
            <p className="m-0">
              {done.winners === 1 ? t('review.publishedOne') : t('review.publishedMany', { n: String(done.winners) })}
              {' '}
              {done.notified > 0 ? t('review.told', { n: String(done.notified) }) : t('review.nobody')}
            </p>
            <Link href={`/tasks/${taskRef}`} className="btn btn-primary w-fit no-underline">
              {t('review.seePage')}
            </Link>
          </div>
        </AppSection>
      </AppPage>
    );
  }

  return (
    <AppPage lang={locale}>
      <AppTopBar title={t('review.title', { ref: String(taskRef) })} />

      {error ? <p className="alert alert-error">{error}</p> : null}
      {subs === null ? <p className="text-sm text-muted">{t('common.loading')}</p> : null}

      {state === 'live' ? (
        <AppSection title={t('review.stillLive')}>
          <div className="grid gap-2 text-sm text-muted">
            <p className="m-0">{t('review.stillLiveBody')}</p>
            <Link href={`/tasks/${taskRef}`} className="text-lime no-underline">
              {t('review.seePage')}
            </Link>
          </div>
        </AppSection>
      ) : null}

      {state === 'live' ? (
        <AppSection title={t('review.cancelTitle')}>
          {cancelAsk ? (
            <div className="grid gap-3 text-sm">
              <p className="m-0 text-paper">{t('review.cancelAsk', { ref: String(taskRef) })}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn btn-ghost" disabled={cancelling} onClick={() => setCancelAsk(false)}>
                  {t('review.keepLive')}
                </button>
                <button type="button" className="btn btn-primary" disabled={cancelling} onClick={() => void cancelTask()}>
                  {cancelling ? t('review.cancelling') : t('review.yesCancel')}
                </button>
              </div>
            </div>
          ) : (
            <div className="grid gap-3 text-sm text-muted">
              <p className="m-0">{t('review.mistake')}</p>
              <div>
                <button type="button" className="btn btn-ghost" onClick={() => setCancelAsk(true)}>
                  {t('review.cancelButton')}
                </button>
              </div>
            </div>
          )}
        </AppSection>
      ) : null}

      {subs && state === 'completed' ? (
        <AppSection title={t('review.finished')}>
          <p className="m-0 text-sm text-muted">
            {t('review.finishedBody')}{' '}
            <Link href={`/tasks/${taskRef}`} className="text-lime no-underline">
              {t('review.seePage')}
            </Link>
            .
          </p>
        </AppSection>
      ) : null}

      {state === 'cancelled' ? (
        <AppSection title={t('task.state.cancelled')}>
          <p className="m-0 text-sm text-muted">
            {t('review.cancelledBody')}{' '}
            <Link href={`/tasks/${taskRef}`} className="text-lime no-underline">
              {t('review.seePage')}
            </Link>
            .
          </p>
        </AppSection>
      ) : null}

      {subs && state === 'review' ? (
        <>
          <AppSection
            title={subs.length === 1 ? t('review.subsOne') : t('review.subsMany', { n: String(subs.length) })}
            helper={t('review.selectUpTo', { n: String(winnersCount) })}
          >
            {subs.length === 0 ? (
              <p className="m-0 text-sm text-muted">{t('review.none')}</p>
            ) : (
              <div className="grid gap-2">
                {subs.map((s) => {
                  const place = picked.indexOf(s.id);
                  return (
                    <div
                      key={s.id}
                      className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-2 last:border-0 last:pb-0"
                    >
                      <div className="min-w-0">
                        <p className="m-0 font-sans text-sm tracking-wide text-paper">
                          {t('task.submissionRef', { ref: String(s.ref) })}
                          {s.verification === 'x_verified' ? (
                            <span className="badge badge-lime ml-2">{t('review.postVerified')}</span>
                          ) : null}
                        </p>
                        <p className="m-0 text-sm text-muted">
                          <ProfileLink username={s.username} className="text-muted no-underline">
                            @{s.username}
                          </ProfileLink>
                        </p>
                        {s.url ? (
                          <a
                            className="m-0 text-xs text-lime no-underline hover:underline"
                            href={s.url}
                            target="_blank"
                            rel="noreferrer noopener nofollow"
                          >
                            {t('task.viewSubmission')}
                          </a>
                        ) : (
                          <p className="m-0 whitespace-pre-wrap text-xs text-muted">{s.text}</p>
                        )}
                        <p className="m-0 text-xs text-muted">
                          <LocalWhen iso={s.createdAt} kind="instant" />
                        </p>
                      </div>
                      <button
                        type="button"
                        className={place >= 0 ? 'btn btn-primary text-sm' : 'btn btn-ghost text-sm'}
                        onClick={() => toggle(s.id)}
                      >
                        {place >= 0 ? t('review.winnerN', { n: String(place + 1) }) : t('review.select')}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </AppSection>

          {picked.length > 0 ? (
            <AppSection title={t('review.selected', { n: String(picked.length) })}>
              {confirming ? (
                <div className="grid gap-3">
                  <p className="m-0 text-sm text-paper">
                    {picked.length === 1 ? t('review.publishOne') : t('review.publishMany', { n: String(picked.length) })}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button className="btn btn-primary" type="button" onClick={finalize} disabled={busy}>
                      {busy ? t('review.publishing') : t('review.yesPublish')}
                    </button>
                    <button
                      className="btn btn-ghost"
                      type="button"
                      onClick={() => setConfirming(false)}
                      disabled={busy}
                    >
                      {t('review.goBack')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="grid gap-3">
                  <ol className="m-0 grid list-decimal gap-1 pl-5 text-sm text-muted">
                    {picked.map((id) => {
                      const s = subs.find((x) => x.id === id);
                      return <li key={id}>{s ? t('review.pickRow', { ref: String(s.ref), username: s.username }) : id}</li>;
                    })}
                  </ol>
                  <button
                    className="btn btn-primary w-fit"
                    type="button"
                    onClick={() => setConfirming(true)}
                  >
                    {t('review.finalize')}
                  </button>
                </div>
              )}
            </AppSection>
          ) : null}
        </>
      ) : null}
    </AppPage>
  );
}


