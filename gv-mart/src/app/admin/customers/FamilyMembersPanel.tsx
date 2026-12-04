import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Link, useNavigate } from "react-router-dom"
import { zodResolver } from "@hookform/resolvers/zod"
import { Controller, useForm } from "react-hook-form"
import { Loader2, Pencil, Plus, Star, Trash2, UserMinus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useToast } from "@/components/ui/toast-context"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { memberSchema, FAMILY_RELATIONS, MAX_FAMILY_SIZE, familyRatio, parseFamilySize, type MemberInput } from "@/lib/validation/customer"
import {
  useAddMember,
  useLogMemberGoogleReview,
  useMoveMemberOut,
  useRemoveMember,
  useSetCustomerFamilySize,
  useSetPrimaryMember,
  useUpdateMember,
} from "@/hooks/useCustomers"
import { useTaskPeople } from "@/hooks/useTasks"
import { formatDate } from "@/lib/formatDate"
import type { MemberRow } from "@/services/customers"
import { FIELD_W } from "@/lib/fieldWidth"
import { cn } from "@/lib/utils"

/** customers.family_size — total people in the household (members on record are capped at 5, this isn't).
 * Read-only for roles the customers write policy doesn't cover. */
function FamilySizeField({
  customerId,
  familySize,
  membersOnRecord,
  canEdit,
}: {
  customerId: string
  familySize: number | null
  membersOnRecord: number
  canEdit: boolean
}) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const setFamilySize = useSetCustomerFamilySize(customerId)
  const [raw, setRaw] = useState(familySize == null ? "" : String(familySize))
  const parsed = parseFamilySize(raw, membersOnRecord)
  const error = "error" in parsed ? parsed.error : null
  const dirty = !error && "value" in parsed && parsed.value !== familySize
  const ratio = familyRatio(membersOnRecord, familySize) ?? t("common.notSet")

  if (!canEdit) {
    return <p className="px-1 text-sm text-text-muted">{t("customers.detail.familyCounter", { value: ratio })}</p>
  }
  return (
    <form
      className="space-y-1.5 px-1"
      onSubmit={(e) => {
        e.preventDefault()
        if (!dirty || "error" in parsed) return
        setFamilySize.mutate(parsed.value, {
          onSuccess: () => toast.success(t("customers.detail.familySizeSaved")),
          onError: () => toast.error(t("common.actionFailed")),
        })
      }}
    >
      <Label htmlFor={`family-size-${customerId}`}>{t("customers.detail.familySize")}</Label>
      <div className="flex items-center gap-2">
        <Input
          id={`family-size-${customerId}`}
          type="number"
          inputMode="numeric"
          min={Math.max(1, membersOnRecord)}
          max={MAX_FAMILY_SIZE}
          className="w-24"
          placeholder={t("common.notSet")}
          aria-invalid={!!error}
          aria-describedby={`family-size-${customerId}-hint`}
          value={raw}
          onChange={(e) => setRaw(e.target.value)}
        />
        <Button type="submit" size="sm" variant="outline" disabled={!dirty || setFamilySize.isPending}>
          {setFamilySize.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.save")}
        </Button>
        <span className="text-sm font-semibold text-text">{t("customers.detail.familyCounter", { value: ratio })}</span>
      </div>
      <p id={`family-size-${customerId}-hint`} className={cn("text-xs", error ? "text-danger" : "text-text-muted")}>
        {t(error ?? "customers.detail.familySizeHint")}
      </p>
    </form>
  )
}

/** Inline edit form for ONE existing member — own useForm instance seeded
 * from that member's current values, mounted only while editing them.
 * Primary members can edit name/mobile like anyone else, but never get a
 * relation field (relation is meaningless for "this customer's relation to
 * themselves" — matches MemberFieldRow's same isPrimary-gated behavior in
 * the create-mode form). */
