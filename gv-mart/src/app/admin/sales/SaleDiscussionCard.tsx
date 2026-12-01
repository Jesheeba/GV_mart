import { useTranslation } from "react-i18next"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { EMPTY_DISCUSSION, discussionGaps, needsAmcQuestion, needsWarrantyQuestion, type DiscussedAnswer, type SaleCartState, type SaleDiscussion } from "./types"

/**
 * Owner 2026-12-01: "Did you discuss warranty / AMC with the customer?" — once
 * per sale, below the items. Yes lets the sale continue; No needs a reason.
 * Screen check only, nothing is saved (see SaleDiscussion in ./types).
 */
export function SaleDiscussionCard({ cart, setCart }: { cart: SaleCartState; setCart: (updater: (c: SaleCartState) => SaleCartState) => void }) {
  const { t } = useTranslation()
  const askWarranty = needsWarrantyQuestion(cart)
  const askAmc = needsAmcQuestion(cart)
  if (!askWarranty && !askAmc) return null

  const d = cart.discussion ?? EMPTY_DISCUSSION
  const gaps = discussionGaps(cart)
  const update = (patch: Partial<SaleDiscussion>) => setCart((c) => ({ ...c, discussion: { ...(c.discussion ?? EMPTY_DISCUSSION), ...patch } }))
  const options = (["yes", "no"] as const).map((v) => ({ value: v, label: t(`common.${v}`) }))

  const question = (key: "warranty" | "amc", answer: DiscussedAnswer | "", reason: string) => (
    <div className="space-y-2">
      <ChoiceSelect
        id={`sale-discussed-${key}`}
        label={t(`sales.discussion.${key}Question`)}
        value={answer}
        options={options}
        onChange={(v) => update(key === "warranty" ? { warranty: v } : { amc: v })}
        className="sm:max-w-xs"
      />
      {answer === "no" ? (
        <div className="space-y-1.5">
          <label htmlFor={`sale-discussed-${key}-reason`} className="block text-xs font-medium text-text-muted">
            {t("sales.discussion.reasonLabel")}
          </label>
          <Input
            id={`sale-discussed-${key}-reason`}
            maxLength={300}
            value={reason}
            onChange={(e) => update(key === "warranty" ? { warrantyReason: e.target.value } : { amcReason: e.target.value })}
            aria-invalid={gaps[key] ? true : undefined}
            aria-describedby={gaps[key] ? `sale-discussed-${key}-reason-error` : undefined}
          />
          {gaps[key] ? (
            <p id={`sale-discussed-${key}-reason-error`} className="text-xs text-danger">
              {t("sales.discussion.reasonRequired")}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )

  return (
    <Card size="sm" className="gap-3 px-4">
      <div className="px-1">
        <p className="text-sm font-semibold text-text">{t("sales.discussion.title")}</p>
        {gaps.warranty || gaps.amc ? <p className="text-xs text-text-muted">{t("sales.discussion.hint")}</p> : null}
      </div>
      <div className="space-y-3 px-1">
        {askWarranty ? question("warranty", d.warranty, d.warrantyReason) : null}
        {askAmc ? question("amc", d.amc, d.amcReason) : null}
      </div>
    </Card>
  )
}
