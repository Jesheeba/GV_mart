/** Local-only id of the seeded "Pasted the brand sticker" checklist item (see OnSiteVisitPage). */
export const BRAND_STICKER_STEP_ID = "__brand_sticker__"

/** service_sop_steps.id is uuid: the sticker's fixed local id is not, so it gets a fresh row id; every other step's id is already a uuid. */
export function toServerSopStepId(id: string): string {
  return id === BRAND_STICKER_STEP_ID ? crypto.randomUUID() : id
}
