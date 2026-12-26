import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Loader2 } from "lucide-react"
import type { CrudFieldDef } from "@/components/shared/EntityCrudTable"
import { QuoteAdvanceField } from "@/components/shared/QuoteAdvanceField"
import { ReorderableListCard } from "@/components/shared/ReorderableListCard"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { useToast } from "@/components/ui/toast-context"
import { quoteClausesHooks, useUpdateSettings } from "@/hooks/useMasters"
import { CLAUSE_KINDS, mentionsAdvance, parseAdvance, type ClauseKind } from "@/lib/quoteTemplate"
import { errorMessage } from "@/lib/utils"
import type { Tables } from "@/types/database"

/** quote-templates: default advance and saved terms for new quotations. Every control saves by itself. */
export function QuoteDefaultsCard({ settings }: { settings: Tables<"settings"> }) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const orgId = settings.org_id
  const updateSettings = useUpdateSettings(orgId)
  const { data: rows, isLoading, isError, refetch } = quoteClausesHooks.useList(orgId)
  const createMut = quoteClausesHooks.useCreate()
  const updateMut = quoteClausesHooks.useUpdate()
  const deleteMut = quoteClausesHooks.useDelete()
  const savedAdvance = { type: settings.quote_advance_type ?? "", value: settings.quote_advance_value == null ? "" : String(settings.quote_advance_value) }
  const [advance, setAdvance] = useState(savedAdvance)
  const [advanceError, setAdvanceError] = useState<string | null>(null)

  async function saveAdvance() {
    const a = parseAdvance(advance.type, advance.value)
    if (a === "invalid") return setAdvanceError(t("quoteTemplate.errors.advance"))
    try {
      await updateSettings.mutateAsync({ quote_advance_type: a?.type ?? null, quote_advance_value: a?.value ?? null })
      toast.success(t("quoteTemplate.saved"))
    } catch (e) {
      setAdvanceError(errorMessage(e))
    }
  }

  const fields: CrudFieldDef[] = [
    { key: "kind", label: t("quoteTemplate.kind"), type: "select", required: true, options: CLAUSE_KINDS.map((k) => ({ value: k, label: t(`quoteTemplate.kinds.${k}`) })) },
    { key: "title", label: t("quoteTemplate.clauseTitle"), type: "text", required: true },
  ]
  const toRow = (v: Record<string, string>) => {
    if (!v.body?.trim()) throw new Error(t("quoteTemplate.errors.clause"))
    return { kind: v.kind as ClauseKind, title: v.title.trim(), body: v.body.trim(), is_default: v.is_default === "yes" }
  }
  const needsAdvance = !settings.quote_advance_type && (rows ?? []).some((r) => r.is_active && r.is_default && mentionsAdvance(r.body))

  return (
    <Card className="gap-4">
      <h3 className="px-1 text-sm font-semibold text-text">{t("quoteTemplate.settingsTitle")}</h3>
      <div className="flex flex-wrap items-end gap-2 px-1">
        <QuoteAdvanceField
          id="default-advance"
          draft={advance}
          emptyLabel={t("quoteTemplate.noAdvance")}
          onChange={(d) => {
            setAdvance(d)
            setAdvanceError(null)
          }}
        />
        <Button variant="outline" disabled={updateSettings.isPending || (advance.type === savedAdvance.type && advance.value === savedAdvance.value)} onClick={saveAdvance}>
          {updateSettings.isPending ? <Loader2 className="size-4 animate-spin" /> : null}
          {t("quoteTemplate.saveAdvance")}
        </Button>
      </div>
      {advanceError ? <p role="alert" className="px-1 text-sm text-danger">{advanceError}</p> : null}

      <div className="space-y-2 px-1">
        <h4 className="text-xs font-semibold text-text-muted">{t("quoteTemplate.savedClauses")}</h4>
        <p className="text-xs text-text-muted">{t("quoteTemplate.savedClausesHint", { advance: "{advance}", balance: "{balance}" })}</p>
        {needsAdvance ? <p role="status" className="rounded-xl bg-warning/10 px-3 py-2 text-xs text-warning">{t("quoteTemplate.needsAdvance")}</p> : null}
        <ReorderableListCard<Tables<"quote_clauses">>
          fields={fields}
          rows={rows ?? []}
          getId={(r) => r.id}
          getLabel={(r) => r.title}
          getMeta={(r) => (r.is_default ? `(${t("quoteTemplate.onEveryQuote")})` : null)}
          getSortOrder={(r) => r.sort_order}
          getIsActive={(r) => r.is_active}
          loading={isLoading}
          error={isError ? t("masters.loadFailed") : null}
          onRetry={() => refetch()}
          isMutating={createMut.isPending || updateMut.isPending}
          addLabel={t("quoteTemplate.addClause")}
          emptyMessage={t("quoteTemplate.clausesEmpty")}
          toFormValues={(r) => ({ kind: r.kind, title: r.title, body: r.body, is_default: r.is_default ? "yes" : "" })}
          renderExtra={(values, setValues) => (
            <div className="space-y-2">
              <Label htmlFor="quote-clause-body">{t("quoteTemplate.clauseBody")}</Label>
              <textarea id="quote-clause-body" rows={3} maxLength={2000} value={values.body ?? ""} onChange={(e) => setValues((v) => ({ ...v, body: e.target.value }))} className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-text outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30" />
              <label className="flex items-center gap-2 text-sm text-text">
                <input type="checkbox" className="size-4 accent-accent" checked={values.is_default === "yes"} onChange={(e) => setValues((v) => ({ ...v, is_default: e.target.checked ? "yes" : "" }))} />
                {t("quoteTemplate.addToEveryQuote")}
              </label>
            </div>
          )}
          onCreate={async (v) => createMut.mutateAsync({ org_id: orgId, ...toRow(v), sort_order: Math.max(0, ...(rows ?? []).map((r) => r.sort_order)) + 1 })}
          onUpdate={async (id, v) => updateMut.mutateAsync({ id, patch: toRow(v) })}
          onDelete={(id) => deleteMut.mutateAsync(id)}
          onToggleActive={(id, next) => updateMut.mutateAsync({ id, patch: { is_active: next } })}
          onReorder={(id, sortOrder) => updateMut.mutateAsync({ id, patch: { sort_order: sortOrder } })}
        />
      </div>
    </Card>
  )
}