function MemberEditForm({ member, customerProfession, onDone }: { member: MemberRow; customerProfession?: string | null; onDone: () => void }) {
  const { t } = useTranslation()
  const updateMember = useUpdateMember(member.customer_id)
  const {
    register,
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<MemberInput>({
    resolver: zodResolver(memberSchema),
    mode: "onChange",
    defaultValues: {
      name: member.name,
      mobile: member.mobile,
      relation: member.relation ?? undefined,
      // The primary member IS the customer. The customer row's profession is the one the customer app edits, so it
      // wins for the primary; saving an older member copy would revert it. The DB keeps both in step from 20261216120000.
      profession: (member.is_primary ? (customerProfession || member.profession) : member.profession) ?? "",
      email: member.email ?? "",
    },
  })

  const onSave = handleSubmit((values) => {
    updateMember.mutate(
      {
        memberId: member.id,
        member: {
          name: values.name,
          mobile: values.mobile,
          relation: member.is_primary ? null : values.relation || null,
          profession: values.profession || null,
          email: values.email || null,
        },
      },
      { onSuccess: onDone }
    )
  })

  return (
    <form onSubmit={onSave} className="space-y-2">
      <div className="flex gap-2">
        <div className="flex-1 space-y-1">
          <Input placeholder={t("customers.form.memberName")} aria-invalid={!!errors.name} {...register("name")} />
          {errors.name ? <p className="text-xs text-danger">{t(errors.name.message!)}</p> : null}
        </div>
        <div className={cn(FIELD_W.mobile, "shrink-0 space-y-1")}>
          <Input placeholder={t("customers.form.memberMobile")} inputMode="numeric" maxLength={10} aria-invalid={!!errors.mobile} {...register("mobile")} />
          {errors.mobile ? <p className="text-xs text-danger">{t(errors.mobile.message!)}</p> : null}
        </div>
      </div>
      <div className="flex gap-2">
        <div className="flex-1 space-y-1">
          <Input placeholder={t("customers.form.memberProfession")} {...register("profession")} />
        </div>
        <div className="flex-1 space-y-1">
          <Input type="email" placeholder={t("customers.form.memberEmail")} aria-invalid={!!errors.email} {...register("email")} />
          {errors.email ? <p className="text-xs text-danger">{t(errors.email.message!)}</p> : null}
        </div>
      </div>
      {!member.is_primary ? (
        <Controller
          control={control}
          name="relation"
          render={({ field }) => (
            <ChoiceSelect
              id={`member-relation-${member.id}`}
              label={t("customers.form.memberRelation")}
              labelClassName="text-xs text-text-muted"
              value={field.value}
              options={FAMILY_RELATIONS.map((r) => ({ value: r, label: t(`customers.form.relation.${r}`) }))}
              onChange={field.onChange}
            />
          )}
        />
      ) : null}
      {updateMember.isError ? <p className="text-xs text-danger">{(updateMember.error as Error).message}</p> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" size="sm" disabled={updateMember.isPending}>
          {updateMember.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.save")}
        </Button>
      </div>
    </form>
  )
}

/**
 * Renders bare (no outer Card) so it drops cleanly into a tab panel that
 * already sits inside one (CustomerDetailPage's Family tab) or a card
 * already provided by the caller (CustomerFormPage's edit step) without
 * doubling up the border/shadow.
 */
export function FamilyMembersPanel({
  orgId,
  customerId,
  members,
  customerProfession,
  familySize = null,
  canEditFamilySize = false,
}: {
  orgId: string | undefined
  customerId: string
  members: MemberRow[]
  /** customers.profession — shown as the primary member's profession until they have their own. */
  customerProfession?: string | null
  /** customers.family_size (null = not set). */
  familySize?: number | null
  canEditFamilySize?: boolean
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [showAddForm, setShowAddForm] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [loggingReviewId, setLoggingReviewId] = useState<string | null>(null)
  const [confirmingRemove, setConfirmingRemove] = useState<string | null>(null)
  const [confirmingMoveOut, setConfirmingMoveOut] = useState<string | null>(null)
  const removeConfirmRef = useRef<HTMLButtonElement>(null)
  const moveOutConfirmRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (confirmingRemove) removeConfirmRef.current?.focus()
  }, [confirmingRemove])

  useEffect(() => {
    if (confirmingMoveOut) moveOutConfirmRef.current?.focus()
  }, [confirmingMoveOut])

  const addMember = useAddMember(orgId, customerId)
  const removeMember = useRemoveMember(customerId)
  const setPrimary = useSetPrimaryMember(customerId)
  const moveOut = useMoveMemberOut(orgId, customerId)
  const logReview = useLogMemberGoogleReview(customerId)
  // sale-review-member: names for "logged by" — the task people directory includes deactivated staff.
  const people = useTaskPeople(orgId)
  const personName = (id: string | null | undefined) => (id ? people.data?.find((p) => p.id === id)?.full_name : undefined)

  const {
    register,
    control,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<MemberInput>({ resolver: zodResolver(memberSchema), mode: "onChange" })

  const atCap = members.length >= 5

  const onAddMember = handleSubmit((values) => {
    addMember.mutate({ ...values, relation: values.relation || undefined, profession: values.profession || null }, {
      onSuccess: () => {
        reset()
        setShowAddForm(false)
      },
    })
  })

  return (
    <div className="space-y-3.5">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-lg font-semibold text-text">{t("customers.detail.membersTitle", { count: members.length })}</h2>
        <Button
          size="sm"
          variant="outline"
          disabled={atCap}
          title={atCap ? t("customers.form.maxMembersReached") : undefined}
          onClick={() => setShowAddForm((v) => !v)}
        >
          <Plus className="size-3.5" />
          {t("customers.detail.addMember")}
        </Button>
      </div>

      {atCap ? <p className="px-1 text-xs text-text-muted">{t("customers.form.maxMembersReached")}</p> : null}

      <FamilySizeField customerId={customerId} familySize={familySize} membersOnRecord={members.length} canEdit={canEditFamilySize} />

      <div className="grid grid-cols-1 gap-3.5 px-1 sm:grid-cols-2">
        {members.map((member) => {
          const isEditing = editingId === member.id
          return (
            <div key={member.id} className="rounded-[18px] border border-border bg-surface p-4">
              {isEditing ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-bold text-text">{member.name}</span>
                    {member.is_primary ? (
                      <span className="flex shrink-0 items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-bold text-accent">
                        <Star className="size-2.5 fill-current" />
                        {t("customers.detail.primary")}
                      </span>
                    ) : member.relation ? (
                      <span className="shrink-0 rounded-full bg-surface-alt px-2 py-0.5 text-[10px] font-bold text-text-muted">
                        {t(`customers.form.relation.${member.relation}`)}
                      </span>
                    ) : null}
                  </div>
                  <MemberEditForm member={member} customerProfession={customerProfession} onDone={() => setEditingId(null)} />

                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-border pt-2.5 text-xs">
                    {!member.is_primary && (
                      <button
                        type="button"
                        className="font-semibold text-text-muted hover:text-text disabled:opacity-50"
                        disabled={setPrimary.isPending}
                        onClick={() => setPrimary.mutate(member.id)}
                      >
                        {t("customers.detail.setPrimary")}
                      </button>
                    )}
                    {!member.is_primary && confirmingMoveOut !== member.id && (
                      <button
                        type="button"
                        className="flex items-center gap-1 font-semibold text-text-muted hover:text-text"
                        title={t("customers.detail.moveOut")}
                        onClick={() => setConfirmingMoveOut(member.id)}
                      >
                        <UserMinus className="size-3" />
                        {t("customers.detail.moveOut")}
                      </button>
                    )}
                    {confirmingMoveOut === member.id && (
                      <span className="flex items-center gap-1.5">
                        <span className="text-text-muted">{t("customers.detail.confirmMoveOut")}</span>
                        <button
                          ref={moveOutConfirmRef}
                          type="button"
                          className="font-semibold text-danger hover:underline"
                          disabled={moveOut.isPending}
                          onClick={() =>
                            moveOut.mutate(member, {
                              onSuccess: (newCustomer) => {
                                setConfirmingMoveOut(null)
                                navigate(`/admin/customers/${newCustomer.id}`)
                              },
                            })
                          }
                        >
                          {moveOut.isPending ? <Loader2 className="size-3 animate-spin" /> : t("customers.detail.confirm")}
                        </button>
                        <button type="button" className="text-text-muted hover:underline" onClick={() => setConfirmingMoveOut(null)}>
                          {t("common.cancel")}
                        </button>
                      </span>
                    )}
                    {!member.is_primary && confirmingRemove !== member.id && (
                      <button
                        type="button"
                        className="flex items-center gap-1 font-semibold text-danger hover:underline"
                        title={t("customers.detail.remove")}
                        onClick={() => setConfirmingRemove(member.id)}
                      >
                        <Trash2 className="size-3" />
                        {t("customers.detail.remove")}
                      </button>
                    )}
                    {confirmingRemove === member.id && (
                      <span className="flex items-center gap-1.5">
                        <span className="text-text-muted">{t("customers.detail.confirmRemove")}</span>
                        <button
                          ref={removeConfirmRef}
                          type="button"
                          className="font-semibold text-danger hover:underline"
                          disabled={removeMember.isPending}
                          onClick={() => removeMember.mutate(member.id, { onSuccess: () => setConfirmingRemove(null) })}
                        >
                          {removeMember.isPending ? <Loader2 className="size-3 animate-spin" /> : t("customers.detail.confirm")}
                        </button>
                        <button type="button" className="text-text-muted hover:underline" onClick={() => setConfirmingRemove(null)}>
                          {t("common.cancel")}
                        </button>
                      </span>
                    )}
                    {member.is_primary ? <span className="text-text-muted">{t("customers.detail.primaryLocked")}</span> : null}
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-bold text-text">{member.name}</span>
                    {member.is_primary ? (
                      <span className="flex shrink-0 items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-bold text-accent">
                        <Star className="size-2.5 fill-current" />
                        {t("customers.detail.primary")}
                      </span>
                    ) : member.relation ? (
                      <span className="shrink-0 rounded-full bg-surface-alt px-2 py-0.5 text-[10px] font-bold text-text-muted">
                        {t(`customers.form.relation.${member.relation}`)}
                      </span>
                    ) : null}
                  </div>

                  {loggingReviewId === member.id ? (
                    <div className="flex items-center gap-1">
                      {Array.from({ length: 5 }, (_, i) => (
                        <button
                          key={i}
                          type="button"
                          disabled={logReview.isPending}
                          aria-label={t("customers.detail.rateStars", { count: i + 1 })}
                          onClick={() => logReview.mutate({ memberId: member.id, stars: i + 1 }, { onSuccess: () => setLoggingReviewId(null) })}
                        >
                          <Star className="size-4 text-border hover:fill-warning hover:text-warning" />
                        </button>
                      ))}
                      <button type="button" className="ml-1 text-[11px] font-semibold text-text-muted hover:text-text" onClick={() => setLoggingReviewId(null)}>
                        {t("common.cancel")}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="flex w-fit items-center gap-1.5 text-xs font-semibold text-text-muted hover:text-text"
                      onClick={() => setLoggingReviewId(member.id)}
                      title={member.google_review_stars ? t("customers.detail.googleReview") : t("customers.detail.logGoogleReview")}
                    >
                      <span>{t("customers.detail.googleReview")}</span>
                      <span
                        className={`size-3 shrink-0 rounded-[3px] ${member.google_review_stars ? "bg-success" : "bg-danger"}`}
                        aria-hidden="true"
                      />
                    </button>
                  )}
                  {member.google_review_stars && member.google_review_logged_at ? (
                    <p className="text-[11px] text-text-muted">
                      {personName(member.google_review_logged_by)
                        ? t("customers.detail.reviewLoggedOnBy", { date: formatDate(member.google_review_logged_at), name: personName(member.google_review_logged_by) })
                        : t("customers.detail.reviewLoggedOn", { date: formatDate(member.google_review_logged_at) })}
                      {member.google_review_invoice_id ? (
                        <>
                          {" · "}
                          <Link to={`/admin/sales/invoices/${member.google_review_invoice_id}`} className="font-medium text-accent underline">
                            {t("customers.detail.reviewViewSale")}
                          </Link>
                        </>
                      ) : null}
                    </p>
                  ) : null}

                  <div className="flex justify-end">
                    <button
                      type="button"
                      className="flex items-center gap-1 text-xs font-semibold text-danger hover:underline"
                      onClick={() => setEditingId(member.id)}
                    >
                      <Pencil className="size-3" />
                      {t("customers.detail.editMember")}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>

      {showAddForm ? (
        <form onSubmit={onAddMember} className="space-y-2 border-t border-border px-1 pt-3.5">
          <div className="flex gap-2">
            <div className="flex-1 space-y-1">
              <Input placeholder={t("customers.form.memberName")} aria-invalid={!!errors.name} {...register("name")} />
              {errors.name ? <p className="text-xs text-danger">{t(errors.name.message!)}</p> : null}
            </div>
            <div className={cn(FIELD_W.mobile, "shrink-0 space-y-1")}>
              <Input placeholder={t("customers.form.memberMobile")} inputMode="numeric" maxLength={10} aria-invalid={!!errors.mobile} {...register("mobile")} />
              {errors.mobile ? <p className="text-xs text-danger">{t(errors.mobile.message!)}</p> : null}
            </div>
          </div>
          <div className="flex gap-2">
            <div className="flex-1 space-y-1">
              <Input placeholder={t("customers.form.memberProfession")} {...register("profession")} />
            </div>
            <div className="flex-1 space-y-1">
              <Input type="email" placeholder={t("customers.form.memberEmail")} aria-invalid={!!errors.email} {...register("email")} />
              {errors.email ? <p className="text-xs text-danger">{t(errors.email.message!)}</p> : null}
            </div>
          </div>
          <Controller
            control={control}
            name="relation"
            render={({ field }) => (
              <ChoiceSelect
                id="member-relation-new"
                label={t("customers.form.memberRelation")}
                labelClassName="text-xs text-text-muted"
                value={field.value}
                options={FAMILY_RELATIONS.map((r) => ({ value: r, label: t(`customers.form.relation.${r}`) }))}
                onChange={field.onChange}
              />
            )}
          />
          {addMember.isError ? <p className="text-xs text-danger">{(addMember.error as Error).message}</p> : null}
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setShowAddForm(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" size="sm" disabled={addMember.isPending}>
              {addMember.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.save")}
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  )
}
