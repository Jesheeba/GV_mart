import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { ChevronDown } from "lucide-react"
import { Button } from "@/components/ui/button"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { useAccountsExpenses, useVoidExpense } from "@/hooks/useAccounts"
import { formatDate } from "@/lib/formatDate"
import { cn } from "@/lib/utils"
import { BEHAVIOURS, COST_CENTRES, MAIN_GROUPS, type AccountsExpenseLine } from "@/services/accounts"
import type { DateRange } from "@/services/reports"
import { moneyExact } from "./accountsFormat"
import { classKeys, groupExpenses, lineKey, type AccountsPanel, type ExpenseFilter } from "./accountsLogic"
import { ConfirmDialog, Loaded, Panel, Term, ViewBillButton } from "./accountsUi"

export function ExpensesTab({ orgId, range, open }: { orgId: string | undefined; range: DateRange; open: (p: AccountsPanel) => void }) {
  const { t } = useTranslation()
  const query = useAccountsExpenses(orgId, range)
  const voidExpense = useVoidExpense()
  const [filter, setFilter] = useState<ExpenseFilter>({ group: "", costCentre: "", behaviour: "" })
  const [removing, setRemoving] = useState<AccountsExpenseLine | null>(null)
  const row = (l: AccountsExpenseLine) => <ExpenseLine key={lineKey(l)} line={l} open={open} onRemove={() => setRemoving(l)} />

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <ChoiceSelect
          id="expense-filter-group" label={t("accounts.classGroup")} value={filter.group} emptyLabel={t("accounts.all")} className="w-full sm:w-52"
          options={MAIN_GROUPS.map((g) => ({ value: g, label: t(`accounts.group.${g}`) }))} onChange={(group) => setFilter({ ...filter, group })}
        />
        <ChoiceSelect
          id="expense-filter-side" label={t("accounts.classSide")} value={filter.costCentre} emptyLabel={t("accounts.all")} className="w-full sm:w-44"
          options={COST_CENTRES.map((c) => ({ value: c, label: t(`accounts.costCentre.${c}`) }))} onChange={(costCentre) => setFilter({ ...filter, costCentre })}
        />
        <ChoiceSelect
          id="expense-filter-behaviour" label={t("accounts.classBehaviour")} value={filter.behaviour} emptyLabel={t("accounts.all")} className="w-full sm:w-44"
          options={BEHAVIOURS.map((b) => ({ value: b, label: t(`accounts.behaviour.${b}`) }))} onChange={(behaviour) => setFilter({ ...filter, behaviour })}
        />
        <Button variant="outline" onClick={() => open({ kind: "categories" })}>{t("accounts.manageCategories")}</Button>
      </div>

      <Loaded query={query} rows={8}>
        {(lines) => {
          const g = groupExpenses(lines, filter)
          return (
            <>
              <Panel title={t("accounts.expenses")} action={<span className="text-lg font-extrabold tabular-nums text-text">{moneyExact(g.total)}</span>}>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-text-muted">
                  <span>{t("accounts.expensesNote")}</span>
                  <Term term="class" />
                </div>
                {g.count === 0 ? (
                  <div className="space-y-3 rounded-xl border border-dashed border-border p-6 text-center">
                    <p className="text-sm text-text-muted">{t(lines.length === g.stock.length ? "accounts.noExpenses" : "accounts.noFilterMatch")}</p>
                    {lines.length === g.stock.length ? <Button onClick={() => open({ kind: "expense" })}>{t("accounts.addFirst")}</Button> : null}
                  </div>
                ) : (
                  <div className="divide-y divide-border">
                    {g.groups.map(({ group, rows, total }) =>
                      rows.length === 0 ? (
                        <div key={group} className="flex justify-between gap-3 py-3 pl-6 text-sm text-text-muted">
                          <span>{t(`accounts.group.${group}`)}</span><span className="tabular-nums">{moneyExact(0)}</span>
                        </div>
                      ) : (
                        <Expandable key={group} title={t(`accounts.group.${group}`)} count={rows.length} total={total}>{rows.map(row)}</Expandable>
                      )
                    )}
                  </div>
                )}
              </Panel>
              {g.stock.length > 0 ? (
                <Panel title={t("accounts.stockTitle")}>
                  <p className="mb-2 text-xs text-text-muted">{t("accounts.stockHint")}</p>
                  <Expandable title={t("accounts.stockList")} count={g.stock.length} total={g.stockTotal}>{g.stock.map(row)}</Expandable>
                </Panel>
              ) : null}
            </>
          )
        }}
      </Loaded>

      {removing ? (
        <ConfirmDialog
          title={t("accounts.removeExpense")} confirmLabel={t("common.remove")} withReason
          body={t("accounts.removeExpenseBody", { name: removing.category_name ?? t("accounts.uncategorised"), amount: moneyExact(removing.amount) })}
          onConfirm={(reason) => voidExpense.mutateAsync({ id: removing.id, reason })} onClose={() => setRemoving(null)}
        />
      ) : null}
    </div>
  )
}

