import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Loader2, Pencil, Plus, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable"
import { QuickAddItem } from "@/components/shared/QuickAddItem"
import type { QuickAddItemOptions } from "@/hooks/useCanQuickAddItem"
import type { QuickItemType } from "@/lib/quickAddItem"
import { FIELD_W } from "@/lib/fieldWidth"
import { initialFormValues, resolveOptions, selectNeedsChoice, validateFields } from "@/lib/crudForm"
import { focusChoice } from "@/lib/utils"

// Supabase/PostgREST rejections (PostgrestError) are plain objects with a
// `.message` string but are not `instanceof Error`, so a naive instanceof
// check falls through to `String(e)` → the literal text "[object Object]".
function extractErrorMessage(e: unknown): string {
  if (e instanceof Error) return e.message
  if (typeof e === "object" && e !== null && "message" in e && typeof (e as { message: unknown }).message === "string") {
    return (e as { message: string }).message
  }
  return String(e)
}

export type CrudFieldOption = { value: string; label: string }

export type CrudFieldDef = {
  key: string
  label: string
  type: "text" | "number" | "email" | "tel" | "url" | "select" | "textarea" | "creatable"
  // Either a static list, or derived from the form's current in-progress
  // values — e.g. a Model select filtered down to whichever Brand is
  // currently selected in the same open form. Re-evaluated on every render
  // while the form is open, so it stays in sync as the user edits other
  // fields.
  options?: CrudFieldOption[] | ((values: Record<string, string>) => CrudFieldOption[])
  step?: string
  placeholder?: string
  // "creatable" only — lets the field's own search box create a brand-new
  // option (e.g. a new Brand or Model) without leaving this form, instead of
  // requiring it to already exist elsewhere first. Returns the newly created
  // option so the field can select it immediately.
  onCreateOption?: (query: string, values: Record<string, string>) => Promise<CrudFieldOption>
  // "creatable" only — when non-null, creating a new option is blocked and
  // this message is shown instead (e.g. "pick a brand first").
  createDisabled?: (values: Record<string, string>) => string | null
  // "creatable" only — text of the add option (default: + Add "<typed>").
  createOptionLabel?: (query: string) => string
  // "+ Add product / spare" under the field (product-one-name); the new item is picked right away.
  quickAdd?: { itemType: QuickItemType; options: QuickAddItemOptions }
  // Client-side type checking, enforced in submit() before onCreate/onUpdate
  // ever sees the values (this component isn't a real <form>, so a plain
  // `required` attribute on the <input> would never block the Save button).
  required?: boolean
  min?: number
  max?: number
  pattern?: string
  patternMessage?: string
  // A disabled, non-editable field whose displayed value is recomputed from
  // the form's other in-progress values on every render (e.g. a monthly rate
  // shown live as the user types a yearly rate). Never validated and never
  // part of the submitted values — the caller derives the real persisted
  // value the same way server-side, so nothing here needs to reach onCreate/
  // onUpdate.
  readOnly?: boolean
  deriveValue?: (values: Record<string, string>) => string
  // What a brand-new row starts with. Only for status-like selects whose DB default matches (every
  // is_active "true", a pending approval, a "No" flag) — any other select starts at "Select…" and must
  // be picked (choice-no-preselect). Edit mode always shows the row's own value instead.
  defaultValue?: string
}

/**
 * A text box that searches `options` as you type and, when nothing matches,
 * offers to create a brand-new option in place (via `field.onCreateOption`)
 * — e.g. typing a Brand name that doesn't exist yet creates it without
 * leaving the Product form. Stores the selected option's `value` (an id)
 * in the parent form's values, same as a plain "select" field.
 */
