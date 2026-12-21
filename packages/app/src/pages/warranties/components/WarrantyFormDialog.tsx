import { Trans, useLingui } from '@lingui/react/macro';
import type React from 'react';
import { useId } from 'react';
import { formatDate as format } from '@shared/lib/date-format';
import { Button } from '@shared/ui/button';
import { Input } from '@shared/ui/input';
import { Label } from '@shared/ui/label';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@shared/ui/dialog';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@shared/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@shared/ui/popover';
import { MonthYearCalendar } from '@shared/ui/MonthYearCalendar';
import { Textarea } from '@shared/ui/textarea';
import { Calendar as CalendarIcon, Check, ChevronsUpDown, X } from 'lucide-react';
import { cn } from '@shared/lib/utils';
import { ReceiptDropzone } from '@features/ai/ui/receipt-scanner/ReceiptDropzone';
import { ReceiptPreview } from '@features/ai/ui/receipt-scanner/ReceiptPreview';
import { CameraActions } from '@features/ai/ui/receipt-scanner/ScanActions';
import { toDecimal } from '@budgero/core/browser';
import type { GetAllTransactions, Warranty } from '@budgero/core/browser';
import { RECEIPT_ACCEPT, isPdfFile, isPdfReceipt } from '../receipt-file';
import { ReceiptPdf } from './ReceiptPdf';

export interface FormState {
  name: string;
  expiresAt: string;
  amount: string;
  transactionId: string; // '' = none
  notes: string;
  receiptFile: File | null;
  existingReceipt: Uint8Array | null;
}

interface WarrantyFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingWarranty: Warranty | null;
  form: FormState;
  setForm: React.Dispatch<React.SetStateAction<FormState>>;
  submitting: boolean;
  onSubmit: () => void;

  expiresAtDate: Date | null;
  datePickerOpen: boolean;
  setDatePickerOpen: (open: boolean) => void;
  onDateSelect: (date: Date | undefined) => void;

  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onFileSelect: (e: React.ChangeEvent<HTMLInputElement>) => void;
  receiptPreviewUrl: string | null;
  onRemoveReceipt: () => void;
  onReceiptDrop: (e: React.DragEvent<HTMLDivElement>) => void;
  onReceiptDragOver: (e: React.DragEvent<HTMLDivElement>) => void;

  cameraActive: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  onStartCamera: () => void;
  onStopCamera: () => void;
  onCapturePhoto: () => void;

  txComboboxOpen: boolean;
  setTxComboboxOpen: (open: boolean) => void;
  selectedTxLabel: string;
  recentTransactions: GetAllTransactions[];
  formatTxLabel: (tx: GetAllTransactions) => string;
}

