'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Bot, Loader2, Sparkles, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useAuth } from '@/hooks/use-auth';
import { canEditSettings } from '@/lib/auth/roles';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';

interface SalesStep {
  id: string;
  name: string;
  instructions: string;
  onComplete: 'next' | 'handoff';
}

interface SalesAgent {
  id: string;
  name: string;
  enabled: boolean;
  instructions: string;
  steps: SalesStep[];
}

export function AiAgentsPanel() {
  const t = useTranslations('Agents.profiles');
  const { accountRole } = useAuth();
  const canEdit = accountRole ? canEditSettings(accountRole) : false;

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [assistantActive, setAssistantActive] = useState(true);
  const [sales, setSales] = useState<SalesAgent | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const apply = (data: { assistant_active?: boolean; sales?: SalesAgent | null }) => {
    if (typeof data.assistant_active === 'boolean') setAssistantActive(data.assistant_active);
    if ('sales' in data) setSales(data.sales ?? null);
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/ai/agents');
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? t('loadFailed'));
        return;
      }
      apply(data);
    } catch {
      toast.error(t('loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const createSales = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/ai/agents', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? t('saveFailed'));
        return;
      }
      setSales(data.sales ?? null);
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const activate = async (enabled: boolean) => {
    if (!sales) return;
    setBusy(true);
    try {
      const res = await fetch('/api/ai/agents', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: sales.id, enabled }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? t('saveFailed'));
        return;
      }
      apply(data);
      toast.success(enabled ? t('salesOn') : t('assistantOn'));
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const saveScript = async () => {
    if (!sales) return;
    setBusy(true);
    try {
      const res = await fetch('/api/ai/agents', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: sales.id,
          name: sales.name,
          instructions: sales.instructions,
          steps: sales.steps,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? t('saveFailed'));
        return;
      }
      apply(data);
      toast.success(t('saved'));
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!sales) return;
    setBusy(true);
    try {
      const res = await fetch('/api/ai/agents', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: sales.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? t('saveFailed'));
        return;
      }
      apply(data);
      setConfirmDelete(false);
      toast.success(t('deleted'));
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const updateStep = (index: number, patch: Partial<SalesStep>) => {
    setSales((current) => {
      if (!current) return current;
      const steps = current.steps.map((step, i) => (i === index ? { ...step, ...patch } : step));
      return { ...current, steps };
    });
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-foreground">{t('title')}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t('description')}</p>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className={assistantActive ? 'ring-emerald-500/70' : undefined}>
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <Bot className="h-4 w-4 text-primary" />
                {t('assistantName')}
              </CardTitle>
              {assistantActive && <InUse label={t('inUse')} />}
            </div>
            <CardDescription>{t('assistantBody')}</CardDescription>
          </CardHeader>
          {canEdit && !assistantActive && (
            <CardContent>
              <Button disabled={busy} onClick={() => void activate(false)}>
                {t('useThis')}
              </Button>
            </CardContent>
          )}
        </Card>

        <Card className={!assistantActive ? 'ring-emerald-500/70' : undefined}>
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <Sparkles className="h-4 w-4 text-primary" />
                {sales?.name || t('salesName')}
              </CardTitle>
              {!assistantActive && <InUse label={t('inUse')} />}
            </div>
            <CardDescription>{t('salesBody')}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {!sales && canEdit && (
              <Button disabled={busy} onClick={() => void createSales()}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {t('createSales')}
              </Button>
            )}
            {sales && canEdit && assistantActive && (
              <Button disabled={busy} onClick={() => void activate(true)}>
                {t('useThis')}
              </Button>
            )}
          </CardContent>
        </Card>
      </div>

      {sales && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('scriptTitle')}</CardTitle>
            <CardDescription>{t('scriptHint')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="agent-name">{t('agentName')}</Label>
              <Input
                id="agent-name"
                value={sales.name}
                disabled={!canEdit}
                onChange={(e) => setSales({ ...sales, name: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="agent-persona">{t('persona')}</Label>
              <Textarea
                id="agent-persona"
                rows={4}
                value={sales.instructions}
                disabled={!canEdit}
                onChange={(e) => setSales({ ...sales, instructions: e.target.value })}
              />
            </div>
            <div className="space-y-3">
              <p className="text-sm font-medium text-foreground">{t('steps')}</p>
              {sales.steps.map((step, index) => (
                <div key={step.id} className="space-y-2 rounded-lg border border-border p-3">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-muted-foreground">
                      {index + 1}
                    </span>
                    <Input
                      value={step.name}
                      disabled={!canEdit}
                      aria-label={t('stepName')}
                      onChange={(e) => updateStep(index, { name: e.target.value })}
                    />
                  </div>
                  <Textarea
                    rows={3}
                    value={step.instructions}
                    disabled={!canEdit}
                    aria-label={t('stepInstructions')}
                    onChange={(e) => updateStep(index, { instructions: e.target.value })}
                  />
                  {index === sales.steps.length - 1 && (
                    <p className="text-xs text-muted-foreground">{t('lastStepHint')}</p>
                  )}
                </div>
              ))}
            </div>
            {canEdit && (
              <div className="flex flex-wrap items-center gap-2">
                <Button disabled={busy} onClick={() => void saveScript()}>
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {t('save')}
                </Button>
                {confirmDelete ? (
                  <Button
                    variant="destructive"
                    disabled={busy}
                    onClick={() => void remove()}
                  >
                    <Trash2 className="mr-2 h-4 w-4" />
                    {t('deleteConfirm')}
                  </Button>
                ) : (
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setConfirmDelete(true)}
                  >
                    {t('delete')}
                  </Button>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function InUse({ label }: { label: string }) {
  return (
    <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-400">
      {label}
    </span>
  );
}
