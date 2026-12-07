import { describe, expect, it } from "vitest"
import {
  mapCoverage,
  mapCustomerTotals,
  mapFeedback,
  mapOpsResolution,
  mapPerformance,
  mergePerformanceEfficiency,
  mapPnl,
  mapProductSales,
  mapSalaryByStaff,
  mapSalesService,
  mapServiceOverview,
  pctOf,
  classifyReminderBucket,
  countNeedingFollowUp,
  mapTopCustomers,
  mapYearOverYear,
  resolveExpenseCategoryName,
  resolveLegacyExpenseCategoryEnum,
  type SalesServiceRpc,
  type ServiceOverviewRpc,
} from "./reportMappers"

// The RPC documents below are the exact shapes the SQL functions returned for the hand-written October
// 2026 dataset (see supabase/tests/reports_sql_aggregation_*.test.sql).
const salesServiceRpc: SalesServiceRpc = {
  by_class: {
    sales: { count: 5, qty: 7, total: 18644, gst: 2844, net: 15800, collected: 14744 },
    service: { count: 2, qty: 2, total: 1062, gst: 162, net: 900, collected: 1062 },
    amc: { count: 1, qty: 1, total: 2360, gst: 360, net: 2000, collected: 2360 },
    rental: { count: 1, qty: 1, total: 590, gst: 90, net: 500, collected: 590 },
  },
  totals: { count: 9, total: 22656, gst: 3456, net: 19200, collected: 18756 },
  by_invoice_type: [
    { type: "product", count: 4, total: 17464 },
    { type: "spare", count: 3, total: 2242 },
    { type: "amc", count: 1, total: 2360 },
    { type: "rent", count: 1, total: 590 },
  ],
  service_visits: 3,
  calls: 2,
  technicians: [
    { technician_id: "t1", name: "Tech One", count: 2, revenue: 800 },
    { technician_id: "t2", name: "Tech Two", count: 1, revenue: 0 },
  ],
  avg_value_per_service_call: 531,
}

describe("mapSalesService", () => {
  const r = mapSalesService(salesServiceRpc)

  it("maps the class totals and collected figures", () => {
    expect(r.salesRevenue).toBe(18644)
    expect(r.serviceRevenue).toBe(1062)
    expect(r.amcRevenue).toBe(2360)
    expect(r.rentalRevenue).toBe(590)
    expect(r.totalRevenue).toBe(22656)
    expect(r.salesCollected).toBe(14744)
    expect(r.serviceCollected).toBe(1062)
    expect(r.totalCollected).toBe(18756)
  })

  it("keeps the revenue tiles GST-inclusive and exposes GST and visits separately", () => {
    expect(r.totalGst).toBe(3456)
    expect(r.serviceVisitCount).toBe(3)
    expect(r.salesRevenue + r.serviceRevenue + r.amcRevenue + r.rentalRevenue).toBe(r.totalRevenue)
  })

  it("builds revenueByType rows in a fixed order with count, qty, average and share", () => {
    expect(r.revenueByType.map((x) => x.type)).toEqual(["sales", "service", "amc", "rental"])
    const service = r.revenueByType[1]
    expect(service).toMatchObject({ revenue: 1062, collected: 1062, count: 2, qty: 2, avgValue: 531 })
    expect(service.percent).toBe(4.7) // 1,062 / 22,656
    expect(r.revenueByType[0].qty).toBe(7)
  })

  it("derives invoice-type percentages from the invoice count and maps technicians and calls", () => {
    expect(r.invoiceTypeRatio).toEqual([
      { type: "product", count: 4, total: 17464, percent: 44 },
      { type: "spare", count: 3, total: 2242, percent: 33 },
      { type: "amc", count: 1, total: 2360, percent: 11 },
      { type: "rent", count: 1, total: 590, percent: 11 },
    ])
    expect(r.technicianServiceCounts[0]).toEqual({ technicianId: "t1", technicianName: "Tech One", count: 2, revenue: 800 })
    expect(r.salesCallsCount).toBe(2)
    expect(r.avgValuePerServiceCall).toBe(531)
  })

  it("handles an empty period without NaN", () => {
    const zero = { count: 0, qty: 0, total: 0, gst: 0, net: 0, collected: 0 }
    const e = mapSalesService({ by_class: { sales: zero, service: zero, amc: zero, rental: zero }, totals: { count: 0, total: 0, gst: 0, net: 0, collected: 0 }, by_invoice_type: [], service_visits: 0, calls: 0, technicians: [], avg_value_per_service_call: 0 })
    expect(e.revenueByType.every((x) => x.avgValue === 0 && x.percent === 0)).toBe(true)
    expect(e.invoiceTypeRatio).toEqual([])
    expect(e.totalRevenue).toBe(0)
  })

  it("tolerates numeric strings and nulls from the wire", () => {
    const e = mapSalesService({ ...salesServiceRpc, calls: null as unknown as number, avg_value_per_service_call: "12.5" as unknown as number })
    expect(e.salesCallsCount).toBe(0)
    expect(e.avgValuePerServiceCall).toBe(12.5)
  })
})

