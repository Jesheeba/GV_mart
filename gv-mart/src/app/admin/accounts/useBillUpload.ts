import { useRef } from "react"
import { uploadAccountsBill } from "@/services/accounts"

/** Uploads a chosen bill once: when the save after it fails, trying again reuses the same upload. */
export function useBillUpload(orgId: string | undefined) {
  const done = useRef<{ file: File; path: string } | null>(null)
  return async (file: File | null): Promise<string | null> => {
    if (!file || !orgId) return null
    if (done.current?.file !== file) done.current = { file, path: await uploadAccountsBill(orgId, file) }
    return done.current.path
  }
}
