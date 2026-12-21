import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Loader2, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { useCreateWaterProblem, useSetWaterProblems } from "@/hooks/useCustomerData"
import { formatDateTime } from "@/lib/formatDate"
import type { CustomerData } from "@/services/customerData"
import { DataSection } from "./shared"
import { errorText } from "./helpers"

/** Section 2: tick the problems faced / things wanted. Saving with nothing ticked records "no problems". */
export function ProblemsSection({ customerId, data }: { customerId: string; data: CustomerData }) {
  const { t } = useTranslation()
  const save = useSetWaterProblems(customerId)
  const [selected, setSelected] = useState<Set<string>>(() => new Set(data.problems.selected))
  const [createOpen, setCreateOpen] = useState(false)
  const categoryName = new Map(data.categories.map((c) => [c.id, c.name]))
  const savedKey = [...data.problems.selected].sort().join()
  const dirty = [...selected].sort().join() !== savedKey || !data.problems.reviewed_at

  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const group = (kind: "problem" | "want") => {
    const rows = data.problem_master.filter((p) => p.kind === kind)
    if (!rows.length) return null
    return (
      <fieldset className="space-y-1.5">
        <legend className="mb-1 text-sm font-medium text-text">{t(`customers.data.problems.${kind === "problem" ? "problemsLegend" : "wantsLegend"}`)}</legend>
        {rows.map((p) => {
          const solutions = p.category_ids.map((id) => categoryName.get(id)).filter(Boolean).join(", ")
          return (
            <label key={p.id} className="flex min-h-10 cursor-pointer items-start gap-2.5 rounded-lg px-2 py-1.5 hover:bg-surface-alt">
              <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={selected.has(p.id)} onChange={() => toggle(p.id)} />
              <span className="text-sm">
                <span className="text-text">{p.name}</span>
                {!p.is_active ? <span className="ml-1 text-xs text-text-muted">({t("customers.data.problems.inactive")})</span> : null}
                {solutions ? <span className="block text-xs text-text-muted">{t("customers.data.problems.solution", { names: solutions })}</span> : null}
              </span>
            </label>
          )
        })}
      </fieldset>
    )
  }

  return (
    <DataSection
      n={2}
      title={t("customers.data.problems.title")}
      actions={
        data.can_create_problem ? (
          <Button size="sm" variant="outline" onClick={() => setCreateOpen(true)}>
            <Plus className="size-3.5" />
            {t("customers.data.problems.create")}
          </Button>
        ) : null
      }
    >
      {group("problem")}
      {group("want")}
      {data.problems.earlier_notes.length ? (
        <div className="rounded-xl bg-surface-alt px-3 py-2 text-xs text-text-muted">
          <p className="mb-0.5 font-semibold text-text">{t("customers.data.problems.earlierNotes")}</p>
          <p>{data.problems.earlier_notes.join(", ")}</p>
        </div>
      ) : null}
      <p className="text-xs text-text-muted">
        {data.problems.reviewed_at
          ? t("customers.data.problems.reviewedAt", { date: formatDateTime(data.problems.reviewed_at) })
          : t("customers.data.problems.notReviewed")}
      </p>
      {save.isError ? (
        <p role="alert" className="text-xs text-danger">
          {errorText(save.error)}
        </p>
      ) : null}
      <div className="flex justify-end">
        <Button size="sm" onClick={() => save.mutate([...selected])} disabled={!dirty || save.isPending}>
          {save.isPending ? <Loader2 className="size-3.5 animate-spin" /> : selected.size ? t("common.save") : t("customers.data.problems.saveNone")}
        </Button>
      </div>
      <CreateProblemDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        customerId={customerId}
        categories={data.categories.filter((c) => c.is_active)}
        onCreated={(id) => setSelected((s) => new Set(s).add(id))}
      />
    </DataSection>
  )
}

function CreateProblemDialog({
  open,
  onClose,
  customerId,
  categories,
  onCreated,
}: {
  open: boolean
  onClose: () => void
  customerId: string
  categories: CustomerData["categories"]
  onCreated: (id: string) => void
}) {
  const { t } = useTranslation()
  const create = useCreateWaterProblem(customerId)
  const [name, setName] = useState("")
  const [kind, setKind] = useState<"problem" | "want" | "">("problem")
  const [cats, setCats] = useState<Set<string>>(new Set())
  const trimmed = name.trim()
  const valid = trimmed.length >= 1 && trimmed.length <= 80 && kind !== "" && cats.size > 0

  const close = () => {
    if (create.isPending) return
    setName("")
    setKind("problem")
    setCats(new Set())
    create.reset()
    onClose()
  }
  const submit = async () => {
    if (!valid) return
    const id = await create.mutateAsync({ name: trimmed, kind, categoryIds: [...cats] })
    onCreated(id)
    close()
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent>
        <DialogTitle>{t("customers.data.problems.createTitle")}</DialogTitle>
        <DialogDescription>{t("customers.data.problems.createHint")}</DialogDescription>
        <div className="space-y-1.5">
          <Label htmlFor="cdf-problem-name">{t("customers.data.problems.name")}</Label>
          <Input id="cdf-problem-name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <ChoiceSelect
          id="cdf-problem-kind"
          label={t("customers.data.problems.kind")}
          value={kind}
          options={(["problem", "want"] as const).map((v) => ({ value: v, label: t(`customers.data.problems.kindOptions.${v}`) }))}
          onChange={setKind}
        />
        <fieldset className="space-y-1">
          <legend className="mb-1 text-sm font-medium text-text">{t("customers.data.problems.solutions")}</legend>
          {categories.map((c) => (
            <label key={c.id} className="flex min-h-9 cursor-pointer items-center gap-2.5 text-sm text-text">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={cats.has(c.id)}
                onChange={() =>
                  setCats((s) => {
                    const next = new Set(s)
                    if (next.has(c.id)) next.delete(c.id)
                    else next.add(c.id)
                    return next
                  })
                }
              />
              {c.name}
            </label>
          ))}
        </fieldset>
        {create.isError ? (
          <p role="alert" className="text-xs text-danger">
            {errorText(create.error)}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button size="sm" onClick={submit} disabled={!valid || create.isPending}>
            {create.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
