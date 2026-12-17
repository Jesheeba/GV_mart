import { describe, expect, it } from "vitest"
import { lifecycleBucket, lifecycleFollowupVisible, mergeBuckets, postServiceVisible, typeShows } from "./daily-followup-merge"

const lead = (id: string, bucket: string, due_at: string) => ({ id, bucket, due_at })
const post = (id: string, bucket: string, due_at: string) => ({ id, bucket, due_at })
const lifecycle = (id: string, status: "due_soon" | "due" | "overdue", nextDueDate: string) => ({ id, status, nextDueDate })

describe("mergeBuckets", () => {
  it("puts each row in its bucket and sorts by due time across both kinds", () => {
    const m = mergeBuckets(
      [lead("l1", "today", "2026-10-13T10:00:00Z"), lead("l2", "overdue", "2026-10-11T10:00:00Z"), lead("l3", "today", "2026-10-13T06:00:00Z")],
      [post("p1", "today", "2026-10-13T08:00:00Z"), post("p2", "overdue", "2026-10-10T10:00:00Z"), post("p3", "upcoming", "2026-10-15T10:00:00Z")]
    )
    expect(m.today.map((x) => x.item.id)).toEqual(["l3", "p1", "l1"])
    expect(m.overdue.map((x) => x.item.id)).toEqual(["p2", "l2"])
    expect(m.upcoming.map((x) => x.item.id)).toEqual(["p3"])
    expect(m.today.map((x) => x.type)).toEqual(["lead", "post", "lead"])
  })
  it("drops buckets that are not shown (later) and tolerates missing lists", () => {
    const m = mergeBuckets([lead("l1", "later", "2026-12-01T00:00:00Z")], undefined)
    expect(m.overdue).toEqual([])
    expect(m.today).toEqual([])
    expect(m.upcoming).toEqual([])
    expect(mergeBuckets(undefined, undefined).today).toEqual([])
  })
  it("does not change what the lead list alone would show", () => {
    const leads = [lead("a", "overdue", "2026-10-01T00:00:00Z"), lead("b", "overdue", "2026-10-02T00:00:00Z"), lead("c", "today", "2026-10-13T00:00:00Z")]
    const withPosts = mergeBuckets(leads, [])
    const without = mergeBuckets(leads, undefined)
    expect(withPosts).toEqual(without)
    expect(withPosts.overdue.map((x) => x.item.id)).toEqual(["a", "b"])
  })
})

describe("postServiceVisible", () => {
  it("shows post-service calls when no lead-only filter is on", () => {
    expect(postServiceVisible({})).toBe(true)
    expect(postServiceVisible({ kind: "service" })).toBe(true)
  })
  it("hides them for a stage, a source, stuck-only, or another kind", () => {
    expect(postServiceVisible({ stage: "new" })).toBe(false)
    expect(postServiceVisible({ source: "whatsapp" })).toBe(false)
    expect(postServiceVisible({ stuckOnly: true })).toBe(false)
    expect(postServiceVisible({ kind: "product" })).toBe(false)
    expect(postServiceVisible({ kind: "warranty" })).toBe(false)
  })
})

describe("lifecycleBucket", () => {
  it("maps the lifecycle status tri-state onto the three My Day buckets", () => {
    expect(lifecycleBucket("overdue")).toBe("overdue")
    expect(lifecycleBucket("due")).toBe("today")
    expect(lifecycleBucket("due_soon")).toBe("upcoming")
  })
})

describe("lifecycleFollowupVisible", () => {
  it("shows lifecycle rows when no lead-only filter and no kind filter is on", () => {
    expect(lifecycleFollowupVisible({})).toBe(true)
  })
  it("hides them for a stage, a source, stuck-only, or any kind at all", () => {
    expect(lifecycleFollowupVisible({ stage: "new" })).toBe(false)
    expect(lifecycleFollowupVisible({ source: "whatsapp" })).toBe(false)
    expect(lifecycleFollowupVisible({ stuckOnly: true })).toBe(false)
    expect(lifecycleFollowupVisible({ kind: "service" })).toBe(false)
  })
})

describe("typeShows (Type filter)", () => {
  it("AC1: 'All types' shows every kind of row", () => {
    expect(typeShows("", "lead")).toBe(true)
    expect(typeShows("", "post")).toBe(true)
    expect(typeShows("", "lifecycle")).toBe(true)
  })
  it("AC2: 'Post-service calls' shows only post-service calls", () => {
    expect(typeShows("post", "post")).toBe(true)
    expect(typeShows("post", "lead")).toBe(false)
    expect(typeShows("post", "lifecycle")).toBe(false)
  })
  it("AC3: 'Lead follow-ups' and 'Service reminders' each show only their own rows", () => {
    expect(typeShows("lead", "lead")).toBe(true)
    expect(typeShows("lead", "post")).toBe(false)
    expect(typeShows("lifecycle", "lifecycle")).toBe(true)
    expect(typeShows("lifecycle", "lead")).toBe(false)
  })
  it("AC4: with 'Post-service calls' picked, the merged buckets hold only post-service rows", () => {
    const type = "post" as const
    const m = mergeBuckets(
      typeShows(type, "lead") ? [lead("l1", "today", "2026-10-13T10:00:00Z")] : undefined,
      typeShows(type, "post") ? [post("p1", "today", "2026-10-13T08:00:00Z")] : undefined,
      typeShows(type, "lifecycle") ? [lifecycle("f1", "due", "2026-10-13T09:00:00Z")] : undefined
    )
    expect(m.today.map((x) => x.type)).toEqual(["post"])
  })
})

describe("mergeBuckets with lifecycle rows", () => {
  it("merges lifecycle rows into the same three buckets alongside leads and post-service calls, oldest due first", () => {
    const m = mergeBuckets(
      [lead("l1", "today", "2026-10-13T10:00:00Z")],
      [post("p1", "today", "2026-10-13T08:00:00Z")],
      [lifecycle("f1", "due", "2026-10-13T09:00:00Z"), lifecycle("f2", "overdue", "2026-10-11T00:00:00Z"), lifecycle("f3", "due_soon", "2026-10-20T00:00:00Z")]
    )
    expect(m.overdue.map((x) => x.item.id)).toEqual(["f2"])
    expect(m.overdue.map((x) => x.type)).toEqual(["lifecycle"])
    expect(m.today.map((x) => x.item.id)).toEqual(["p1", "f1", "l1"])
    expect(m.today.map((x) => x.type)).toEqual(["post", "lifecycle", "lead"])
    expect(m.upcoming.map((x) => x.item.id)).toEqual(["f3"])
  })
  it("tolerates a missing lifecycle list and does not change what leads + posts alone would show", () => {
    const leads = [lead("a", "overdue", "2026-10-01T00:00:00Z")]
    const posts = [post("b", "today", "2026-10-13T00:00:00Z")]
    expect(mergeBuckets(leads, posts, undefined)).toEqual(mergeBuckets(leads, posts))
    expect(mergeBuckets(leads, posts, [])).toEqual(mergeBuckets(leads, posts))
  })
})
