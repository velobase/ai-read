import { requireNativeModule, type EventSubscription } from 'expo-modules-core';

export type PendingDocument = {
  id: string;
  name: string;
  /** App-owned copy only. Never the originating app's security-scoped URL. */
  uri: string;
  size: number;
  /** Unix time in milliseconds. */
  createdAt: number;
};

export type DocumentInboxError = 'limit' | 'unsupported' | 'read';

type NativeDocuments = {
  version: number;
  listPending(): Promise<PendingDocument[]>;
  /** Removes only this inbox copy, after successful import or explicit inbox removal. */
  dismiss(id: string): Promise<void>;
  takeError(): Promise<DocumentInboxError | null>;
  addListener(event: 'inboxChanged', listener: () => void): EventSubscription;
};

const native = requireNativeModule<NativeDocuments>('ByPageDocuments');

export const listPending = (): Promise<PendingDocument[]> => native.listPending();
export const dismiss = (id: string): Promise<void> => native.dismiss(id);
export const takeError = (): Promise<DocumentInboxError | null> => native.takeError();
export const addListener = (event: 'inboxChanged', listener: () => void): EventSubscription =>
  native.addListener(event, listener);
