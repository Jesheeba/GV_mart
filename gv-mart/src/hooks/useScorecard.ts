import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import * as scorecard from "@/services/scorecard"
import { getMyScorecard, getTechnicianScorecard } from "@/services/technicianScorecard"

export function useScorecardMetrics(orgId: string | undefined) {
  return useQuery({ queryKey: ["scorecard_metrics", orgId], queryFn: () => scorecard.listScorecardMetrics(orgId!), enabled: !!orgId })
}

/** New targets change every score, so the scorecard report is refetched too. */
export function useSaveScorecardMetrics() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: scorecard.saveScorecardMetrics,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["scorecard_metrics"] })
      qc.invalidateQueries({ queryKey: ["technician_scorecard"] })
    },
  })
}

/** Reports → Technician Scorecard. `month` = YYYY-MM-01. */
export function useTechnicianScorecard(orgId: string | undefined, month: string) {
  return useQuery({
    queryKey: ["technician_scorecard", orgId, month],
    queryFn: () => getTechnicianScorecard(month),
    enabled: !!orgId,
  })
}

/** Technician app Profile: own scorecard. `month` = YYYY-MM-01. */
export function useMyScorecard(enabled: boolean, month: string) {
  return useQuery({ queryKey: ["technician_scorecard", "mine", month], queryFn: () => getMyScorecard(month), enabled })
}
