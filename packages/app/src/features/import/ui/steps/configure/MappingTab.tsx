import { Trans, useLingui } from '@lingui/react/macro';
/**
 * Mapping Tab
 *
 * "Column Mapping" tab of the configure step: column → field mapping, the
 * default-year escape hatch for yearless dates, skip-rows, manual header
 * selection (PDFs), and the raw-table / preview-table row-skip pickers.
 */

import * as React from 'react';

import { Checkbox } from '@shared/ui/checkbox';
import { Input } from '@shared/ui/input';
import { Label } from '@shared/ui/label';
import { Alert, AlertDescription } from '@shared/ui/alert';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@shared/ui/select';
import { AlertTriangle } from 'lucide-react';
import type {
  ParsedData,
  ColumnMapping,
  ImportConfig,
  RawTableData,
} from '@features/import/model/types';
import { dateStringLacksYear } from '@budgero/core/browser';
import {
  fieldsByColumn,
  readPreviewCell,
  type MappedField,
} from '@features/import/lib/preview-cell';
import { parseDateKey } from '@shared/lib/date-utils';
import { cn } from '@shared/lib/utils';
import { rowsFromHeader } from '@features/import/lib/pdf-header-rows';
import { useRegisterDisplay } from '@shared/contexts/RegisterDisplayContext';

interface SkipRowCheckboxProps {
  skipped: boolean;
  onClick: (e: React.MouseEvent) => void;
  onCheckedChange: (checked: boolean | 'indeterminate') => void;
}

function SkipRowCheckbox({ skipped, onClick, onCheckedChange }: SkipRowCheckboxProps) {
  const { t } = useLingui();

  return (
    <Checkbox
      className="mr-2 size-5 align-middle [&_svg]:size-4"
      aria-label={skipped ? t`Include this row in import` : t`Skip this row from import`}
      checked={!skipped}
      onClick={onClick}
      onCheckedChange={onCheckedChange}
    />
  );
}

interface PreviewValueProps {
  raw: string;
  /** What the column is imported as; undefined when it is not mapped. */
  fields: readonly MappedField[] | undefined;
  config: ImportConfig;
  numberFormat: Intl.NumberFormat;
  dateFormat: Intl.DateTimeFormat;
}

function PreviewValue({ raw, fields, config, numberFormat, dateFormat }: PreviewValueProps) {
  const { t } = useLingui();
  const cell = fields ? readPreviewCell(raw, fields, config) : null;
  const unreadable = cell?.kind === 'unreadable';
  return (
    <td
      className={cn(
        'max-w-32 truncate px-3 py-2',
        !cell && 'text-muted-foreground',
        cell?.kind === 'amount' && 'tabular-nums',
        unreadable && 'text-red-600 dark:text-red-400'
      )}
      title={unreadable ? t`Can't be read: ${raw}` : raw || undefined}
      data-unreadable={unreadable || undefined}
    >
      {cell?.kind === 'date'
        ? dateFormat.format(parseDateKey(cell.iso) ?? undefined)
        : cell?.kind === 'amount'
          ? numberFormat.format(cell.value)
          : raw || '—'}
    </td>
  );
}

interface MappingTabProps {
  parsedData: ParsedData | null;
  columnMapping: ColumnMapping;
  importConfig: ImportConfig;
  rawTableData: RawTableData | null;
  selectedHeaderIndex: number | null;
  skippedRowIndices: Set<number>;
  onColumnMappingChange: (mapping: ColumnMapping) => void;
  onImportConfigChange: (config: ImportConfig) => void;
  onToggleSkippedRow: (parsedRowIndex: number) => void;
  onSetSkippedRowsInRange: (indices: number[], shouldSkip: boolean) => void;
  onHeaderSelect: (index: number, headers: string[], rows: Record<string, string>[]) => void;
}