describe("mapPnl", () => {
  const rpc = {
    invoiced: { total: 22656, gst: 3456, net: 19200 },
    collected: { total: 18756, gst: 2861.08, net: 15894.92 },
    expenses_by_category: [
      { category: "salary" as const, amount: 25000 },
      { category: "rent" as const, amount: 10000 },
    ],
    item_profit: { revenue: 15950, cost: 10600, gifts_cost: 150, missing_cost_count: 1 },
  }

  it("maps revenue, GST, collected and derives profit lines", () => {
    const r = mapPnl(rpc)
    expect(r.revenueWithGst).toBe(22656)
    expect(r.gstCollected).toBe(3456)
    expect(r.revenueWithoutGst).toBe(19200)
    expect(r.totalExpenses).toBe(35000)
    expect(r.netProfitWithGst).toBe(22656 - 35000)
    expect(r.netProfitCollectedWithoutGst).toBeCloseTo(15894.92 - 35000, 2)
    expect(r.itemProfit).toEqual({ revenue: 15950, cost: 10600, giftsCost: 150, profit: 5200, missingCostCount: 1 })
  })

  it("a non-master gets no expense rows: zero expenses, profit equals revenue", () => {
    const r = mapPnl({ ...rpc, expenses_by_category: [] })
    expect(r.expensesByCategory).toEqual([])
    expect(r.totalExpenses).toBe(0)
    expect(r.netProfitWithGst).toBe(22656)
  })

  it("treats a missing expenses array as empty", () => {
    expect(mapPnl({ ...rpc, expenses_by_category: undefined as never }).totalExpenses).toBe(0)
  })
})