function Expandable({ title, count, total, children }: { title: string; count: number; total: number; children: React.ReactNode }) {
  return (
    <details className="group/exp py-1">
      <summary className="flex flex-wrap cursor-pointer list-none items-center gap-2 rounded-lg py-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/30 [&::-webkit-details-marker]:hidden">
        <ChevronDown className="size-4 shrink-0 -rotate-90 text-text-muted transition-transform group-open/exp:rotate-0" aria-hidden />
        <span className="min-w-min flex-1 font-semibold text-text">{title} <span className="font-normal text-text-muted">({count})</span></span>
        <span className="ml-auto shrink-0 font-bold tabular-nums text-text">{moneyExact(total)}</span>
      </summary>
      <ul className="divide-y divide-border/60 pl-6">{children}</ul>
    </details>
  )
}

function ExpenseLine({ line: l, open, onRemove }: { line: AccountsExpenseLine; open: (p: AccountsPanel) => void; onRemove: () => void }) {
  const { t } = useTranslation()
  const details = [l.staff_name, l.note, l.logged_by_name ? t("accounts.loggedByName", { name: l.logged_by_name }) : null].filter(Boolean).join(" · ")
  return (
    <li className="py-2.5 text-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium text-text">
            {l.category_name ?? t("accounts.uncategorised")}{l.part ? ` (${t(`accounts.part.${l.part}`)})` : ""}
          </p>
          <p className="break-words text-xs text-text-muted">{formatDate(l.date)}{details ? ` · ${details}` : ""}</p>
          {l.is_stock ? null : <p className="text-xs text-text-muted">{classKeys(l).map((k) => t(k)).join(" · ")}</p>}
        </div>
        <span className="shrink-0 font-bold tabular-nums text-text">{moneyExact(l.amount)}</span>
      </div>
      <div className={cn("mt-1 flex flex-wrap items-center gap-1 text-xs", l.locked_by && "text-text-muted")}>
        {l.locked_by ? (
          <span>
            {t(`accounts.locked.${l.locked_by}`)}{" "}
            <Link to={l.locked_by === "salary" ? "/admin/hr" : "/admin/purchase"} className="font-semibold text-accent underline-offset-2 hover:underline focus-visible:underline">
              {t(l.locked_by === "salary" ? "accounts.openSalary" : "accounts.openPurchase")}
            </Link>
          </span>
        ) : (
          <>
            <Button size="xs" variant="ghost" onClick={() => open({ kind: "expense", line: l })}>{t("common.edit")}</Button>
            <Button size="xs" variant="ghost" onClick={onRemove}>{t("common.remove")}</Button>
            {l.is_stock ? null : <Button size="xs" variant="ghost" onClick={() => open({ kind: "asset", line: l })}>{t("accounts.makeAsset")}</Button>}
          </>
        )}
        {l.bill_path ? <ViewBillButton path={l.bill_path} /> : null}
      </div>
    </li>
  )
}