export function MappingTab({
  parsedData,
  columnMapping,
  importConfig,
  rawTableData,
  selectedHeaderIndex,
  skippedRowIndices,
  onColumnMappingChange,
  onImportConfigChange,
  onToggleSkippedRow,
  onSetSkippedRowsInRange,
  onHeaderSelect,
}: MappingTabProps) {
  const { t, i18n } = useLingui();
  // Times are imported only while the register shows them (Settings →
  // Appearance), so the Time column is offered only then.
  const { showTime } = useRegisterDisplay();
  const mappingFields: MappedField[] = [
    'date',
    ...(showTime ? (['time'] as const) : []),
    'amount',
    'inflow',
    'outflow',
    'payee',
    'memo',
    'account',
    'category',
  ];

  const fieldLabels: Record<MappedField, string> = {
    date: t`Date`,
    time: t`Time`,
    amount: t`Amount`,
    inflow: t`Inflow`,
    outflow: t`Outflow`,
    payee: t`Payee`,
    memo: t`Memo`,
    account: t`Account`,
    category: t`Category`,
  };
  const columnFields = React.useMemo(
    () => fieldsByColumn(showTime ? columnMapping : { ...columnMapping, time: undefined }),
    [columnMapping, showTime]
  );
  const numberFormat = new Intl.NumberFormat(i18n.locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 8,
  });

  // The month by name, so 03/04 read the wrong way round is easy to spot.
  const dateFormat = new Intl.DateTimeFormat(i18n.locale, { dateStyle: 'medium' });

  const handleColumnChange = (field: keyof ColumnMapping, value: string) => {
    onColumnMappingChange({
      ...columnMapping,
      [field]: value === 'none' ? undefined : value,
    });
  };

  // The raw table view (for PDFs) is sliced locally by `importConfig.skipRows`
  // so the user can drop garbage rows from the top without re-uploading.
  // For CSVs the parent re-parses on skipRows change, so `parsedData.rows`
  // is already post-skip — we don't slice it again here.
  const skipRows = Math.max(0, importConfig.skipRows ?? 0);
  const visibleRawRows = rawTableData?.allRows?.slice(skipRows) ?? [];

  // Suggested header index, remapped into the visible (post-skip) view.
  const visibleSuggestedHeaderIndex =
    typeof rawTableData?.suggestedHeaderIndex === 'number'
      ? Math.max(0, rawTableData.suggestedHeaderIndex - skipRows)
      : null;

  const handleHeaderRowSelect = (visibleIndex: number) => {
    if (!rawTableData?.allRows) return;

    // Translate the click index from the visible (post-skip) view back to the
    // absolute index in `rawTableData.allRows`, which is what the parent
    // state tracks.
    const absoluteIndex = visibleIndex + skipRows;

    const picked = rowsFromHeader(rawTableData.allRows, absoluteIndex, (n) => t`Column ${n}`);
    if (!picked) return;
    onHeaderSelect(absoluteIndex, picked.headers, picked.rows);
  };

  const handleSkipRowsChange = (value: number) => {
    onImportConfigChange({
      ...importConfig,
      skipRows: Math.max(0, value | 0),
    });
  };

  // Shift-click range selection for the row-skip checkboxes. Separate
  // anchors per table (raw table vs. preview table) so ranges don't leak
  // across them.
  const rawAnchorRef = React.useRef<number | null>(null);
  const previewAnchorRef = React.useRef<number | null>(null);
  const shiftHeldRef = React.useRef(false);

  const handleSkipCheckboxClick = (e: React.MouseEvent) => {
    // Capture the shift state on the raw click event. Radix's
    // onCheckedChange doesn't give us the modifier keys, so we stash it
    // here and read it back a moment later in onCheckedChange.
    e.stopPropagation();
    shiftHeldRef.current = e.shiftKey;
  };

  const handleSkipCheckboxCheckedChange = (
    parsedIndex: number,
    checked: boolean | 'indeterminate',
    anchorRef: React.MutableRefObject<number | null>
  ) => {
    const shouldSkip = checked === false;
    const anchor = anchorRef.current;

    if (shiftHeldRef.current && anchor !== null && anchor !== parsedIndex) {
      const from = Math.min(anchor, parsedIndex);
      const to = Math.max(anchor, parsedIndex);
      const range: number[] = [];
      for (let i = from; i <= to; i++) range.push(i);
      onSetSkippedRowsInRange(range, shouldSkip);
    } else {
      onToggleSkippedRow(parsedIndex);
    }

    anchorRef.current = parsedIndex;
    shiftHeldRef.current = false;
  };

  // Detect whether the currently-mapped date column carries yearless dates
  // like "Oct 25" (typical for CIBC-style credit card statements). If so,
  // we surface a "Default year" input so the user can pin those imports to
  // the correct year.
  const dateColumnLacksYear = React.useMemo(() => {
    if (!columnMapping.date || !parsedData?.rows || parsedData.rows.length === 0) {
      return false;
    }
    const samples = parsedData.rows
      .slice(0, 10)
      .map((row) => (row[columnMapping.date as string] ?? '').trim())
      .filter((s) => s.length > 0);
    if (samples.length === 0) return false;
    // Show the input if MOST samples look yearless (tolerates a handful of
    // mixed or empty rows).
    const yearless = samples.filter((s) => dateStringLacksYear(s)).length;
    return yearless / samples.length >= 0.6;
  }, [columnMapping.date, parsedData]);

  const handleDefaultYearChange = (value: string) => {
    const parsed = parseInt(value, 10);
    if (Number.isNaN(parsed)) {
      onImportConfigChange({ ...importConfig, defaultYear: undefined });
      return;
    }
    if (parsed < 1900 || parsed > 2999) return;
    onImportConfigChange({ ...importConfig, defaultYear: parsed });
  };

  return (
    <>
      <Alert className="mb-4">
        <AlertTriangle className="h-4 w-4" />
        <AlertDescription className="break-words">
          <Trans>
            <strong>
              <Trans>Required:</Trans>
            </strong>
            Date column + Amount column (or Inflow/Outflow columns)
            <br />
            <strong>
              <Trans>Optional:</Trans>
            </strong>
            Payee, Account, Category, Memo (will use account selection below if not mapped)
          </Trans>
        </AlertDescription>
      </Alert>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {mappingFields.map((field) => (
          <div key={field} className="space-y-2">
            <Label htmlFor={field}>
              {fieldLabels[field]}{' '}
              {field === 'date'
                ? t`(Required)`
                : field === 'amount'
                  ? t`(Required - or use InflowConverted/OutflowConverted)`
                  : t`(Optional)`}
            </Label>
            <Select
              value={columnMapping[field as keyof ColumnMapping] || 'none'}
              onValueChange={(value) => handleColumnChange(field as keyof ColumnMapping, value)}
            >
              <SelectTrigger className="w-full min-w-0">
                <SelectValue placeholder={t`Select a column`} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">
                  <Trans>None</Trans>
                </SelectItem>
                {parsedData?.headers
                  .filter((header) => header && header.trim())
                  .map((header) => (
                    <SelectItem key={header} value={header}>
                      {header}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </div>
        ))}
      </div>

      {/* Default year — shown when the mapped Date column contains
          "Mon DD" style values without a year (typical of credit
          card statements). */}
      {dateColumnLacksYear && (
        <div className="mt-4 flex flex-wrap items-end gap-3 rounded-lg border border-amber-300/60 bg-amber-50/60 p-3 dark:border-amber-700/40 dark:bg-amber-950/20">
          <div className="space-y-1">
            <Label htmlFor="configure-default-year" className="text-xs font-medium">
              <Trans>Default year</Trans>
            </Label>
            <Input
              id="configure-default-year"
              type="number"
              min={1900}
              max={2999}
              className="h-9 w-28"
              value={importConfig.defaultYear ?? new Date().getFullYear()}
              onChange={(e) => handleDefaultYearChange(e.target.value)}
            />
          </div>
          <p className="flex-1 min-w-[12rem] text-xs text-muted-foreground">
            <Trans>
              The selected date column has no year (e.g. "Oct 25"). All transactions will be
              imported using this year. Change it if the statement covers a different year.
            </Trans>
          </p>
        </div>
      )}

      {/* Skip-rows escape hatch — useful when the start of the file
          contains banner text, blank rows, or anything else that
          shouldn't be part of the table. */}
      {(rawTableData?.allRows || (parsedData && parsedData.rows.length > 0)) && (
        <div className="mt-6 flex flex-wrap items-end gap-3 rounded-lg border bg-muted/30 p-3">
          <div className="space-y-1">
            <Label htmlFor="configure-skip-rows" className="text-xs font-medium">
              <Trans>Skip first N rows</Trans>
            </Label>
            <Input
              id="configure-skip-rows"
              type="number"
              min={0}
              className="h-9 w-24"
              value={skipRows}
              onChange={(e) => handleSkipRowsChange(parseInt(e.target.value, 10) || 0)}
            />
          </div>
          <p className="flex-1 min-w-[12rem] text-xs text-muted-foreground">
            <Trans>
              Drop garbage rows from the top of the file (titles, blank lines, page banners). Header
              detection and the previews below update automatically.
            </Trans>
          </p>
        </div>
      )}

      {/* Manual Header Selection for PDFs */}
      {rawTableData && rawTableData.allRows && Array.isArray(rawTableData.allRows) && (
        <div className="mt-6">
          <h4 className="font-medium mb-2">
            <Trans>Select Header Row:</Trans>
          </h4>
          <p className="text-sm text-muted-foreground mb-4">
            <Trans>
              Click on the row that contains your table headers.{' '}
              {visibleSuggestedHeaderIndex !== null &&
                visibleSuggestedHeaderIndex < visibleRawRows.length &&
                t`Row ${visibleSuggestedHeaderIndex + 1} is suggested.`}{' '}
              Showing {visibleRawRows.length} of {rawTableData.allRows.length} detected rows
              {skipRows > 0 ? ` (first ${skipRows} skipped)` : ''}
              {skippedRowIndices.size > 0
                ? t`, ${skippedRowIndices.size} excluded from import`
                : ''}
              . Once a header is selected, uncheck the box in any data row to exclude it. Hold Shift
              and click to toggle a range.
            </Trans>
          </p>
          <div className="border rounded-lg overflow-hidden">
            <div className="overflow-auto max-h-96">
              <table className="w-full text-sm border-collapse">
                {selectedHeaderIndex !== null && rawTableData.allRows[selectedHeaderIndex] && (
                  <thead className="sticky top-0 z-10">
                    <tr className="bg-primary/15 border-b-2 border-primary">
                      <th className="px-2 py-1 text-xs text-muted-foreground border-r whitespace-nowrap text-left bg-primary/15">
                        <Trans>{selectedHeaderIndex + 1} (header)</Trans>
                      </th>
                      {rawTableData.allRows[selectedHeaderIndex].map(
                        (cell: string, cellIndex: number) => (
                          <th
                            key={cellIndex}
                            className="px-3 py-2 max-w-32 truncate border-r last:border-r-0 text-left font-semibold bg-primary/15"
                          >
                            {cell || '—'}
                          </th>
                        )
                      )}
                    </tr>
                  </thead>
                )}
                <tbody>
                  {visibleRawRows.slice(0, 500).map((row: string[], visibleIndex: number) => {
                    const absoluteIndex = visibleIndex + skipRows;
                    const isHeaderSelected = selectedHeaderIndex !== null;
                    const parsedRowIndex = isHeaderSelected
                      ? absoluteIndex - (selectedHeaderIndex as number) - 1
                      : -1;
                    const isDataRow = isHeaderSelected && parsedRowIndex >= 0;
                    const isSkipped = isDataRow && skippedRowIndices.has(parsedRowIndex);
                    return (
                      <tr
                        key={absoluteIndex}
                        className={`border-t cursor-pointer hover:bg-muted/50 ${
                          selectedHeaderIndex === absoluteIndex
                            ? 'bg-primary/10 border-primary'
                            : absoluteIndex === rawTableData.suggestedHeaderIndex
                              ? 'bg-yellow-50 border-yellow-200'
                              : ''
                        } ${isSkipped ? 'opacity-50 line-through' : ''}`}
                        onClick={() => handleHeaderRowSelect(visibleIndex)}
                      >
                        <td className="px-2 py-1 text-xs text-muted-foreground border-r whitespace-nowrap">
                          {isDataRow && (
                            <SkipRowCheckbox
                              skipped={isSkipped}
                              onClick={handleSkipCheckboxClick}
                              onCheckedChange={(checked) =>
                                handleSkipCheckboxCheckedChange(
                                  parsedRowIndex,
                                  checked,
                                  rawAnchorRef
                                )
                              }
                            />
                          )}
                          {absoluteIndex + 1}
                          {absoluteIndex === rawTableData.suggestedHeaderIndex && t` (suggested)`}
                          {selectedHeaderIndex === absoluteIndex && t` (selected)`}
                        </td>
                        {row.map((cell: string, cellIndex: number) => (
                          <td
                            key={cellIndex}
                            className="px-3 py-2 max-w-32 truncate border-r last:border-r-0"
                          >
                            {cell || '—'}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {parsedData && parsedData.headers.length > 0 && parsedData.rows.length > 0 && (
        <div className="mt-6">
          <h4 className="font-medium mb-2">
            <Trans>Preview of your data:</Trans>
          </h4>
          <p className="text-xs text-muted-foreground mb-2">
            <Trans>
              Showing {Math.min(parsedData.rows.length, 500)} of {parsedData.rows.length} rows
              {skipRows > 0 ? ` (first ${skipRows} skipped)` : ''}
              {skippedRowIndices.size > 0 ? `, ${skippedRowIndices.size} excluded` : ''}. Uncheck
              the box to exclude a row from import. Hold Shift and click to toggle a range.
            </Trans>{' '}
            <Trans>
              Dates and amounts are shown the way they will be imported. Red ones can&apos;t be read
              with the current formatting.
            </Trans>
          </p>
          <div className="border rounded-lg overflow-hidden">
            <div className="overflow-auto max-h-96">
              <table className="w-full text-sm border-collapse">
                <thead className="bg-muted sticky top-0 z-10">
                  <tr>
                    <th className="px-2 py-2 text-left font-medium bg-muted">#</th>
                    {parsedData.headers
                      .filter((header) => header && header.trim())
                      .map((header) => (
                        <th key={header} className="px-3 py-2 text-left font-medium bg-muted">
                          {header}
                          <span
                            className={cn(
                              'block text-xs font-normal',
                              columnFields.has(header) ? 'text-primary' : 'text-muted-foreground'
                            )}
                          >
                            {columnFields
                              .get(header)
                              ?.map((field) => fieldLabels[field])
                              .join(' + ') ?? t`Not imported`}
                          </span>
                        </th>
                      ))}
                  </tr>
                </thead>
                <tbody>
                  {parsedData.rows.slice(0, 500).map((row, index) => {
                    const isSkipped = skippedRowIndices.has(index);
                    return (
                      <tr
                        key={index}
                        className={`border-t ${isSkipped ? 'opacity-50 line-through' : ''}`}
                      >
                        <td className="px-2 py-1 text-xs text-muted-foreground border-r whitespace-nowrap">
                          <SkipRowCheckbox
                            skipped={isSkipped}
                            onClick={handleSkipCheckboxClick}
                            onCheckedChange={(checked) =>
                              handleSkipCheckboxCheckedChange(index, checked, previewAnchorRef)
                            }
                          />
                          {index + 1}
                        </td>
                        {parsedData.headers
                          .filter((header) => header && header.trim())
                          .map((header) => (
                            <PreviewValue
                              key={header}
                              raw={row[header] ?? ''}
                              fields={columnFields.get(header)}
                              config={importConfig}
                              numberFormat={numberFormat}
                              dateFormat={dateFormat}
                            />
                          ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