describe("mapPerformance / mapOpsResolution", () => {
  it("maps rows and keeps nulls as null (never 0)", () => {
    const rows = mapPerformance([
      { id: "a", name: "Tech One", role: "technician", jobs_done: 3, on_time_percent: 66.7, revenue: 800, avg_rating: 4.5, review_count: 2, conversion_percent: 50, avg_completion_minutes: 60, productivity_jobs_per_hour: 0.19, installations: 2 },
      { id: "c", name: "Lead Only", role: "technician", jobs_done: 0, on_time_percent: null, revenue: 0, avg_rating: null, review_count: 0, conversion_percent: 33.3, avg_completion_minutes: null, productivity_jobs_per_hour: null, installations: 0 },
    ])
    expect(rows[0]).toEqual({
      id: "a",
      name: "Tech One",
      role: "technician",
      jobsDone: 3,
      onTimePercent: 66.7,
      revenue: 800,
      avgRating: 4.5,
      reviewCount: 2,
      conversionPercent: 50,
      avgCompletionMinutes: 60,
      productivityJobsPerHour: 0.19,
      installations: 2,
      efficiencyPercent: null,
      efficiencySampleCount: 0,
    })
    expect(rows[1].name).toBe("Lead Only")
    expect(rows[1].onTimePercent).toBeNull()
    expect(rows[1].avgRating).toBeNull()
    expect(rows[1].avgCompletionMinutes).toBeNull()
    expect(rows[1].productivityJobsPerHour).toBeNull()
    expect(rows[1].conversionPercent).toBe(33.3)
    // P5: efficiency is merged separately (mergePerformanceEfficiency), mapPerformance alone always defaults it.
    expect(rows[1].efficiencyPercent).toBeNull()
    expect(rows[1].efficiencySampleCount).toBe(0)
  })

  it("mergePerformanceEfficiency fills in only the technicians report_performance_efficiency returned a row for", () => {
    const base = mapPerformance([
      { id: "a", name: "Tech One", role: "technician", jobs_done: 3, on_time_percent: 66.7, revenue: 800, avg_rating: 4.5, review_count: 2, conversion_percent: 50, avg_completion_minutes: 60, productivity_jobs_per_hour: 0.19, installations: 2 },
      { id: "b", name: "Tech Two", role: "technician", jobs_done: 1, on_time_percent: 100, revenue: 100, avg_rating: null, review_count: 0, conversion_percent: null, avg_completion_minutes: 90, productivity_jobs_per_hour: 0.1, installations: 0 },
    ])
    const merged = mergePerformanceEfficiency(base, [{ id: "a", efficiency_percent: 66.7, efficiency_sample_count: 2 }])
    expect(merged.find((r) => r.id === "a")).toMatchObject({ efficiencyPercent: 66.7, efficiencySampleCount: 2 })
    expect(merged.find((r) => r.id === "b")).toMatchObject({ efficiencyPercent: null, efficiencySampleCount: 0 })
  })

  it("maps the resolution KPI, including no completed tickets, carrying the real SLA hours (not an assumed 24)", () => {
    expect(mapOpsResolution({ resolved_within_24h: 2, total_completed: 3, percent: 66.7, sla_hours: 6 })).toEqual({ resolvedWithin24h: 2, totalCompleted: 3, percent: 66.7, slaHours: 6 })
    expect(mapOpsResolution({ resolved_within_24h: 0, total_completed: 0, percent: null, sla_hours: 24 })).toEqual({ resolvedWithin24h: 0, totalCompleted: 0, percent: null, slaHours: 24 })
  })

  it("an empty list stays empty", () => {
    expect(mapPerformance([])).toEqual([])
    expect(mapPerformance(null as never)).toEqual([])
  })
})

describe("mapFeedback", () => {
  it("maps distribution, IST-day trend and low-rating entries with nullable fields", () => {
    const r = mapFeedback({
      stars_distribution: [1, 2, 3, 4, 5].map((stars) => ({ stars, count: stars === 5 ? 3 : 0 })),
      average_rating: 4.3,
      trend: [{ date: "2026-10-10", average_rating: 4 }],
      low_rating_entries: [{ rating_id: "r1", stars: 3, review: null, reason: "Late arrival", created_at: "2026-10-10T18:00:00+00:00", customer_name: null, technician_name: "Tech One" }],
    })
    expect(r.starsDistribution[4]).toEqual({ stars: 5, count: 3 })
    expect(r.averageRating).toBe(4.3)
    expect(r.trend).toEqual([{ date: "2026-10-10", averageRating: 4 }])
    expect(r.lowRatingEntries[0]).toEqual({ ratingId: "r1", stars: 3, review: null, reason: "Late arrival", createdAt: "2026-10-10T18:00:00+00:00", customerName: null, technicianName: "Tech One" })
  })

  it("no ratings gives a null average, not 0", () => {
    const r = mapFeedback({ stars_distribution: [], average_rating: null, trend: [], low_rating_entries: [] })
    expect(r.averageRating).toBeNull()
    expect(r.trend).toEqual([])
  })
})

