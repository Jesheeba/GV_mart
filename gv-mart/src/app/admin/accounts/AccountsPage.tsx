import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Link, useSearchParams } from "react-router-dom"
import { ListTodo, Plus } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useOverdueOrDueTodayReminderCount } from "@/hooks/useAccountsFollowup"
import { useProfile } from "@/hooks/useProfile"
import { cn } from "@/lib/utils"
import { defaultPeriodValue, periodToRange, type PeriodValue } from "@/services/reports"
import { PeriodFilter } from "../reports/PeriodFilter"
import type { AccountsPanel } from "./accountsLogic"
import { AssetPanel } from "./AssetPanel"
import { AssetsTab } from "./AssetsTab"
import { DashboardTab } from "./DashboardTab"
import { ExpensePanel } from "./ExpensePanel"
import { ExpensesTab } from "./ExpensesTab"
import { ManageCategoriesDialog } from "./ManageCategoriesDialog"
import { ReportsTab } from "./ReportsTab"
import { RevenueTab } from "./RevenueTab"

const TABS = ["dashboard", "revenue", "expenses", "assets", "reports"] as const
export type AccountsTab = (typeof TABS)[number]

/** Accounts (build-docs/features/accounts-screens.md): one period for every tab, the tab in the URL, and every figure
 * from report_accounts / report_accounts_expenses / report_fixed_assets. No bank accounts and no reconciliation here. */
export function AccountsPage() {
  const { t } = useTranslation()
  const { data: profile } = useProfile()
  const isMaster = profile?.role === "master"
  const orgId = profile?.org_id
  const [params, setParams] = useSearchParams()
  const tab = TABS.find((x) => x === params.get("tab")) ?? "dashboard"
  const [period, setPeriod] = useState<PeriodValue>(defaultPeriodValue())
  const range = periodToRange(period)
  const [panel, setPanel] = useState<AccountsPanel | null>(null)
  const dueCount = useOverdueOrDueTodayReminderCount(isMaster)

  if (!isMaster) return <p className="text-sm text-text-muted">{t("accounts.masterOnlyNote")}</p>

  const openTab = (next: AccountsTab) =>
    setParams((prev) => {
      const p = new URLSearchParams(prev)
      p.set("tab", next)
      return p
    })
  const close = () => setPanel(null)

  return (
    <div className="space-y-4 pt-2">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-text">{t("accounts.title")}</h1>
          <p className="text-sm text-text-muted">{t("accounts.subtitle")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to="/admin/accounts/outstanding" className={cn(buttonVariants({ variant: "outline" }), "relative h-auto min-h-9 max-w-full shrink whitespace-normal")}>
            <ListTodo className="size-4" aria-hidden />
            {t("accounts.outstanding.navLink")}
            {dueCount > 0 ? (
              <span title={t("accounts.outstanding.badgeTitle", { count: dueCount })} className="absolute -right-1.5 -top-1.5 flex size-5 items-center justify-center rounded-full bg-danger text-[11px] font-bold text-white">
                {dueCount > 9 ? "9+" : dueCount}
              </span>
            ) : null}
          </Link>
          <Button onClick={() => setPanel({ kind: "expense" })}>
            <Plus className="size-4" aria-hidden />
            {t("accounts.addExpense")}
          </Button>
        </div>
      </div>

      <PeriodFilter value={period} onChange={setPeriod} />

      <Tabs value={tab} onValueChange={(v) => openTab(v as AccountsTab)}>
        <TabsList className="h-auto max-w-full flex-wrap justify-start rounded-2xl group-data-horizontal/tabs:h-auto">
          {TABS.map((x) => <TabsTrigger key={x} value={x} className="h-9 flex-none">{t(`accounts.tabs.${x}`)}</TabsTrigger>)}
        </TabsList>
        <TabsContent value="dashboard" className="mt-3"><DashboardTab orgId={orgId} period={period} openTab={openTab} open={setPanel} /></TabsContent>
        <TabsContent value="revenue" className="mt-3"><RevenueTab orgId={orgId} range={range} /></TabsContent>
        <TabsContent value="expenses" className="mt-3"><ExpensesTab orgId={orgId} range={range} open={setPanel} /></TabsContent>
        <TabsContent value="assets" className="mt-3"><AssetsTab orgId={orgId} open={setPanel} /></TabsContent>
        <TabsContent value="reports" className="mt-3"><ReportsTab orgId={orgId} range={range} /></TabsContent>
      </Tabs>

      {panel?.kind === "expense" ? <ExpensePanel orgId={orgId} line={panel.line} onClose={close} onMakeAsset={(prefill) => setPanel({ kind: "asset", prefill })} /> : null}
      {panel?.kind === "asset" ? <AssetPanel orgId={orgId} asset={panel.asset} line={panel.line} prefill={panel.prefill} onClose={close} /> : null}
      {panel?.kind === "categories" ? <ManageCategoriesDialog orgId={orgId} onClose={close} /> : null}
    </div>
  )
}
