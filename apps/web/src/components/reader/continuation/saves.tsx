'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n/provider';
import Link from 'next/link';
import { Check, ChevronRight, LoaderCircle, RotateCcw } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import type { FictionSave, FictionTurn } from '@/api-client/fiction';
import { fiction, Issue, savePath, usePendingRequest } from './common';
import styles from './continuation.module.css';

export function Saves({
  current,
  canRestart,
  saves,
  from,
  close,
  renamed,
}: {
  current: FictionSave;
  canRestart: boolean;
  saves: FictionSave[];
  from?: FictionTurn;
  close: () => void;
  renamed: (save: FictionSave) => void;
}) {
  const { t, date } = useI18n();
  const router = useRouter();
  const [name, setName] = useState(from ? '' : current.name);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState<unknown>();
  const pending = usePendingRequest();

  async function submit(restart = false) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setBusy(true);
    setIssue(null);
    try {
      if (from || (restart && canRestart && !current.source)) {
        const branch = from
          ? await fiction.fork(current.id, from.id, name.trim(), signal)
          : await fiction.startStory(current.storyId, current.language, signal);
        if (!signal.aborted) router.push(savePath(branch.save));
      } else {
        const save = await fiction.rename(current.id, name.trim(), signal);
        if (!signal.aborted) {
          renamed(save);
          close();
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      pending.current = null;
      setIssue(error);
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent className={styles.modal} showCloseButton={!busy}>
        <DialogTitle className="font-serif text-xl font-semibold">
          {from ? t('从这里创建分支') : current.source ? t('续写存档') : t('我的故事线')}
        </DialogTitle>
        <DialogDescription className="mt-2 text-sm leading-relaxed">
          {from
            ? t('新分支会保留到这里为止的内容，原存档不变。')
            : current.source
              ? t('每次续写后自动保存。')
              : t('每次行动后自动保存。重新开始会保留原存档。')}
        </DialogDescription>
        {from && (
          <blockquote className="mt-5 line-clamp-3 whitespace-pre-line font-serif leading-relaxed">
            {from.content}
          </blockquote>
        )}
        <form
          className="my-6"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <label className="text-sm font-medium" htmlFor="save-name">
            {t('存档名称')}
          </label>
          <div className="mt-1.5 flex gap-2">
            <input
              id="save-name"
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoFocus={!!from}
              disabled={busy}
              required
              className="min-w-0 flex-1 rounded-lg border px-3"
            />
            <button
              className={styles.primary}
              disabled={busy || !name.trim() || (!from && name.trim() === current.name)}
            >
              {busy ? <LoaderCircle size={17} className="animate-spin" /> : <Check size={17} />}
              {from ? t('创建') : t('保存')}
            </button>
          </div>
        </form>
        {!!issue && <Issue error={issue} returnTo={savePath(current)} />}
        {!from && (
          <>
            {saves.map((save) => {
              const active = save.id === current.id;
              const row = (
                <>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{save.name}</p>
                    <p className="mt-1 truncate text-sm">{save.preview}</p>
                    <p className="mt-1 text-xs">
                      {save.ended && t('已完结') + ' · '}
                      {date(save.updatedAt, { dateStyle: 'medium', timeStyle: 'short' })}
                    </p>
                  </div>
                  {active ? <Check aria-hidden size={18} /> : <ChevronRight size={18} />}
                </>
              );
              return active || busy ? (
                <div key={save.id} className={styles.saved} aria-current={active}>
                  {row}
                </div>
              ) : (
                <Link key={save.id} className={styles.saved} href={savePath(save)}>
                  {row}
                </Link>
              );
            })}
            {canRestart && !current.source && (
              <button
                className={styles.textButton}
                disabled={busy}
                onClick={() => void submit(true)}
              >
                <RotateCcw size={16} /> {t('从头开始')}
              </button>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