describe("Accounts aggregates", () => {
  it("maps salary by staff", () => {
    expect(mapSalaryByStaff([{ staff_id: "s1", staff_name: "Staff A", total: 25000 }])).toEqual([{ staffId: "s1", staffName: "Staff A", total: 25000 }])
    expect(mapSalaryByStaff([])).toEqual([])
  })

  it("maps year over year with empty categories", () => {
    const r = mapYearOverYear([
      { year: 2026, full_year_total: 440, ytd_comparable_total: 400, by_category: [{ category: "rent", amount: 300 }] },
      { year: 2025, full_year_total: 0, ytd_comparable_total: 0, by_category: [] },
    ])
    expect(r[0]).toEqual({ year: 2026, fullYearTotal: 440, ytdComparableTotal: 400, byCategory: [{ category: "rent", amount: 300 }] })
    expect(r[1].byCategory).toEqual([])
  })
})

describe("customers, product sales, coverage", () => {
  it("maps top customers with null address fields", () => {
    const [r] = mapTopCustomers([{ rank: 1, customer_id: "c1", name: "Big", mobile: "9000000001", profession: null, area: null, pincode: null, invoiced_total: 5000, collected_total: 4500, invoice_count: 2, first_purchase_at: "2026-10-15T06:30:00+00:00", last_purchase_at: "2026-10-16T06:30:00+00:00" }])
    expect(r).toMatchObject({ rank: 1, customerId: "c1", invoicedTotal: 5000, collectedTotal: 4500, invoiceCount: 2, area: null, pincode: null, profession: null })
  })

  it("maps customer totals including a null repeat rate", () => {
    expect(mapCustomerTotals({ total_customers: 4, new_customers: 2, buying_customers: 2, new_buyers: 1, repeat_buyers: 1, repeat_rate_percent: 50, avg_revenue_per_buyer: 885 })).toEqual({ totalCustomers: 4, newCustomers: 2, buyingCustomers: 2, newBuyers: 1, repeatBuyers: 1, repeatRatePercent: 50, avgRevenuePerBuyer: 885 })
    expect(mapCustomerTotals({ total_customers: 4, new_customers: 0, buying_customers: 0, new_buyers: 0, repeat_buyers: 0, repeat_rate_percent: null, avg_revenue_per_buyer: 0 }).repeatRatePercent).toBeNull()
  })

  it("product sales: a missing cost stays null (never zero)", () => {
    const [missing, ok] = mapProductSales([
      { item_type: "product", item_id: "p1", name: "MissingCost", category: "ro", qty: 2, invoice_count: 1, revenue: 200, cost: null, profit: null, margin_percent: null, share_percent: 66.7, avg_price: 100 },
      { item_type: "spare", item_id: "s1", name: "WithCost", category: null, qty: 1, invoice_count: 1, revenue: 100, cost: 60, profit: 40, margin_percent: 40, share_percent: 33.3, avg_price: 100 },
    ])
    expect(missing).toMatchObject({ cost: null, profit: null, marginPercent: null, qty: 2, invoiceCount: 1 })
    expect(ok).toMatchObject({ itemType: "spare", cost: 60, profit: 40, marginPercent: 40, category: null })
  })

  it("AC10 product sales: product_category maps through; missing key (pre-migration function) is Not set", () => {
    const base = { item_type: "product" as const, item_id: "p1", name: "ROP DOLPHIN", category: "ro", qty: 1, invoice_count: 1, revenue: 100, cost: 50, profit: 50, margin_percent: 50, share_percent: 100, avg_price: 100 }
    expect(mapProductSales([{ ...base, product_category: "Softener" }])[0].productCategory).toBe("Softener")
    expect(mapProductSales([{ ...base, product_category: null }])[0].productCategory).toBeNull()
    expect(mapProductSales([base])[0].productCategory).toBeNull()
  })

  it("coverage: maps months, truncated flag, nullable rates and technician rows", () => {
    const r = mapCoverage({
      months: [{ month: "2026-10", warranty: { visits: 2, active: 2 }, amc: { visits: 1, active: 2, plan_value: 150 }, rental: { visits: 0, active: 2, plan_value: 600 } }],
      truncated: true,
      installation: { installs: 5, months_count: 2, technician_count: 2, per_technician_per_month: 1.25, units_sold: 0, per_product_sold: null, visits: 7, per_visit: 0.71, by_technician: [{ technician_id: "t2", name: "Tech Two", installs: 3, per_month: 1.5 }] },
    })
    expect(r.months[0]).toEqual({ month: "2026-10", warranty: { visits: 2, active: 2 }, amc: { visits: 1, active: 2, planValue: 150 }, rental: { visits: 0, active: 2, planValue: 600 } })
    expect(r.truncated).toBe(true)
    expect(r.installation.perProductSold).toBeNull()
    expect(r.installation.perTechnicianPerMonth).toBe(1.25)
    expect(r.installation.byTechnician).toEqual([{ technicianId: "t2", name: "Tech Two", installs: 3, perMonth: 1.5 }])
  })
})

