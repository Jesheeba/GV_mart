import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Card } from "@/components/ui/card"
import { SalesManagementReportTab } from "./SalesManagementReportTab"
import { ServiceOverviewReportTab } from "./ServiceOverviewReportTab"
import { PerformanceReportTab } from "./PerformanceReportTab"
import { FeedbackReportTab } from "./FeedbackReportTab"
import { TopCustomersReportTab } from "./TopCustomersReportTab"
import { CoverageReportTab } from "./CoverageReportTab"
import { SalesInsightsReportTab } from "./SalesInsightsReportTab"
import { MonthlyExpensesReportTab } from "./MonthlyExpensesReportTab"
import { ReferralBonusReportTab } from "./ReferralBonusReportTab"

export function ReportsPage() {
  const { t } = useTranslation()

  return (
    <div className="space-y-4 pt-2">
      <div className="print:hidden">
        <h1 className="text-2xl font-bold text-text">{t("nav.reports")}</h1>
        <p className="text-sm text-text-muted">{t("reports.subtitle")}</p>
        <p className="mt-1 text-xs text-text-muted">
          {t("reports.pnlMovedNote")}{" "}
          <Link to="/admin/accounts" className="font-semibold text-accent underline">
            {t("nav.accounts")}
          </Link>
          .
        </p>
      </div>

      <Tabs defaultValue="salesManagement">
        <TabsList className="flex-wrap justify-start gap-y-1 rounded-2xl group-data-horizontal/tabs:h-auto print:hidden">
          <TabsTrigger value="salesManagement">{t("reports.tabs.salesManagement")}</TabsTrigger>
          <TabsTrigger value="serviceOverview">{t("reports.tabs.serviceOverview")}</TabsTrigger>
          <TabsTrigger value="performance">{t("reports.tabs.performance")}</TabsTrigger>
          <TabsTrigger value="feedback">{t("reports.tabs.feedback")}</TabsTrigger>
          <TabsTrigger value="topCustomers">{t("reports.tabs.topCustomers")}</TabsTrigger>
          <TabsTrigger value="coverage">{t("reports.tabs.coverage")}</TabsTrigger>
          <TabsTrigger value="insights">{t("reports.tabs.insights")}</TabsTrigger>
          <TabsTrigger value="monthlyExpenses">{t("reports.tabs.monthlyExpenses")}</TabsTrigger>
          <TabsTrigger value="referralBonus">{t("reports.tabs.referralBonus")}</TabsTrigger>
        </TabsList>

        <Card size="default" className="mt-3 px-(--card-spacing) print:m-0 print:border-0 print:p-0 print:shadow-none">
          <TabsContent value="salesManagement">
            <SalesManagementReportTab />
          </TabsContent>
          <TabsContent value="serviceOverview">
            <ServiceOverviewReportTab />
          </TabsContent>
          <TabsContent value="performance">
            <PerformanceReportTab />
          </TabsContent>
          <TabsContent value="feedback">
            <FeedbackReportTab />
          </TabsContent>
          <TabsContent value="topCustomers">
            <TopCustomersReportTab />
          </TabsContent>
          <TabsContent value="coverage">
            <CoverageReportTab />
          </TabsContent>
          <TabsContent value="insights">
            <SalesInsightsReportTab />
          </TabsContent>
          <TabsContent value="monthlyExpenses">
            <MonthlyExpensesReportTab />
          </TabsContent>
          <TabsContent value="referralBonus">
            <ReferralBonusReportTab />
          </TabsContent>
        </Card>
      </Tabs>
    </div>
  )
}