export function CreatableSelectField({
  field,
  value,
  values,
  onChange,
}: {
  field: CrudFieldDef
  value: string
  values: Record<string, string>
  onChange: (next: string) => void
}) {
  const { t } = useTranslation()
  const options = resolveOptions(field, values)
  const selected = options.find((o) => o.value === value)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    function onPointerDown(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener("mousedown", onPointerDown)
    return () => document.removeEventListener("mousedown", onPointerDown)
  }, [])

  const q = query.trim()
  const term = q.toLowerCase()
  const filtered = term ? options.filter((o) => o.label.toLowerCase().includes(term)) : options
  const exactMatch = options.some((o) => o.label.trim().toLowerCase() === term)
  const blockedReason = field.createDisabled ? field.createDisabled(values) : null

  async function handleCreate() {
    if (!field.onCreateOption || !q || blockedReason) return
    setCreating(true)
    setCreateError(null)
    try {
      const created = await field.onCreateOption(q, values)
      onChange(created.value)
      setOpen(false)
      setQuery("")
    } catch (e) {
      setCreateError(extractErrorMessage(e))
    } finally {
      setCreating(false)
    }
  }

  return (
    <div ref={containerRef} className="relative">
      <Input
        id={`f-${field.key}`}
        placeholder={field.placeholder}
        value={open ? query : (selected?.label ?? "")}
        onFocus={() => {
          setQuery(selected?.label ?? "")
          setOpen(true)
        }}
        onChange={(e) => {
          setQuery(e.target.value)
          setCreateError(null)
          setOpen(true)
        }}
      />
      {open ? (
        <div className="absolute z-10 mt-1 max-h-56 w-full overflow-auto rounded-xl border border-border bg-surface py-1 shadow-lg">
          {filtered.map((o) => (
            <button
              key={o.value}
              type="button"
              className="block w-full px-3 py-2 text-left text-sm text-text hover:bg-surface-alt"
              onClick={() => {
                onChange(o.value)
                setOpen(false)
                setQuery("")
              }}
            >
              {o.label}
            </button>
          ))}
          {!filtered.length ? <p className="px-3 py-2 text-xs text-text-muted">{t("common.noMatches")}</p> : null}
          {field.onCreateOption && q && !exactMatch ? (
            blockedReason ? (
              <p className="px-3 py-2 text-xs text-text-muted">{blockedReason}</p>
            ) : (
              <button
                type="button"
                disabled={creating}
                className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-sm font-medium text-accent hover:bg-surface-alt disabled:opacity-50"
                onClick={handleCreate}
              >
                {creating ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
                {field.createOptionLabel ? field.createOptionLabel(q) : t("common.addNewOption", { value: q })}
              </button>
            )
          ) : null}
        </div>
      ) : null}
      {createError ? <p className="mt-1 text-xs text-danger">{createError}</p> : null}
    </div>
  )
}

/**
 * Generic add/edit/delete table for simple flat master entities (Brands,
 * Spares, Gifts, Incentive Rules…). Entities with real relational structure
 * (Models, Products, AMC Plans, Settings) get bespoke UI instead.
 */
