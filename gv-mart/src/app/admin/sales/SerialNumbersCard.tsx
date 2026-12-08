import { useRef, type KeyboardEvent } from "react"
import { useTranslation } from "react-i18next"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { ScanSerialButton } from "@/components/shared/ScanSerialButton"
import { SERIAL_MAX, lineSerials, needsSerialQuestion, serialProblems, type DiscussedAnswer, type SaleCartState } from "./types"

/**
 * serial numbers S2 (owner 2026-12-07): "Add serial numbers?" on the Items step when a product has Warranty.
 * Yes → one box per unit. A handheld scanner types the serial and presses Enter: Enter jumps to the next empty
 * box and never submits or moves the step. Blank boxes are allowed (added later on the warranty).
 */
export function SerialNumbersCard({
  cart,
  setCart,
}: {
  cart: SaleCartState
  setCart: (updater: (c: SaleCartState) => SaleCartState) => void
}) {
  const { t } = useTranslation()
  const boxesRef = useRef<HTMLDivElement>(null)
  if (!needsSerialQuestion(cart)) return null

  const answer = cart.serialsAnswer ?? ""
  const problems = serialProblems(cart)
  const options = (["yes", "no"] as const).map((v) => ({ value: v, label: t(`common.${v}`) }))

  function setSerial(lineIndex: number, unit: number, value: string) {
    setCart((c) => ({
      ...c,
      productLines: c.productLines.map((l, i) => {
        if (i !== lineIndex) return l
        const serials = lineSerials(l)
        serials[unit] = value
        return { ...l, serials }
      }),
    }))
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter") return
    e.preventDefault()
    const boxes = Array.from(boxesRef.current?.querySelectorAll<HTMLInputElement>("input[data-serial]") ?? [])
    const at = boxes.indexOf(e.currentTarget)
    const next = [...boxes.slice(at + 1), ...boxes.slice(0, at)].find((b) => !b.value.trim())
    next?.focus()
  }

  return (
    <Card size="sm" className="gap-3 px-4">
      <div className="space-y-1 px-1">
        <ChoiceSelect
          id="sale-serials-answer"
          label={t("sales.serials.question")}
          value={answer}
          options={options}
          onChange={(v) => setCart((c) => ({ ...c, serialsAnswer: v as DiscussedAnswer | "" }))}
          error={answer ? undefined : t("sales.serials.answerRequired")}
          className="sm:max-w-xs"
        />
        <p className="text-xs text-text-muted">{t(answer === "no" ? "sales.serials.laterNote" : "sales.serials.hint")}</p>
      </div>

      {answer === "yes" ? (
        <div ref={boxesRef} className="space-y-3 px-1">
          {cart.productLines.map((line, li) =>
            line.warranty ? (
              <fieldset key={li} className="space-y-2 border-t border-border pt-2">
                <legend className="text-sm font-medium text-text">{line.name}</legend>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {lineSerials(line).map((value, ui) => {
                    const id = `sale-serial-${li}-${ui}`
                    const problem = problems[`${li}:${ui}`]
                    return (
                      <div key={ui} className="space-y-1">
                        <label htmlFor={id} className="block text-xs font-medium text-text-muted">
                          {t("sales.serials.unitLabel", { n: ui + 1 })}
                        </label>
                        <div className="flex items-center gap-2">
                        <Input
                          id={id}
                          data-serial
                          value={value}
                          maxLength={SERIAL_MAX + 8}
                          autoComplete="off"
                          autoCapitalize="characters"
                          spellCheck={false}
                          onChange={(e) => setSerial(li, ui, e.target.value)}
                          onKeyDown={onKeyDown}
                          aria-invalid={problem ? true : undefined}
                          aria-describedby={problem ? `${id}-error` : undefined}
                        />
                        <ScanSerialButton label={t("scan.button", { n: ui + 1 })} onScan={(v) => setSerial(li, ui, v)} />
                        </div>
                        {problem ? (
                          <p id={`${id}-error`} role="alert" className="text-xs text-danger">
                            {t(`sales.serials.errors.${problem.kind}`, { serial: problem.serial, max: SERIAL_MAX })}
                          </p>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              </fieldset>
            ) : null
          )}
        </div>
      ) : null}
    </Card>
  )
}
