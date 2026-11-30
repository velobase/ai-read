import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { LibraryLease } from '../adapters/library-scope';
import { LibraryControllerContext } from '../library-controller';

/**
 * Coordinates one owner's overlay sheet state without serial native Modal queues.
 * Switching panels happens immediately; revoking the library lease clears any active sheet.
 */
export function useSheetPresentation<T extends string>({
  library,
}: {
  library: LibraryLease;
  group?: (sheet: T) => string;
}) {
  const controller = useContext(LibraryControllerContext);
  const blocked = !!controller?.blocked;
  const [state, setState] = useState<{ sheet: T | null; owner: LibraryLease | null }>({
    sheet: null,
    owner: null,
  });
  const stateRef = useRef(state);
  stateRef.current = state;
  const input = useRef({ library, blocked });
  input.current = { library, blocked };

  const visible =
    !blocked && state.sheet !== null && state.owner === library && library.isCurrent();

  useLayoutEffect(() => {
    const clear = () => {
      if (stateRef.current.sheet !== null) setState({ sheet: null, owner: null });
    };
    if (blocked || !library.isCurrent() || (stateRef.current.owner && stateRef.current.owner !== library))
      clear();
    library.signal.addEventListener('abort', clear);
    return () => library.signal.removeEventListener('abort', clear);
  }, [library, blocked]);

  const request = useCallback(
    (next: T | null) => {
      if (next === null) {
        setState({ sheet: null, owner: null });
        return;
      }
      if (input.current.blocked || !input.current.library.isCurrent()) return;
      setState({ sheet: next, owner: input.current.library });
    },
    [],
  );

  const noop = useCallback(() => {}, []);

  return {
    sheet: visible ? state.sheet : null,
    desiredSheet: visible ? state.sheet : null,
    visible,
    request,
    onShow: noop,
    onDismiss: noop,
  };
}
