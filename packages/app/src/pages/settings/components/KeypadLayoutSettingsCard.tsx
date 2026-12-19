import { Trans } from '@lingui/react/macro';
import { Calculator } from 'lucide-react';
import { trackSettingChanged } from '@shared/lib/analytics/track';
import { saveSyncedPreference } from '@shared/lib/synced-state';
import { KEYPAD_LAYOUT_PREFERENCE, isKeypadLayout, useUiStore } from '@shared/store/useUiStore';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@shared/ui/card';
import { Label } from '@shared/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@shared/ui/select';

/** Order of the digits on the phone number pad; personal, it follows the user. */
export function KeypadLayoutSettingsCard() {
  const keypadLayout = useUiStore((state) => state.keypadLayout);
  const setKeypadLayout = useUiStore((state) => state.setKeypadLayout);

  const onChange = (value: string) => {
    if (!isKeypadLayout(value)) return;
    trackSettingChanged('keypad_layout', value);
    setKeypadLayout(value);
    saveSyncedPreference(KEYPAD_LAYOUT_PREFERENCE, value);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Trans>
            <Calculator className="h-5 w-5" />
            Number pad
          </Trans>
        </CardTitle>
        <CardDescription>
          <Trans>The pad that opens when you type an amount on a phone</Trans>
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-0.5">
            <Label htmlFor="keypad-layout">
              <Trans>Number order</Trans>
            </Label>
            <p className="text-sm text-muted-foreground">
              <Trans>Calculators put 7 8 9 on the top row; phones put 1 2 3 there.</Trans>
            </p>
          </div>
          <Select value={keypadLayout} onValueChange={onChange}>
            <SelectTrigger id="keypad-layout" className="w-full sm:w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="calculator">
                <Trans>Calculator (7 8 9 on top)</Trans>
              </SelectItem>
              <SelectItem value="phone">
                <Trans>Phone (1 2 3 on top)</Trans>
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
      </CardContent>
    </Card>
  );
}
