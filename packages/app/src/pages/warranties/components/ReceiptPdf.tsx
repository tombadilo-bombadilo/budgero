import { useLingui } from '@lingui/react/macro';
import { FileText, Trash2 } from 'lucide-react';
import { Button } from '@shared/ui/button';

interface ReceiptPdfProps {
  /** Unknown for a PDF saved earlier. */
  fileName?: string;
  onRemove: () => void;
}

/** The attached PDF in the warranty form (photos show a preview instead). */
export function ReceiptPdf({ fileName, onRemove }: ReceiptPdfProps) {
  const { t } = useLingui();
  return (
    <div className="flex items-center gap-2 rounded-lg border py-2 pr-2 pl-3">
      <FileText className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1 truncate text-sm">{fileName ?? t`PDF receipt`}</span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="h-8 w-8"
        aria-label={t`Remove receipt`}
        onClick={onRemove}
      >
        <Trash2 className="h-4 w-4 text-destructive" />
      </Button>
    </div>
  );
}
