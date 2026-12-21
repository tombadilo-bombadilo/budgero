import * as React from 'react';

export interface TransferConversionCallOptions {
  /** Called after the transfer conversion or link finishes successfully. */
  onSuccess?: () => void;
}

export interface BulkTransferCallOptions {
  /** Called with the converted transactions; skipped ones are not in the list. */
  onConverted?: (convertedIds: number[]) => void;
}

export interface TransferConversionActions {
  /**
   * Open the unified transfer flow for `transactionId`. When `counterpartAccountId`
   * is provided (e.g. from the payee picker), that account is pre-selected.
   */
  requestConversion: (
    transactionId: number,
    counterpartAccountId?: number,
    options?: TransferConversionCallOptions
  ) => void | Promise<void>;
  /** Open the unified transfer flow to link two existing transactions directly. */
  requestLinkPair: (
    primaryTransactionId: number,
    secondaryTransactionId: number,
    options?: TransferConversionCallOptions
  ) => void | Promise<void>;
  /** Preview and convert several transactions of one account at once. */
  requestBulkConversion: (
    accountId: number,
    transactionIds: number[],
    options?: BulkTransferCallOptions
  ) => void;
  /** Turn a transfer row back into a plain transaction. */
  requestUnlink: (transactionId: number) => void | Promise<void>;
}

const TransferConversionContext = React.createContext<TransferConversionActions | null>(null);

/** Provided by the transactions table; surfaces outside it simply offer no transfer choices. */
export const TransferConversionProvider = TransferConversionContext.Provider;

export function useTransferConversionActions(): TransferConversionActions | null {
  return React.useContext(TransferConversionContext);
}
