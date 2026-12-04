import { useTranslation } from "react-i18next"
import { Star } from "lucide-react"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { EMPTY_DISCUSSION, discussionGaps, needsQuestion, readDiscussion, reviewYesGaps, type DiscussionKey, type SaleCartState, type SaleDiscussion } from "./types"

/**
 * Owner 2026-12-01: Yes/No checks staff must answer before billing — "No"
 * needs a reason. Items step: AMC discussed with the customer.
 * Review step: Google review taken. AMC answer and "No" reasons are screen-only; a review "Yes" names the
 * family member + stars, which NewSalePage saves to that member after Generate (sale-review-member).
 */
export function SaleDiscussionCard({
  cart,
  setCart,
  keys,
  title,
  members = [],
}: {
  cart: SaleCartState
  setCart: (updater: (c: SaleCartState) => SaleCartState) => void
  keys: readonly DiscussionKey[]
  /** i18n key of the card heading. */
  title: string
  /** The sale customer's active family members — the review "Yes" picker. */
  members?: readonly { id: string; name: string }[]
}) {
  const { t } = useTranslation()
  const asked = keys.filter((k) => needsQuestion(cart, k))
  if (asked.length === 0) return null

  const d = readDiscussion(cart)
  const memberIds = members.map((m) => m.id)
  const gaps = discussionGaps(cart, memberIds)
  const yesGaps = reviewYesGaps(d, memberIds)
  const update = (patch: Partial<SaleDiscussion>) => setCart((c) => ({ ...c, discussion: { ...EMPTY_DISCUSSION, ...c.discussion, ...patch } }))
  const options = (["yes", "no"] as const).map((v) => ({ value: v, label: t(`common.${v}`) }))

  return (
    <Card size="sm" className="gap-3 px-4">
      <div className="px-1">
        <p className="text-sm font-semibold text-text">{t(title)}</p>
        {asked.some((k) => gaps[k]) ? <p className="text-xs text-text-muted">{t("sales.discussion.hint")}</p> : null}
      </div>
      <div className="space-y-3 px-1">
        {asked.map((key) => {
          const reasonKey = `${key}Reason` as const
          const reasonId = `sale-discussed-${key}-reason`
          return (
            <div key={key} className="space-y-2">
              <ChoiceSelect
                id={`sale-discussed-${key}`}
                label={t(`sales.discussion.${key}Question`)}
                value={d[key]}
                options={options}
                onChange={(v) => update({ [key]: v })}
                className="sm:max-w-xs"
              />
              {key === "review" && d.review === "yes" ? (
                members.length === 0 ? (
                  <p className="text-xs text-danger">{t("sales.discussion.reviewNoMembers")}</p>
                ) : (
                  <div className="space-y-2">
                    <ChoiceSelect
                      id="sale-review-member"
                      label={t("sales.discussion.reviewMemberLabel")}
                      value={memberIds.includes(d.reviewMemberId) ? d.reviewMemberId : ""}
                      options={members.map((m) => ({ value: m.id, label: m.name }))}
                      onChange={(v) => update({ reviewMemberId: v })}
                      error={yesGaps.member ? t("sales.discussion.reviewMemberRequired") : undefined}
                      className="sm:max-w-xs"
                    />
                    <fieldset className="space-y-1">
                      <legend className="text-xs font-medium text-text-muted">{t("sales.discussion.reviewStarsLabel")}</legend>
                      <div className="flex items-center gap-1">
                        {Array.from({ length: 5 }, (_, i) => (
                          <button
                            key={i}
                            type="button"
                            aria-label={t("customers.detail.rateStars", { count: i + 1 })}
                            aria-pressed={d.reviewStars === i + 1}
                            onClick={() => update({ reviewStars: i + 1 })}
                          >
                            <Star className={`size-5 ${i < d.reviewStars ? "fill-warning text-warning" : "text-border hover:text-warning"}`} />
                          </button>
                        ))}
                      </div>
                      {yesGaps.stars ? <p className="text-xs text-danger">{t("sales.discussion.reviewStarsRequired")}</p> : null}
                    </fieldset>
                  </div>
                )
              ) : null}
              {d[key] === "no" ? (
                <div className="space-y-1.5">
                  <label htmlFor={reasonId} className="block text-xs font-medium text-text-muted">
                    {t("sales.discussion.reasonLabel")}
                  </label>
                  <Input
                    id={reasonId}
                    maxLength={300}
                    value={d[reasonKey]}
                    onChange={(e) => update({ [reasonKey]: e.target.value })}
                    aria-invalid={gaps[key] ? true : undefined}
                    aria-describedby={gaps[key] ? `${reasonId}-error` : undefined}
                  />
                  {gaps[key] ? (
                    <p id={`${reasonId}-error`} className="text-xs text-danger">
                      {t("sales.discussion.reasonRequired")}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          )
        })}
      </div>
    </Card>
  )
}