export function EntityCrudTable<T extends Record<string, unknown>>({
  fields,
  rows,
  columns,
  getId,
  loading,
  error,
  onRetry,
  onCreate,
  onUpdate,
  onDelete,
  isMutating,
  addLabel,
  emptyMessage,
  toFormValues,
  checkCanDelete,
  cannotDeleteMessage,
}: {
  fields: CrudFieldDef[]
  rows: T[]
  columns: DataTableColumn<T>[]
  getId: (row: T) => string
  loading: boolean
  error: string | null
  // Also (re)used as a pre-edit refresh — see openEditForm below. Every
  // existing caller already passes `() => refetch()`, which already
  // returns a Promise despite this being typed `void` historically; widened
  // here rather than adding a second prop every caller would need to wire.
  onRetry: () => void | Promise<unknown>
  onCreate: (values: Record<string, string>) => Promise<unknown>
  onUpdate: (id: string, values: Record<string, string>) => Promise<unknown>
  onDelete: (id: string) => Promise<unknown>
  isMutating: boolean
  addLabel: string
  emptyMessage: string
  toFormValues: (row: T) => Record<string, string>
  // Optional pre-check run when the trash icon is clicked, before the
  // confirm step — the real guard is always server-side (the delete RPC
  // itself refuses and this component surfaces that error either way), this
  // is only so a referenced row shows "can't delete, use Skip" immediately
  // instead of after a wasted confirm click.
  checkCanDelete?: (id: string) => Promise<boolean>
  cannotDeleteMessage?: string
}) {
  const { t } = useTranslation()
  const [formOpen, setFormOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editLoadingId, setEditLoadingId] = useState<string | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null)
  const [blockedDeleteId, setBlockedDeleteId] = useState<string | null>(null)
  const [checkingDeleteId, setCheckingDeleteId] = useState<string | null>(null)
  // Always current, unlike `rows` captured in openEditForm's own closure —
  // read after awaiting onRetry() below, once the parent's query has
  // actually re-rendered this component with fresh data.
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  // Mutations are fire-and-forget from this component's point of view unless
  // we await them — without this, a failed create/update/delete (network,
  // RLS, validation) closed the form / cleared the confirm row exactly as if
  // it had succeeded, with no error shown anywhere and the row silently
  // never appearing. Every onCreate/onUpdate/onDelete caller now passes a
  // mutateAsync-backed promise so we can catch and surface failures here.
  const [formError, setFormError] = useState<string | null>(null)
  // Client-side validation failure, shown under the field it belongs to (server errors stay in formError).
  const [fieldError, setFieldError] = useState<{ key: string; message: string } | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false)

  function openAddForm() {
    setEditingId(null)
    // Selects start at a visible, disabled "Select…" placeholder (rendered below) instead of their first
    // option, so what's shown always matches what would be submitted and staff must actually choose.
    setValues(initialFormValues(fields))
    setFormError(null)
    setFieldError(null)
    setFormOpen(true)
  }
  // Refetches before seeding the form — a stale client-side cache (e.g. a
  // long-lived tab with refetchOnWindowFocus off, see queryClient.ts) would
  // otherwise seed the form with an outdated row, and saving would silently
  // overwrite any out-of-band change (another admin's device, a service-role
  // fix, a migration backfill) with that stale snapshot. Blocks briefly
  // rather than opening-then-reseeding, so it can never clobber in-progress
  // typing the way a background reseed could.
  //
  // Reads the row straight out of onRetry()'s OWN resolved value
  // (`refetch()`'s QueryObserverResult.data), not out of `rows`/rowsRef —
  // awaiting the refetch promise only guarantees React Query's cache is
  // updated, not that this component has already re-rendered with the new
  // `rows` prop by the next line (that requires a render React hasn't
  // necessarily flushed yet). The resolved value has no such gap: it's the
  // fetch result itself, not something waiting on a prop to propagate.
  async function openEditForm(row: T) {
    const id = getId(row)
    setEditLoadingId(id)
    let refreshed: unknown
    try {
      refreshed = await Promise.resolve(onRetry())
    } finally {
      setEditLoadingId(null)
    }
    const refreshedRows = (refreshed as { data?: T[] } | undefined)?.data
    const fresh = (refreshedRows ?? rowsRef.current).find((r) => getId(r) === id) ?? row
    setEditingId(id)
    setValues(toFormValues(fresh))
    setFormError(null)
    setFieldError(null)
    setFormOpen(true)
  }
  function closeForm() {
    setFormOpen(false)
    setEditingId(null)
    setFormError(null)
    setFieldError(null)
    setConfirmDiscardOpen(false)
  }
  // Discarding a fresh, still-empty Add form loses nothing, so it closes
  // immediately. Discarding an in-progress edit silently would lose real
  // unsaved changes with no way back, so that path requires an explicit
  // confirm step first (mirrors DraftBanner's discard-confirm pattern).
  function requestCloseForm() {
    if (editingId) setConfirmDiscardOpen(true)
    else closeForm()
  }
  async function submit() {
    setFormError(null)
    const validationError = validateFields(fields, values, t)
    setFieldError(validationError)
    if (validationError) {
      focusChoice(`f-${validationError.key}`)
      return
    }
    try {
      if (editingId) await onUpdate(editingId, values)
      else await onCreate(values)
      closeForm()
    } catch (e) {
      setFormError(extractErrorMessage(e))
    }
  }
  function setField(key: string, next: string) {
    setValues((v) => ({ ...v, [key]: next }))
    setFieldError((e) => (e?.key === key ? null : e))
  }
  async function handleConfirmDelete(id: string) {
    setFormError(null)
    setIsDeleting(true)
    try {
      await onDelete(id)
      setConfirmingDeleteId(null)
    } catch (e) {
      setFormError(extractErrorMessage(e))
    } finally {
      setIsDeleting(false)
    }
  }
  async function handleDeleteClick(id: string) {
    if (!checkCanDelete) {
      setConfirmingDeleteId(id)
      return
    }
    setCheckingDeleteId(id)
    try {
      const canDelete = await checkCanDelete(id)
      if (canDelete) setConfirmingDeleteId(id)
      else setBlockedDeleteId(id)
    } finally {
      setCheckingDeleteId(null)
    }
  }

  const actionColumn: DataTableColumn<T> = {
    key: "__actions",
    header: "",
    className: "text-right",
    render: (row) => {
      const id = getId(row)
      return (
        <div className="flex items-center justify-end gap-1">
          {confirmingDeleteId === id ? (
            <span className="flex items-center gap-1.5 text-xs">
              <button
                type="button"
                className="text-danger hover:underline disabled:opacity-50"
                disabled={isDeleting}
                onClick={() => handleConfirmDelete(id)}
              >
                {isDeleting ? <Loader2 className="size-3 animate-spin" /> : t("masters.confirmDelete")}
              </button>
              <button
                type="button"
                className="text-text-muted hover:underline disabled:opacity-50"
                disabled={isDeleting}
                onClick={() => setConfirmingDeleteId(null)}
              >
                {t("common.cancel")}
              </button>
            </span>
          ) : blockedDeleteId === id ? (
            <span className="flex items-center gap-1.5 text-xs text-text-muted">
              {cannotDeleteMessage ?? t("masters.cannotDeleteInUse")}
              <button type="button" className="font-medium hover:underline" onClick={() => setBlockedDeleteId(null)}>
                {t("common.ok")}
              </button>
            </span>
          ) : (
            <>
              <Button size="icon-xs" variant="ghost" title={t("masters.edit")} disabled={editLoadingId === id} onClick={() => openEditForm(row)}>
                {editLoadingId === id ? <Loader2 className="size-3.5 animate-spin" /> : <Pencil className="size-3.5" />}
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                title={t("masters.delete")}
                disabled={checkingDeleteId === id}
                onClick={() => handleDeleteClick(id)}
              >
                {checkingDeleteId === id ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5 text-danger" />}
              </Button>
            </>
          )}
        </div>
      )
    },
  }

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button size="sm" variant="accent" onClick={openAddForm}>
          <Plus className="size-3.5" />
          {addLabel}
        </Button>
      </div>

      {formError && !formOpen ? <p className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{formError}</p> : null}

      {/* Add/Edit opens as a popup (2026-11-27) instead of inline above the table, so it's visible
          wherever the row's edit icon was clicked. Esc / backdrop / X go through requestCloseForm, so an
          edit still asks before discarding. */}
      <Dialog open={formOpen} onOpenChange={(open) => !open && requestCloseForm()}>
        <DialogContent className="max-w-2xl">
          <DialogTitle>{editingId ? t("masters.edit") : addLabel}</DialogTitle>
          {formError ? <p className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{formError}</p> : null}
          {confirmDiscardOpen ? (
            <p className="flex flex-wrap items-center gap-1.5 rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">
              {t("masters.confirmDiscard")}
              <button type="button" className="font-medium hover:underline" onClick={closeForm}>
                {t("common.yes")}
              </button>
              <span aria-hidden="true">·</span>
              <button type="button" className="font-medium hover:underline" onClick={() => setConfirmDiscardOpen(false)}>
                {t("common.no")}
              </button>
            </p>
          ) : null}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {fields.map((f) => (
              <div key={f.key} className={`space-y-1 ${f.type === "textarea" ? "col-span-2 sm:col-span-3" : ""}`}>
                <Label htmlFor={`f-${f.key}`}>{f.label}</Label>
                {f.type === "creatable" ? (
                  <CreatableSelectField
                    field={f}
                    value={values[f.key] ?? ""}
                    values={values}
                    onChange={(next) => setField(f.key, next)}
                  />
                ) : f.type === "select" ? (
                  <select
                    id={`f-${f.key}`}
                    value={values[f.key] ?? ""}
                    onChange={(e) => setField(f.key, e.target.value)}
                    aria-invalid={fieldError?.key === f.key || undefined}
                    aria-describedby={fieldError?.key === f.key ? `f-${f.key}-error` : undefined}
                    className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-surface-alt disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20"
                  >
                    {selectNeedsChoice(f, values) ? (
                      <option value="">{t("common.notSet")}</option>
                    ) : null}
                    {resolveOptions(f, values).map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                ) : f.type === "textarea" ? (
                  <textarea
                    id={`f-${f.key}`}
                    rows={3}
                    placeholder={f.placeholder}
                    value={values[f.key] ?? ""}
                    onChange={(e) => setField(f.key, e.target.value)}
                    aria-invalid={fieldError?.key === f.key || undefined}
                    aria-describedby={fieldError?.key === f.key ? `f-${f.key}-error` : undefined}
                    className="w-full min-w-0 rounded-xl border border-input bg-surface px-3.5 py-2.5 text-sm text-text transition-colors outline-none placeholder:text-text-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"
                  />
                ) : f.readOnly ? (
                  <Input id={`f-${f.key}`} type={f.type} disabled className={f.type === "number" ? FIELD_W.amount : undefined} value={f.deriveValue ? f.deriveValue(values) : (values[f.key] ?? "")} />
                ) : (
                  <Input
                    id={`f-${f.key}`}
                    type={f.type}
                    step={f.step}
                    min={f.min}
                    max={f.max}
                    pattern={f.pattern}
                    // Number/tel fields get a fitted width inside their grid cell (input-density);
                    // numbers use the decimal keypad, not numeric, because field defs don't say
                    // whether a number is integer-only.
                    inputMode={f.type === "number" ? "decimal" : undefined}
                    className={f.type === "number" ? FIELD_W.amount : f.type === "tel" ? FIELD_W.mobile : undefined}
                    placeholder={f.placeholder}
                    value={values[f.key] ?? ""}
                    onChange={(e) => setField(f.key, e.target.value)}
                    aria-invalid={fieldError?.key === f.key || undefined}
                    aria-describedby={fieldError?.key === f.key ? `f-${f.key}-error` : undefined}
                  />
                )}
                {f.quickAdd ? <QuickAddItem itemType={f.quickAdd.itemType} options={f.quickAdd.options} onAdded={(item) => setField(f.key, item.id)} /> : null}
                {fieldError?.key === f.key ? (
                  <p id={`f-${f.key}-error`} role="alert" className="text-xs text-danger">
                    {fieldError.message}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={requestCloseForm}>
              {t("common.cancel")}
            </Button>
            <Button size="sm" onClick={submit} disabled={isMutating}>
              {isMutating ? <Loader2 className="size-3.5 animate-spin" /> : t("common.save")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <DataTable
        columns={[...columns, actionColumn]}
        rows={rows}
        rowKey={getId}
        loading={loading}
        error={error}
        onRetry={onRetry}
        emptyMessage={emptyMessage}
      />
    </div>
  )
}

