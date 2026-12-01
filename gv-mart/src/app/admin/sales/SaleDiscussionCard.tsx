import { useTranslation } from "react-i18next"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { EMPTY_DISCUSSION, discussionGaps, needsQuestion, readDiscussion, type DiscussionKey, type SaleCartState, type SaleDiscussion } from "./types"

/**
 * Owner 2026-12-01: Yes/No checks staff must answer before billing — "No"
 * needs a reason. Items step: warranty + AMC discussed with the customer.
 * Review step: Google review taken. Screen check only, nothing is saved
 * (see SaleDiscussion in ./types).
 */
export function SaleDiscussionCard({
  cart,
  setCart,
  keys,
  title,
}: {
  cart: SaleCartState
  setCart: (updater: (c: SaleCartState) => SaleCartState) => void
  keys: readonly DiscussionKey[]
  /** i18n key of the card heading. */
  title: string
}) {
  const { t } = useTranslation()
  const asked = keys.filter((k) => needsQuestion(cart, k))
  if (asked.length === 0) return null

  const d = readDiscussion(cart)
  const gaps = discussionGaps(cart)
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
