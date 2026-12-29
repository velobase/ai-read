'use client';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { useIdentity } from './identity-provider';
import { initialSyncStatus, startSync, type SyncStatus } from '@/lib/sync-client';
const Context = createContext<SyncStatus>(initialSyncStatus);
export function SyncProvider({ children }: { children: ReactNode }) {
  const { user } = useIdentity();
  // The Android authorization page is only an account handoff. Opening it
  // must not start a browser library sync in the system tab.
  const authorizing = usePathname() === '/android-login';
  const [status, setStatus] = useState(initialSyncStatus);
  useEffect(() => {
    if (!user || authorizing) {
      setStatus(initialSyncStatus);
      return;
    }
    return startSync(user.id, setStatus);
  }, [user?.id, authorizing]);
  return <Context.Provider value={status}>{children}</Context.Provider>;
}
export const useSync = () => useContext(Context);
export const syncNow = () => window.dispatchEvent(new Event('ai-read-sync-now'));