/** Add/edit dialog for a warranty (matches the accounts convention). */
export function WarrantyFormDialog({
  open,
  onOpenChange,
  editingWarranty,
  form,
  setForm,
  submitting,
  onSubmit,
  expiresAtDate,
  datePickerOpen,
  setDatePickerOpen,
  onDateSelect,
  fileInputRef,
  onFileSelect,
  receiptPreviewUrl,
  onRemoveReceipt,
  onReceiptDrop,
  onReceiptDragOver,
  cameraActive,
  videoRef,
  canvasRef,
  onStartCamera,
  onStopCamera,
  onCapturePhoto,
  txComboboxOpen,
  setTxComboboxOpen,
  selectedTxLabel,
  recentTransactions,
  formatTxLabel,
}: WarrantyFormDialogProps) {
  const { t } = useLingui();

  const hasPdf = form.receiptFile
    ? isPdfFile(form.receiptFile)
    : Boolean(form.existingReceipt && isPdfReceipt(form.existingReceipt));

  const fieldIdBase = useId();
  const nameId = `${fieldIdBase}-name`;
  const expiryId = `${fieldIdBase}-expiry`;
  const amountId = `${fieldIdBase}-amount`;
  const transactionId = `${fieldIdBase}-transaction`;
  const notesId = `${fieldIdBase}-notes`;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md max-h-[90dvh] flex flex-col">
        <DialogHeader>
          <DialogTitle>{editingWarranty ? t`Edit Warranty` : t`Add Warranty`}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-4 py-2 overflow-y-auto flex-1 min-h-0">
          <div>
            <Label htmlFor={nameId} className="text-sm font-medium mb-1 block">
              <Trans>Name *</Trans>
            </Label>
            <Input
              id={nameId}
              value={form.name}
              onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
              placeholder={t`e.g. Laptop Warranty`}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor={expiryId} className="text-sm font-medium mb-1 block">
                <Trans>Expiry Date *</Trans>
              </Label>
              <Popover open={datePickerOpen} onOpenChange={setDatePickerOpen}>
                <PopoverTrigger asChild>
                  <Button
                    id={expiryId}
                    variant="outline"
                    className="w-full justify-start text-left font-normal"
                  >
                    <CalendarIcon className="mr-2 h-4 w-4" />
                    {expiresAtDate ? format(expiresAtDate, 'PP') : t`Select`}
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  sheetTitle={<Trans>Date</Trans>}
                  className="w-auto p-0"
                  align="start"
                  modal
                >
                  <MonthYearCalendar
                    selected={expiresAtDate ?? undefined}
                    onSelect={onDateSelect}
                    defaultMonth={
                      expiresAtDate
                        ? new Date(expiresAtDate.getFullYear(), expiresAtDate.getMonth())
                        : new Date()
                    }
                  />
                </PopoverContent>
              </Popover>
            </div>
            <div>
              <Label htmlFor={amountId} className="text-sm font-medium mb-1 block">
                <Trans>Amount</Trans>
              </Label>
              <Input
                id={amountId}
                type="number"
                min="0"
                step="0.01"
                value={form.amount}
                onChange={(e) => setForm((p) => ({ ...p, amount: e.target.value }))}
                placeholder="0.00"
              />
            </div>
          </div>
          <div>
            {/* Caption, not a <label>: the control below is a dropzone/camera composite. */}
            <span className="text-sm font-medium mb-1 block">
              <Trans>Receipt (photo or PDF)</Trans>
            </span>
            <canvas ref={canvasRef} className="hidden" />
            <input
              ref={fileInputRef}
              type="file"
              accept={RECEIPT_ACCEPT}
              onChange={onFileSelect}
              className="hidden"
            />
            {cameraActive ? (
              <div className="space-y-3">
                <div className="relative rounded-lg overflow-hidden bg-black">
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    className="w-full max-h-[300px] object-contain"
                  />
                </div>
                <CameraActions onCancel={onStopCamera} onCapture={onCapturePhoto} />
              </div>
            ) : hasPdf ? (
              <ReceiptPdf fileName={form.receiptFile?.name} onRemove={onRemoveReceipt} />
            ) : receiptPreviewUrl ? (
              <ReceiptPreview
                imagePreview={receiptPreviewUrl}
                fileName={form.receiptFile?.name}
                onRemove={onRemoveReceipt}
              />
            ) : (
              <ReceiptDropzone
                onDrop={onReceiptDrop}
                onDragOver={onReceiptDragOver}
                onStartCamera={onStartCamera}
                onBrowseFiles={() => fileInputRef.current?.click()}
                dropHint={<Trans>Or drag and drop an image or PDF here</Trans>}
              />
            )}
          </div>
          <div>
            <Label htmlFor={transactionId} className="text-sm font-medium mb-1 block">
              <Trans>Link to Transaction</Trans>
            </Label>
            <Popover open={txComboboxOpen} onOpenChange={setTxComboboxOpen} modal>
              <PopoverTrigger asChild>
                <Button
                  id={transactionId}
                  variant="outline"
                  role="combobox"
                  aria-expanded={txComboboxOpen}
                  className={cn(
                    'w-full justify-between text-left font-normal',
                    !form.transactionId && 'text-muted-foreground'
                  )}
                >
                  <span className="truncate">{selectedTxLabel || t`None`}</span>
                  <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                </Button>
              </PopoverTrigger>
              <PopoverContent
                sheet="list"
                sheetTitle={t`Transaction`}
                className="w-[var(--radix-popover-trigger-width)] p-0"
                align="start"
              >
                <Command loop>
                  <CommandInput placeholder={t`Search transactions...`} />
                  <CommandList>
                    <CommandEmpty>
                      <Trans>No transactions found.</Trans>
                    </CommandEmpty>
                    {form.transactionId && (
                      <CommandGroup heading={t`Actions`}>
                        <CommandItem
                          value="__clear__"
                          onSelect={() => {
                            setForm((p) => ({ ...p, transactionId: '' }));
                            setTxComboboxOpen(false);
                          }}
                        >
                          <Trans>
                            <X className="h-4 w-4 mr-2" />
                            Clear selection
                          </Trans>
                        </CommandItem>
                      </CommandGroup>
                    )}
                    <CommandGroup heading={t`Transactions`}>
                      {recentTransactions.map((tx) => {
                        const label = formatTxLabel(tx);
                        const isSelected = form.transactionId === String(tx.ID);
                        return (
                          <CommandItem
                            key={tx.ID}
                            value={label}
                            onSelect={() => {
                              const txAmount =
                                tx.OutflowConverted > 0 ? tx.OutflowConverted : tx.InflowConverted;
                              setForm((p) => ({
                                ...p,
                                transactionId: String(tx.ID),
                                // Form amount is a decimal string; stored flows are milliunits.
                                amount: txAmount > 0 ? String(toDecimal(txAmount)) : p.amount,
                              }));
                              setTxComboboxOpen(false);
                            }}
                          >
                            <Check
                              className={cn(
                                'h-4 w-4 mr-2',
                                isSelected ? 'opacity-100' : 'opacity-0'
                              )}
                            />
                            <span className="truncate">{label}</span>
                          </CommandItem>
                        );
                      })}
                    </CommandGroup>
                  </CommandList>
                </Command>
              </PopoverContent>
            </Popover>
          </div>
          <div>
            <Label htmlFor={notesId} className="text-sm font-medium mb-1 block">
              <Trans>Notes</Trans>
            </Label>
            <Textarea
              id={notesId}
              value={form.notes}
              onChange={(e) => setForm((p) => ({ ...p, notes: e.target.value }))}
              placeholder={t`Optional notes about the warranty...`}
              rows={3}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button onClick={onSubmit} disabled={submitting}>
            {submitting ? t`Saving...` : editingWarranty ? t`Update` : t`Create`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
