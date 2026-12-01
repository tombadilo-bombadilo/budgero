import { Trans, useLingui } from '@lingui/react/macro';
import { Label } from '@shared/ui/label';
import { Input } from '@shared/ui/input';
import { Button } from '@shared/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@shared/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@shared/ui/popover';
import { Cpu, Eye, ChevronsUpDown, Check } from 'lucide-react';
import { cn } from '@shared/lib/utils';

interface ModelSelectionSectionProps {
  textModel: string;
  visionModel: string;
  availableModels: string[];
  textModelOpen: boolean;
  visionModelOpen: boolean;
  onTextModelChange: (value: string) => void;
  onVisionModelChange: (value: string) => void;
  onTextModelOpenChange: (open: boolean) => void;
  onVisionModelOpenChange: (open: boolean) => void;
  /** Cursor uses one model for chat, categorize, and receipt scan. */
  singleModel?: boolean;
}

export function ModelSelectionSection({
  textModel,
  visionModel,
  availableModels,
  textModelOpen,
  visionModelOpen,
  onTextModelChange,
  onVisionModelChange,
  onTextModelOpenChange,
  onVisionModelOpenChange,
  singleModel = false,
}: ModelSelectionSectionProps) {
  const { t } = useLingui();

  return (
    <div className={singleModel ? 'grid gap-4' : 'grid gap-4 sm:grid-cols-2'}>
      <div className="space-y-2">
        <Label htmlFor="textModel" className="flex items-center gap-2">
          {singleModel ? (
            <Trans>
              <Cpu className="h-4 w-4" />
              Model
            </Trans>
          ) : (
            <Trans>
              <Cpu className="h-4 w-4" />
              Text Model
            </Trans>
          )}
        </Label>
        <p className="text-xs text-muted-foreground">
          {singleModel ? (
            <Trans>Used for chat, categorization, and receipt scanning</Trans>
          ) : (
            <Trans>For categorization and analysis</Trans>
          )}
        </p>
        {availableModels.length > 0 ? (
          <Popover open={textModelOpen} onOpenChange={onTextModelOpenChange}>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                role="combobox"
                aria-expanded={textModelOpen}
                className="w-full justify-between font-normal"
              >
                <span className="truncate">{textModel || t`Select model...`}</span>
                <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
              <Command>
                <CommandInput placeholder={t`Search models...`} />
                <CommandList>
                  <CommandEmpty>
                    <Trans>No model found.</Trans>
                  </CommandEmpty>
                  <CommandGroup>
                    {availableModels.map((model) => (
                      <CommandItem
                        key={model}
                        value={model}
                        onSelect={() => {
                          onTextModelChange(model);
                          onTextModelOpenChange(false);
                        }}
                      >
                        <Check
                          className={cn(
                            'mr-2 h-4 w-4',
                            textModel === model ? 'opacity-100' : 'opacity-0'
                          )}
                        />
                        <span className="truncate">{model}</span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
        ) : (
          <Input
            id="textModel"
            value={textModel}
            onChange={(e) => onTextModelChange(e.target.value)}
            placeholder={singleModel ? 'composer-2.5' : 'llama3.2'}
          />
        )}
      </div>

      {!singleModel && (
        <div className="space-y-2">
          <Label htmlFor="visionModel" className="flex items-center gap-2">
            <Trans>
              <Eye className="h-4 w-4" />
              Vision Model
            </Trans>
          </Label>
          <p className="text-xs text-muted-foreground">
            <Trans>For receipt/image scanning</Trans>
          </p>
          {availableModels.length > 0 ? (
            <Popover open={visionModelOpen} onOpenChange={onVisionModelOpenChange}>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  role="combobox"
                  aria-expanded={visionModelOpen}
                  className="w-full justify-between font-normal"
                >
                  <span className="truncate">{visionModel || t`Select model...`}</span>
                  <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
                <Command>
                  <CommandInput placeholder={t`Search models...`} />
                  <CommandList>
                    <CommandEmpty>
                      <Trans>No model found.</Trans>
                    </CommandEmpty>
                    <CommandGroup>
                      {availableModels.map((model) => (
                        <CommandItem
                          key={model}
                          value={model}
                          onSelect={() => {
                            onVisionModelChange(model);
                            onVisionModelOpenChange(false);
                          }}
                        >
                          <Check
                            className={cn(
                              'mr-2 h-4 w-4',
                              visionModel === model ? 'opacity-100' : 'opacity-0'
                            )}
                          />
                          <span className="truncate">{model}</span>
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  </CommandList>
                </Command>
              </PopoverContent>
            </Popover>
          ) : (
            <Input
              id="visionModel"
              value={visionModel}
              onChange={(e) => onVisionModelChange(e.target.value)}
              placeholder="llava"
            />
          )}
        </div>
      )}
    </div>
  );
}
