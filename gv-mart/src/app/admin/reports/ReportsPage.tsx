import { useTranslation } from "react-i18next"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Card } from "@/components/ui/card"
import { SalesManagementReportTab } from "./SalesManagementReportTab"
import { ServiceOverviewReportTab } from "./ServiceOverviewReportTab"
import { PerformanceReportTab } from "./PerformanceReportTab"
import { TechnicianScorecardTab } from "./TechnicianScorecardTab"
import { FeedbackReportTab } from "./FeedbackReportTab"
import { TopCustomersReportTab } from "./TopCustomersReportTab"
import { CoverageReportTab } from "./CoverageReportTab"
import { SalesInsightsReportTab } from "./SalesInsightsReportTab"
import { MonthlyExpensesReportTab } from "./MonthlyExpensesReportTab"
import { ReferralBonusReportTab } from "./ReferralBonusReportTab"
import { CustomerDashboardTab } from "./CustomerDashboardTab"
import { CustomerReportsTab } from "./CustomerReportsTab"
import { useProfile } from "@/hooks/useProfile"

export function ReportsPage() {
  const { t } = useTranslation()
  // Customer Dashboard + Customer Reports are master only (Section 0 decision 16); the RPCs refuse anyone else too.
  const isMaster = useProfile().data?.role === "master"

  return (
    <div className="space-y-4 pt-2">
      <div className="print:hidden">
        <h1 className="text-2xl font-bold text-text">{t("nav.reports")}</h1>
      </div>

      <Tabs defaultValue="salesManagement">
        <TabsList className="flex-wrap justify-start gap-y-1 rounded-2xl group-data-horizontal/tabs:h-auto print:hidden">
          <TabsTrigger value="salesManagement">{t("reports.tabs.salesManagement")}</TabsTrigger>
          <TabsTrigger value="serviceOverview">{t("reports.tabs.serviceOverview")}</TabsTrigger>
          <TabsTrigger value="performance">{t("reports.tabs.performance")}</TabsTrigger>
          <TabsTrigger value="feedback">{t("reports.tabs.feedback")}</TabsTrigger>
          <TabsTrigger value="topCustomers">{t("reports.tabs.topCustomers")}</TabsTrigger>
          {isMaster ? <TabsTrigger value="customerDashboard">{t("reports.tabs.customerDashboard")}</TabsTrigger> : null}
          {isMaster ? <TabsTrigger value="customerReports">{t("reports.tabs.customerReports")}</TabsTrigger> : null}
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
          {/* Technician tab = performance on top, monthly scorecard below (owner 2026-12-16); each keeps its own date filter. */}
          <TabsContent value="performance" className="space-y-8">
            <PerformanceReportTab />
            <section aria-labelledby="technician-scorecard-heading" className="space-y-4 border-t border-border pt-6">
              <h2 id="technician-scorecard-heading" className="text-[17px] font-bold tracking-tight text-text">
                {t("reports.tabs.technicianScorecard")}
              </h2>
              <TechnicianScorecardTab />
            </section>
          </TabsContent>
          <TabsContent value="feedback">
            <FeedbackReportTab />
          </TabsContent>
          <TabsContent value="topCustomers">
            <TopCustomersReportTab />
          </TabsContent>
          {isMaster ? (
            <TabsContent value="customerDashboard">
              <CustomerDashboardTab />
            </TabsContent>
          ) : null}
          {isMaster ? (
            <TabsContent value="customerReports">
              <CustomerReportsTab />
            </TabsContent>
          ) : null}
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