describe("mapSalesService by_kind (Sales & Invoices tiles)", () => {
  const withKind: SalesServiceRpc = {
    ...salesServiceRpc,
    by_kind: {
      product: { count: 2, total: 17110, gst: 2610, collected: 13210 },
      spare_counter: { count: 1, total: 1180, gst: 180, collected: 1180 },
      service: { count: 1, total: 1062, gst: 162, collected: 1062 },
      amc: { count: 1, total: 2360, gst: 360, collected: 2360 },
      rental: { count: 0, total: 0, gst: 0, collected: 0 },
    },
  }

  it("maps each kind with its average ticket (total / invoices)", () => {
    const k = mapSalesService(withKind).byKind!
    expect(k.product).toMatchObject({ count: 2, total: 17110, collected: 13210, avgTicket: 8555 })
    expect(k.spareCounter).toMatchObject({ count: 1, total: 1180, avgTicket: 1180 })
    expect(k.amc.avgTicket).toBe(2360)
  })

  it("keeps technician service invoices out of spareCounter", () => {
    const k = mapSalesService(withKind).byKind!
    expect(k.service.total).toBe(1062)
    expect(k.spareCounter.total).toBe(1180)
  })

  it("average is null (not 0, not NaN) when a kind has no invoices", () => {
    expect(mapSalesService(withKind).byKind!.rental.avgTicket).toBeNull()
  })

  it("byKind is null while the function has no by_kind key (migration not applied)", () => {
    expect(mapSalesService(salesServiceRpc).byKind).toBeNull()
  })

  it("tolerates numeric strings from the wire", () => {
    const k = mapSalesService({ ...withKind, by_kind: { product: { count: "3" as unknown as number, total: "300.50" as unknown as number, gst: 0, collected: 0 } } }).byKind!
    expect(k.product.avgTicket).toBe(100.17)
    expect(k.amc).toMatchObject({ count: 0, total: 0, avgTicket: null })
  })
})

describe("resolveExpenseCategoryName", () => {
  const systemMap = { salary: "Salary", electricity: "Electricity" }

  it("uses the owner-managed category_id name when it's set, even if a system category also maps the enum", () => {
    expect(resolveExpenseCategoryName("salary", "My Custom Payroll Bucket", systemMap)).toBe("My Custom Payroll Bucket")
  })

  it("falls back to the system category mapped from the legacy enum when category_id is unset", () => {
    expect(resolveExpenseCategoryName("salary", null, systemMap)).toBe("Salary")
  })

  it("is the exact gap this fixes: an HR 'Log to Accounts' row never gets category_id set, but must not show Uncategorised", () => {
    expect(resolveExpenseCategoryName("salary", null, systemMap)).not.toBeNull()
  })

  it("stays genuinely uncategorised (null) only when neither source has a name", () => {
    expect(resolveExpenseCategoryName("other", null, systemMap)).toBeNull()
  })

  it("never consults the enum fallback once category_id already resolved a name", () => {
    expect(resolveExpenseCategoryName("other", "Hand-picked", systemMap)).toBe("Hand-picked")
  })
})

