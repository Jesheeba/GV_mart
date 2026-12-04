import { useTranslation } from "react-i18next"
import { useNavigate } from "react-router-dom"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useIssueReport, useTechnicians } from "@/hooks/useService"
import { formatDateTime } from "@/lib/formatDate"
import type { IssueReport } from "@/services/service"

/** F7: what the technician reported (kind, who, when, minutes/calls, note, photo). Shared by the task dialog and ticket page. */
export function IssueReportDetails({ report, technicianName }: { report: IssueReport; technicianName: string }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-1 text-sm">
      <p className="font-medium text-text">
        {t(`technician.issue.kinds.${report.kind}`, report.kind)} · {technicianName}
      </p>
      <p className="text-xs text-text-muted">
        {formatDateTime(report.created_at)}
        {report.minutes ? ` · ${t("technician.issue.minutes", { minutes: report.minutes })}` : ""}
        {report.call_attempts != null ? ` · ${t("technician.issue.callsMade", { count: report.call_attempts })}` : ""}
      </p>
      {report.note ? <p className="whitespace-pre-line text-text">{report.note}</p> : null}
      {report.photo_url ? <img src={report.photo_url} alt={t("technician.issue.photo")} className="max-h-48 rounded-lg border border-border object-contain" /> : null}
    </div>
  )
}

export function IssueReportPanel({ reportId, orgId }: { reportId: string; orgId: string }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { data: report, isLoading } = useIssueReport(reportId)
  const { data: technicians } = useTechnicians(orgId)
  if (isLoading) return <Loader2 className="size-4 animate-spin text-text-muted" />
  if (!report) return null
  const name = (technicians ?? []).find((tc) => tc.id === report.technician_id)?.full_name ?? "—"
  return (
    <div className="space-y-2 rounded-xl border border-border bg-surface-alt px-3 py-2.5">
      <p className="text-sm font-semibold text-text">{t("tasks.issue.title")}</p>
      <IssueReportDetails report={report} technicianName={name} />
      {report.ticket_id ? (
        <Button type="button" size="sm" variant="outline" onClick={() => navigate(`/admin/service/${report.ticket_id}`)}>
          {t("tasks.issue.viewTicket")}
        </Button>
      ) : null}
    </div>
  )
}
