import { create } from 'zustand';
import type { BankSyncResult } from './run-bank-sync';

export type BankSyncProgressPhase = 'starting' | 'fetching' | 'importing' | 'done' | 'error';

export type BankSyncProgressStatus = 'idle' | 'running' | 'success' | 'error' | 'partial';

export type BankSyncTrigger = 'manual' | 'auto' | 'link';

export interface BankSyncProgressEvent {
  phase: BankSyncProgressPhase;
  current: number;
  total: number;
  accountName?: string;
  provider?: string;
  imported?: number;
  reviews?: number;
  errors?: string[];
  trigger?: BankSyncTrigger;
}

export interface BankSyncProgressState {
  status: BankSyncProgressStatus;
  phase: BankSyncProgressPhase;
  current: number;
  total: number;
  accountName?: string;
  provider?: string;
  imported: number;
  reviews: number;
  errors: string[];
  trigger?: BankSyncTrigger;
  applyEvent: (event: BankSyncProgressEvent) => void;
  finish: (result: BankSyncResult, trigger?: BankSyncTrigger) => void;
  fail: (message: string, trigger?: BankSyncTrigger) => void;
  dismiss: () => void;
}

const idle: Omit<BankSyncProgressState, 'applyEvent' | 'finish' | 'fail' | 'dismiss'> = {
  status: 'idle',
  phase: 'starting',
  current: 0,
  total: 0,
  accountName: undefined,
  provider: undefined,
  imported: 0,
  reviews: 0,
  errors: [],
  trigger: undefined,
};

export const useBankSyncProgressStore = create<BankSyncProgressState>((set) => ({
  ...idle,
  applyEvent: (event) =>
    set((state) => ({
      status: event.phase === 'error' ? 'error' : 'running',
      phase: event.phase,
      current: event.current,
      total: event.total,
      accountName: event.accountName ?? state.accountName,
      provider: event.provider ?? state.provider,
      imported: event.imported ?? state.imported,
      reviews: event.reviews ?? state.reviews,
      errors: event.errors ?? state.errors,
      trigger: event.trigger ?? state.trigger,
    })),
  finish: (result, trigger) =>
    set((state) => ({
      status: result.errors.length
        ? result.imported > 0 || result.reviews > 0
          ? 'partial'
          : 'error'
        : 'success',
      phase: result.errors.length && !result.imported && !result.reviews ? 'error' : 'done',
      current: state.total || state.current,
      total: state.total,
      imported: result.imported,
      reviews: result.reviews,
      errors: result.errors,
      trigger: trigger ?? state.trigger,
    })),
  fail: (message, trigger) =>
    set((state) => ({
      status: 'error',
      phase: 'error',
      errors: [message],
      trigger: trigger ?? state.trigger,
    })),
  dismiss: () => set({ ...idle }),
}));