describe("resolveLegacyExpenseCategoryEnum", () => {
  it("maps a system category to its own enum_value", () => {
    expect(resolveLegacyExpenseCategoryEnum({ is_system: true, enum_value: "salary" })).toBe("salary")
    expect(resolveLegacyExpenseCategoryEnum({ is_system: true, enum_value: "electricity" })).toBe("electricity")
  })

  it("maps a user-created category (no enum_value) to 'other'", () => {
    expect(resolveLegacyExpenseCategoryEnum({ is_system: false, enum_value: null })).toBe("other")
  })

  it("maps the one system category with no enum mapping (Incentives) to 'other'", () => {
    expect(resolveLegacyExpenseCategoryEnum({ is_system: true, enum_value: null })).toBe("other")
  })

  it("never returns the legacy enum for a category flagged is_system=false even if enum_value were somehow set", () => {
    // defensive: is_system is the real gate (system categories are DB-locked, see
    // _guard_expense_category_system_locked), not enum_value alone
    expect(resolveLegacyExpenseCategoryEnum({ is_system: false, enum_value: "salary" })).toBe("other")
  })
})

describe("classifyReminderBucket", () => {
  const today = "2026-10-29"

  it("buckets a done reminder as doneOrCancelled regardless of its due date", () => {
    expect(classifyReminderBucket("done", "2026-10-29", today)).toBe("doneOrCancelled")
    expect(classifyReminderBucket("done", "2026-11-05", today)).toBe("doneOrCancelled")
  })

  it("buckets a cancelled reminder as doneOrCancelled regardless of its due date", () => {
    expect(classifyReminderBucket("cancelled", "2026-10-01", today)).toBe("doneOrCancelled")
  })

  it("buckets an open reminder due before today as overdue", () => {
    expect(classifyReminderBucket("open", "2026-10-28", today)).toBe("overdue")
  })

  it("buckets an open reminder due exactly today as dueToday", () => {
    expect(classifyReminderBucket("open", "2026-10-29", today)).toBe("dueToday")
  })

  it("buckets an open reminder due after today as upcoming", () => {
    expect(classifyReminderBucket("open", "2026-10-30", today)).toBe("upcoming")
  })
})

describe("countNeedingFollowUp", () => {
  it("returns 0 for an empty list", () => {
    expect(countNeedingFollowUp([])).toBe(0)
  })

  it("returns 0 when no row has an open task", () => {
    expect(countNeedingFollowUp([{ open_task_count: 0 }, { open_task_count: 0 }])).toBe(0)
  })

  it("counts only rows with at least one open task", () => {
    expect(countNeedingFollowUp([{ open_task_count: 0 }, { open_task_count: 1 }, { open_task_count: 2 }])).toBe(2)
  })
})

// ── report_service_overview ──────────────────────────────────────────────
// The exact document the SQL returned for the master in the 2026-12-07 rehearsal of
// supabase/tests/report_service_overview.test.sql (fixture org, period 2026-01-15).

const serviceOverviewRpc: ServiceOverviewRpc = {
  calls: {
    amc: 2, open: 2, paid: 4, total: 10, rework: 1, overdue: 1, pending: 4, assigned: 1, ftf_base: 4, warranty: 2, cancelled: 1,
    completed: 4, converted: 1, ftf_count: 1, sla_hours: 24, in_progress: 1, not_yet_due: 0, other_types: 2, resolved_within_sla: 3,
    avg_resolution_hours: 8.8,
  },
  money: { gst: 243, bills: 2, labour: 700, revenue: 1993, discount: 150, subtotal: 1900, spare_cost: 600, net_revenue: 1750, missing_cost_count: 1 },
  operating_costs: 11000,
  can_see_costs: true,
}

