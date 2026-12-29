import { useCallback, useEffect, useRef } from 'react';
import { AppState, type ScrollViewInstance } from 'react-native';
import Storage from 'expo-sqlite/kv-store';
import type { FictionSave } from '@/api-client';

type Anchor = { head: string; turn: string; offset: number };

function load(key: string, head: string): Anchor {
  try {
    const value = Storage.getItemSync(key);
    if (value) {
      const anchor = JSON.parse(value) as Anchor;
      if (anchor.head === head && typeof anchor.turn === 'string' && Number.isFinite(anchor.offset))
        return anchor;
    }
  } catch (cause) {
    console.error('fiction.position.read', cause);
  }
  return { head, turn: head, offset: 0 };
}

// Keep the actual viewport separate from the saved branch head. A fresh turn
// lands at its first paragraph once, even if more text streams in below it.
export function useFictionPosition(save: FictionSave, focusChoices: boolean) {
  const key = 'fiction-position:' + save.id;
  const scroll = useRef<ScrollViewInstance>(null);
  const y = useRef(0);
  const offsets = useRef(new Map<string, number>());
  const target = useRef<Anchor | null>(null);
  const initialized = useRef(false);
  if (!initialized.current) {
    target.current = focusChoices
      ? { head: save.headId, turn: 'choices', offset: 0 }
      : load(key, save.headId);
    initialized.current = true;
  }
  const head = useRef(save.headId);
  head.current = save.headId;
  const persist = useCallback(() => {
    if (target.current || !offsets.current.size) return;
    let turn = '';
    let start = -1;
    for (const [id, origin] of offsets.current) {
      if (origin <= y.current + 1 && origin > start) {
        start = origin;
        turn = id;
      }
    }
    if (!turn) return;
    try {
      Storage.setItemSync(
        key,
        JSON.stringify({ head: head.current, turn, offset: Math.max(0, y.current - start) }),
      );
    } catch (cause) {
      console.error('fiction.position.write', cause);
    }
  }, [key]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') persist();
    });
    return () => {
      sub.remove();
      persist();
    };
  }, [persist]);

  function layout(id: string, origin: number) {
    if (id !== 'pending' && id !== 'choices') offsets.current.set(id, origin);
    if (target.current?.turn !== id) return;
    const top = origin + target.current.offset;
    target.current = null;
    y.current = top;
    scroll.current?.scrollTo({ y: top, animated: id === 'pending' });
  }
  function begin() {
    target.current = { head: head.current, turn: 'pending', offset: 0 };
  }
  return { scroll, layout, begin, y, persist };
}
