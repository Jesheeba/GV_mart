import { useTranslation } from "react-i18next"
import { detectLocationHelpPlatform, noFixStepsKey } from "@/lib/offline/locationPermission"

/**
 * Collapsible "How to fix this" steps for when location permission is fine
 * but the phone gives no usable fix (timeout / unavailable / too rough).
 * See build-docs/features/location-timeout-help.md.
 */
export function LocationFixSteps() {
  const { t } = useTranslation()
  const platform = detectLocationHelpPlatform(typeof navigator === "undefined" ? "" : navigator.userAgent)
  // Steps are step1..stepN string keys (the i18n files hold only strings, no arrays).
  const steps = t(`technician.locationHelp.noFix.${noFixStepsKey(platform)}`, { returnObjects: true }) as unknown
  const stepList = steps && typeof steps === "object" ? Object.values(steps as Record<string, string>) : []
  if (stepList.length === 0) return null

  return (
    <details className="px-1 text-xs">
      <summary className="flex min-h-11 cursor-pointer items-center font-medium text-primary">{t("technician.locationHelp.summary")}</summary>
      <ol className="list-decimal space-y-1 pl-5 text-text-muted">
        {stepList.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
    </details>
  )
}
