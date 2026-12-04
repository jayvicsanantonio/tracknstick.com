// Modal for connecting Track N' Stick and PokéHabit when a user signed up
// with different emails on the two apps (matching verified emails link automatically).

import axios from 'axios';
import { useCallback, useEffect, useState } from 'react';
import { Check, Copy, Link2, RefreshCw } from 'lucide-react';
import { mutate } from 'swr';
import {
  createAccountLinkCode,
  fetchAccountLinks,
  redeemAccountLinkCode,
} from '@/features/layout/api/accountLinkApi';
import { mutateHabitLists } from '@/features/habits/api';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@shared/components/ui/dialog';
import { Button } from '@shared/components/ui/button';
import { Input } from '@shared/components/ui/input';
import { useToast } from '@shared/hooks/use-toast';

interface AccountLinkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function getApiErrorMessage(err: unknown, fallback: string): string {
  if (axios.isAxiosError(err)) {
    const data = err.response?.data as
      | { error?: { message?: string } }
      | undefined;
    if (data?.error?.message) return data.error.message;
  }
  return err instanceof Error && err.message ? err.message : fallback;
}

export default function AccountLinkDialog({
  open,
  onOpenChange,
}: AccountLinkDialogProps) {
  const { toast } = useToast();
  const [isLinked, setIsLinked] = useState(false);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [generatedCode, setGeneratedCode] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [inputCode, setInputCode] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoadingStatus(true);
    setError(null);
    try {
      const res = await fetchAccountLinks();
      setIsLinked(res.isLinked);
    } catch {
      // Non-fatal: keep controls usable
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      setGeneratedCode(null);
      setExpiresAt(null);
      setInputCode('');
      setError(null);
      setCopied(false);
      return;
    }
    void loadStatus();
  }, [open, loadStatus]);

  const handleGenerate = async () => {
    setGenerating(true);
    setError(null);
    setCopied(false);
    try {
      const res = await createAccountLinkCode();
      setGeneratedCode(res.code);
      setExpiresAt(res.expiresAt);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Could not create a link code.'));
    } finally {
      setGenerating(false);
    }
  };

  const handleCopy = async () => {
    if (!generatedCode) return;
    try {
      await navigator.clipboard.writeText(generatedCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard may be blocked; code remains selectable
    }
  };

  const handleRedeem = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = inputCode.trim();
    if (!trimmed) return;
    setRedeeming(true);
    setError(null);
    try {
      const res = await redeemAccountLinkCode(trimmed);
      setIsLinked(res.isLinked);
      setInputCode('');
      void mutateHabitLists();
      void mutate(
        (key) =>
          Array.isArray(key) &&
          (key[0] === 'progressSummary' ||
            key[0] === 'progressHistory' ||
            key[0] === 'achievements'),
      );
      toast({ description: res.message });
    } catch (err) {
      setError(getApiErrorMessage(err, 'Could not connect accounts.'));
    } finally {
      setRedeeming(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="rounded-2xl sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Link2
              aria-hidden="true"
              className="size-4 text-(--color-brand-primary)"
            />
            Sync with PokéHabit
          </DialogTitle>
          <DialogDescription>
            Same verified email syncs automatically. Use a one-time code if you
            signed in with a different email on PokéHabit.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {loadingStatus ? (
            <p className="text-sm text-(--color-text-secondary)">
              Checking connection status…
            </p>
          ) : isLinked ? (
            <div className="flex items-center gap-2.5 rounded-xl bg-(--color-brand-primary)/12 px-3.5 py-3 text-sm font-medium text-(--color-foreground)">
              <Check
                aria-hidden="true"
                className="size-4 shrink-0 text-(--color-brand-primary)"
              />
              <span>
                Connected! Your habits and completed days stay in sync with
                PokéHabit.
              </span>
            </div>
          ) : (
            <>
              <div className="space-y-2.5 rounded-xl border border-(--color-border-primary)/70 p-3.5">
                <p className="text-sm font-semibold text-(--color-foreground)">
                  Option 1: Generate a code for PokéHabit
                </p>
                <p className="text-xs text-(--color-text-secondary)">
                  Enter this code in PokéHabit&apos;s onboarding or Settings
                  within 10 minutes.
                </p>
                {generatedCode ? (
                  <div className="flex items-center gap-2">
                    <code className="flex-1 rounded-lg bg-(--color-brand-primary)/10 px-3 py-2 text-center font-mono text-base font-bold tracking-widest text-(--color-foreground) select-all">
                      {generatedCode}
                    </code>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={() => void handleCopy()}
                      aria-label="Copy link code"
                    >
                      {copied ? (
                        <Check className="size-4 text-(--color-brand-primary)" />
                      ) : (
                        <Copy className="size-4" />
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      disabled={generating}
                      onClick={() => void handleGenerate()}
                      aria-label="Generate a new link code"
                    >
                      <RefreshCw className="size-4" />
                    </Button>
                  </div>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={generating}
                    onClick={() => void handleGenerate()}
                    className="w-full"
                  >
                    {generating ? 'Generating…' : 'Generate Link Code'}
                  </Button>
                )}
                {expiresAt ? (
                  <p className="text-[11px] text-(--color-text-secondary)">
                    Expires at{' '}
                    {new Date(expiresAt).toLocaleTimeString([], {
                      hour: 'numeric',
                      minute: '2-digit',
                    })}
                    .
                  </p>
                ) : null}
              </div>

              <form
                onSubmit={(e) => void handleRedeem(e)}
                className="space-y-2.5 rounded-xl border border-(--color-border-primary)/70 p-3.5"
              >
                <label
                  htmlFor="pokehabit-link-code"
                  className="block text-sm font-semibold text-(--color-foreground)"
                >
                  Option 2: Enter a code from PokéHabit
                </label>
                <div className="flex gap-2">
                  <Input
                    id="pokehabit-link-code"
                    type="text"
                    value={inputCode}
                    onChange={(e) => setInputCode(e.target.value.toUpperCase())}
                    placeholder="ABCD-EFGH"
                    maxLength={12}
                    autoCapitalize="characters"
                    autoComplete="off"
                    className="font-mono tracking-wider uppercase"
                  />
                  <Button
                    type="submit"
                    disabled={redeeming || inputCode.trim().length < 8}
                  >
                    {redeeming ? 'Linking…' : 'Connect'}
                  </Button>
                </div>
              </form>
            </>
          )}

          {error ? (
            <p
              role="alert"
              className="text-xs font-medium text-(--color-destructive)"
            >
              {error}
            </p>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