describe("service overview: pctOf", () => {
  it("rounds to 1 decimal and never returns NaN/Infinity on a zero base", () => {
    expect(pctOf(1, 3)).toBe(33.3)
    expect(pctOf(0, 0)).toBeNull()
    expect(pctOf(5, -1)).toBeNull()
  })
})

describe("service overview: mapServiceOverview (acceptance criteria 2-6)", () => {
  const r = mapServiceOverview(serviceOverviewRpc)

  it("revenue tiles: revenue, avg call value = revenue / bills, gross profit = net revenue - spare cost", () => {
    expect(r.revenue).toBe(1993)
    expect(r.avgCallValue).toBe(996.5)
    expect(r.grossProfit).toBe(1150)
    expect(r.grossMarginPct).toBe(65.7)
  })

  it("net profit takes technician salary + petrol + parking off gross profit (owner 2026-12-07)", () => {
    expect(r.canSeeCosts).toBe(true)
    expect(r.netProfit).toBe(-9850)
    expect(r.netMarginPct).toBe(-562.9)
    expect(r.avgCostPerCall).toBe(2900) // (600 + 11000) / 4 completed
  })

  it("call percentages are of total calls; first-time fix is of completed calls", () => {
    expect(r.callPct).toEqual({ completed: 40, pending: 40, cancelled: 10, rework: 10, overdue: 10, amc: 20, warranty: 20, paid: 40, ftf: 25 })
    expect(r.calls.completed + r.calls.pending + r.calls.cancelled + r.calls.converted + r.calls.notYetDue).toBe(r.calls.total)
  })

  it("charges + resolution: discount % of pre-discount bill, spare cost % of net revenue, resolution within SLA % of completed", () => {
    expect(r.discountPct).toBe(7.9)
    expect(r.spareCostPct).toBe(34.3)
    expect(r.missingCostCount).toBe(1)
    expect(r.labour).toBe(700)
    expect(r.avgResolutionHours).toBe(8.8)
    expect(r.resolvedWithinSlaPct).toBe(75)
    expect(r.slaHours).toBe(24)
  })

  it("non-master: expense-based figures are null, never 0 that would look like a real profit", () => {
    const n = mapServiceOverview({ ...serviceOverviewRpc, operating_costs: null, can_see_costs: false })
    expect(n.canSeeCosts).toBe(false)
    expect(n.operatingCosts).toBeNull()
    expect(n.netProfit).toBeNull()
    expect(n.netMarginPct).toBeNull()
    expect(n.avgCostPerCall).toBeNull()
    expect(n.grossProfit).toBe(1150)
  })

  it("empty period: zeros and nulls, no NaN anywhere", () => {
    const zeroCalls = Object.fromEntries(Object.keys(serviceOverviewRpc.calls).map((k) => [k, 0])) as ServiceOverviewRpc["calls"]
    const zeroMoney = Object.fromEntries(Object.keys(serviceOverviewRpc.money).map((k) => [k, 0])) as ServiceOverviewRpc["money"]
    const e = mapServiceOverview({ calls: { ...zeroCalls, avg_resolution_hours: null, sla_hours: 24 }, money: zeroMoney, operating_costs: 0, can_see_costs: true })
    const hasNaN = JSON.stringify(e, (_k, v) => (typeof v === "number" && !Number.isFinite(v) ? "BAD" : v)).includes("BAD")
    expect(hasNaN).toBe(false)
    expect(e.avgCallValue).toBeNull()
    expect(e.avgCostPerCall).toBeNull()
    expect(e.callPct.completed).toBeNull()
    expect(e.avgResolutionHours).toBeNull()
    expect(e.netProfit).toBe(0)
  })
})
