'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n/provider';
import Link from 'next/link';
import { Check, ChevronRight, LoaderCircle, RotateCcw } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import type { FictionSave, FictionTurn } from '@/api-client/fiction';
import {
  fiction,
  Issue,
  progressLabel,
  readerPath,
  useFictionLocale,
  usePendingRequest,
} from './common';
import styles from './fiction.module.css';

export function Saves({
  current,
  saves,
  from,
  close,
  renamed,
}: {
  current: FictionSave;
  saves: FictionSave[];
  from?: FictionTurn;
  close: () => void;
  renamed: (save: FictionSave) => void;
}) {
  const { zh, say } = useFictionLocale();
  const { date } = useI18n();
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
      if (restart || from) {
        const branch = from
          ? await fiction.fork(current.id, from.id, name.trim(), signal)
          : await fiction.start(current.storyId, current.language, signal);
        if (!signal.aborted) router.push(readerPath(branch.save.id));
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
          {from
            ? say('从这里重新选择', 'Choose a different path')
            : say('分支存档', 'Saved storylines')}
        </DialogTitle>
        <DialogDescription className="mt-2 text-sm leading-relaxed">
          {from
            ? say(
                '新分支会保留此前的经历，原来的故事线不受影响。',
                'Start a new branch with everything that happened up to this point. Your current path stays saved.',
              )
            : say(
                '每次选择后自动保存。重新开始会创建一条独立的故事线。',
                'Your story saves after every choice. Starting over creates a separate storyline.',
              )}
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
            {from ? say('新分支名称', 'New branch name') : say('当前存档', 'Current storyline')}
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
              {from ? say('创建分支', 'Create') : say('改名', 'Rename')}
            </button>
          </div>
        </form>
        {!!issue && <Issue error={issue} />}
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
                      {progressLabel(save, zh)} ·{' '}
                      {date(save.updatedAt, { dateStyle: 'medium', timeStyle: 'short' })}
                    </p>
                  </div>
                  {active ? (
                    <Check aria-label={say('当前', 'Current')} size={18} />
                  ) : (
                    <ChevronRight size={18} />
                  )}
                </>
              );
              return active || busy ? (
                <div key={save.id} className={styles.saved} aria-current={active}>
                  {row}
                </div>
              ) : (
                <Link key={save.id} className={styles.saved} href={readerPath(save.id)}>
                  {row}
                </Link>
              );
            })}
            <button className={styles.textButton} disabled={busy} onClick={() => void submit(true)}>
              <RotateCcw size={16} />
              {say('从头开始', 'Start over')}
            </button>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
