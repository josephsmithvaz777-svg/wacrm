"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import type { Contact } from "@/types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Badge } from "@/components/ui/badge";
import { Loader2, Search, Users, GitMerge, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { formatDistanceToNow } from "date-fns";
import { es } from "date-fns/locale";

interface MergeContactDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentContact: Contact;
  onMergeComplete?: (primaryId: string) => void;
}

interface ContactCandidate extends Contact {
  similarity_score?: number;
  has_meta_lead?: boolean;
}

export function MergeContactDialog({
  open,
  onOpenChange,
  currentContact,
  onMergeComplete,
}: MergeContactDialogProps) {
  const { accountId } = useAuth();
  const [loading, setLoading] = useState(false);
  const [merging, setMerging] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [candidates, setCandidates] = useState<ContactCandidate[]>([]);
  const [selectedContact, setSelectedContact] = useState<ContactCandidate | null>(null);
  const [showConfirmation, setShowConfirmation] = useState(false);

  // Fetch potential duplicate contacts
  const fetchCandidates = useCallback(async () => {
    if (!accountId || !currentContact) return;

    setLoading(true);
    const supabase = createClient();

    try {
      // 1. Get contacts with similar names or created within a few days
      const currentCreatedAt = new Date(currentContact.created_at);
      const daysAgo = new Date(currentCreatedAt);
      daysAgo.setDate(daysAgo.getDate() - 7);
      const daysAhead = new Date(currentCreatedAt);
      daysAhead.setDate(daysAhead.getDate() + 7);

      const { data: contactsData, error: contactsError } = await supabase
        .from("contacts")
        .select("*")
        .eq("account_id", accountId)
        .neq("id", currentContact.id)
        .or(
          `and(created_at.gte.${daysAgo.toISOString()},created_at.lte.${daysAhead.toISOString()}),` +
          `name.ilike.%${(currentContact.name || "").split(" ")[0]}%`
        )
        .order("created_at", { ascending: false })
        .limit(50);

      if (contactsError) throw contactsError;

      // 2. Check which contacts have meta_lead_links
      const contactIds = contactsData?.map((c) => c.id) || [];
      const { data: metaLeadsData } = await supabase
        .from("meta_lead_links")
        .select("contact_id")
        .in("contact_id", contactIds)
        .eq("account_id", accountId);

      const contactsWithMeta = new Set(
        metaLeadsData?.map((m) => m.contact_id) || []
      );

      // 3. Calculate similarity scores
      const enriched: ContactCandidate[] = (contactsData || []).map((c) => {
        const hasMetaLead = contactsWithMeta.has(c.id);
        const nameSimilarity = calculateNameSimilarity(
          currentContact.name || "",
          c.name || ""
        );
        const timeDiff = Math.abs(
          new Date(c.created_at).getTime() - currentCreatedAt.getTime()
        );
        const daysDiff = timeDiff / (1000 * 60 * 60 * 24);
        const timeScore = Math.max(0, 1 - daysDiff / 7); // 0-1, decays over 7 days

        return {
          ...c,
          has_meta_lead: hasMetaLead,
          similarity_score: nameSimilarity * 0.7 + timeScore * 0.3,
        };
      });

      // Sort by similarity score descending
      enriched.sort((a, b) => (b.similarity_score || 0) - (a.similarity_score || 0));

      setCandidates(enriched);
    } catch (err) {
      console.error("Error fetching duplicate candidates:", err);
      toast.error("Error al buscar contactos duplicados");
    } finally {
      setLoading(false);
    }
  }, [accountId, currentContact]);

  useEffect(() => {
    if (open) {
      fetchCandidates();
      setSearchQuery("");
      setSelectedContact(null);
      setShowConfirmation(false);
    }
  }, [open, fetchCandidates]);

  // Filter candidates by search query
  const filteredCandidates = useMemo(() => {
    if (!searchQuery.trim()) return candidates;
    const q = searchQuery.toLowerCase();
    return candidates.filter(
      (c) =>
        c.name?.toLowerCase().includes(q) ||
        c.phone?.toLowerCase().includes(q) ||
        c.email?.toLowerCase().includes(q)
    );
  }, [candidates, searchQuery]);

  const handleSelectContact = (contact: ContactCandidate) => {
    setSelectedContact(contact);
    setShowConfirmation(true);
  };

  const handleMerge = async () => {
    if (!selectedContact) return;

    setMerging(true);

    try {
      const res = await fetch("/api/contacts/merge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          primaryId: currentContact.id,
          secondaryId: selectedContact.id,
        }),
      });

      const data = await res.json();

      if (!data.success) {
        toast.error(data.error || "Error al fusionar contactos");
        return;
      }

      toast.success("Contactos fusionados exitosamente");
      onMergeComplete?.(currentContact.id);
      onOpenChange(false);
    } catch (err) {
      console.error("Merge error:", err);
      toast.error("Error al fusionar contactos");
    } finally {
      setMerging(false);
    }
  };

  const currentHasMeta = currentContact.tags?.some((t) =>
    t.name?.toLowerCase().includes("meta")
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <GitMerge className="h-5 w-5" />
            Unir contacto duplicado
          </DialogTitle>
          <DialogDescription>
            Selecciona el contacto duplicado que quieres fusionar con{" "}
            <strong>{currentContact.name || currentContact.phone}</strong>. Todas
            las conversaciones, tratos, notas y etiquetas se moverán al contacto
            actual.
          </DialogDescription>
        </DialogHeader>

        {!showConfirmation ? (
          <>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar por nombre, teléfono o email..."
                className="pl-9"
              />
            </div>

            <ScrollArea className="h-96">
              {loading ? (
                <div className="flex items-center justify-center py-12">
                  <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                </div>
              ) : filteredCandidates.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 text-center">
                  <Users className="mb-2 h-8 w-8 text-muted-foreground" />
                  <p className="text-sm text-muted-foreground">
                    {searchQuery
                      ? "No se encontraron contactos"
                      : "No hay candidatos duplicados"}
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {filteredCandidates.map((contact) => (
                    <button
                      key={contact.id}
                      type="button"
                      onClick={() => handleSelectContact(contact)}
                      className="flex w-full flex-col gap-1 rounded-lg border border-border bg-card p-3 text-left transition-colors hover:bg-muted"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <p className="truncate font-medium text-foreground">
                              {contact.name || contact.phone}
                            </p>
                            {contact.has_meta_lead && (
                              <Badge
                                variant="outline"
                                className="shrink-0 text-[10px]"
                              >
                                Meta Lead
                              </Badge>
                            )}
                          </div>
                          <p className="truncate text-xs text-muted-foreground">
                            {contact.phone}
                          </p>
                          {contact.email && (
                            <p className="truncate text-xs text-muted-foreground">
                              {contact.email}
                            </p>
                          )}
                        </div>
                        {contact.similarity_score !== undefined && (
                          <div className="shrink-0 text-right">
                            <div
                              className={cn(
                                "text-xs font-medium",
                                contact.similarity_score > 0.7
                                  ? "text-green-600"
                                  : contact.similarity_score > 0.4
                                    ? "text-yellow-600"
                                    : "text-muted-foreground"
                              )}
                            >
                              {Math.round(contact.similarity_score * 100)}%
                            </div>
                            <p className="text-[10px] text-muted-foreground">
                              similitud
                            </p>
                          </div>
                        )}
                      </div>
                      <p className="text-[10px] text-muted-foreground">
                        Creado{" "}
                        {formatDistanceToNow(new Date(contact.created_at), {
                          addSuffix: true,
                          locale: es,
                        })}
                      </p>
                    </button>
                  ))}
                </div>
              )}
            </ScrollArea>
          </>
        ) : (
          <div className="space-y-4">
            <div className="rounded-lg border border-yellow-200 bg-yellow-50 p-4 dark:border-yellow-900 dark:bg-yellow-950">
              <div className="flex gap-3">
                <AlertTriangle className="h-5 w-5 shrink-0 text-yellow-600 dark:text-yellow-500" />
                <div className="space-y-1 text-sm">
                  <p className="font-medium text-yellow-900 dark:text-yellow-200">
                    ¿Estás seguro de que quieres fusionar estos contactos?
                  </p>
                  <p className="text-yellow-800 dark:text-yellow-300">
                    Esta acción no se puede deshacer. El contacto secundario será
                    eliminado.
                  </p>
                </div>
              </div>
            </div>

            <div className="space-y-3">
              <div className="rounded-lg border border-border bg-card p-3">
                <p className="mb-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Contacto Principal (se mantiene)
                </p>
                <div className="flex items-center gap-2">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground">
                    {(currentContact.name || currentContact.phone || "?")
                      .charAt(0)
                      .toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-foreground">
                      {currentContact.name || currentContact.phone}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {currentContact.phone}
                    </p>
                  </div>
                  {currentHasMeta && (
                    <Badge variant="outline" className="shrink-0 text-[10px]">
                      Meta Lead
                    </Badge>
                  )}
                </div>
              </div>

              <div className="rounded-lg border border-border bg-muted/50 p-3">
                <p className="mb-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Contacto Secundario (será eliminado)
                </p>
                <div className="flex items-center gap-2">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold text-muted-foreground">
                    {(selectedContact?.name || selectedContact?.phone || "?")
                      .charAt(0)
                      .toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-foreground">
                      {selectedContact?.name || selectedContact?.phone}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {selectedContact?.phone}
                    </p>
                  </div>
                  {selectedContact?.has_meta_lead && (
                    <Badge variant="outline" className="shrink-0 text-[10px]">
                      Meta Lead
                    </Badge>
                  )}
                </div>
              </div>
            </div>

            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setShowConfirmation(false)}
                disabled={merging}
              >
                Cancelar
              </Button>
              <Button onClick={handleMerge} disabled={merging}>
                {merging ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Fusionando...
                  </>
                ) : (
                  <>
                    <GitMerge className="mr-2 h-4 w-4" />
                    Confirmar fusión
                  </>
                )}
              </Button>
            </DialogFooter>
          </div>
        )}

        {!showConfirmation && (
          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancelar
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Simple name similarity using Levenshtein distance normalized.
 * Returns 0-1 where 1 is identical.
 */
function calculateNameSimilarity(a: string, b: string): number {
  const normalize = (s: string) =>
    s
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim();

  const s1 = normalize(a);
  const s2 = normalize(b);

  if (s1 === s2) return 1;
  if (!s1 || !s2) return 0;

  const distance = levenshteinDistance(s1, s2);
  const maxLen = Math.max(s1.length, s2.length);
  return 1 - distance / maxLen;
}

function levenshteinDistance(a: string, b: string): number {
  const matrix: number[][] = [];

  for (let i = 0; i <= b.length; i++) {
    matrix[i] = [i];
  }

  for (let j = 0; j <= a.length; j++) {
    matrix[0][j] = j;
  }

  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      if (b.charAt(i - 1) === a.charAt(j - 1)) {
        matrix[i][j] = matrix[i - 1][j - 1];
      } else {
        matrix[i][j] = Math.min(
          matrix[i - 1][j - 1] + 1,
          matrix[i][j - 1] + 1,
          matrix[i - 1][j] + 1
        );
      }
    }
  }

  return matrix[b.length][a.length];
}
