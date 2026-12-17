import { useState } from "react"
import { useTranslation } from "react-i18next"
import { AlertTriangle, MapPin } from "lucide-react"
import { Button } from "@/components/ui/button"
import { detectLocationHelpPlatform, type HelpPlatform } from "@/lib/offline/locationPermission"

// i18n step-list key per platform (technician.locationPermission.steps.<key>).
const STEP_KEYS: Record<HelpPlatform, string> = {
  "ios-safari": "iosSafari",
  "ios-chrome": "iosChrome",
  "ios-other": "iosOther",
  inapp: "inApp",
  "android-chrome": "androidChrome",
  "android-samsung": "androidSamsung",
  "android-other": "androidOther",
  desktop: "desktop",
}

type Props = {
  mode: "explain" | "blocked"
  requesting: boolean
  onAllow: () => void
}

/**
 * Explain-first card (before the browser's one-time popup) and the
 * "blocked — fix it on your phone" card with steps for the exact
 * phone/browser. See build-docs/features/location-permission-web.md.
 */
export function LocationPermissionCard({ mode, requesting, onAllow }: Props) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState(false)

  if (mode === "explain") {
    return (
      <section aria-labelledby="location-explain-title" className="mx-4 mb-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-4 print:hidden">
        <div className="flex items-start gap-3">
          <MapPin className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
          <div className="min-w-0 flex-1 space-y-2">
            <h2 id="location-explain-title" className="text-sm font-semibold text-text">
              {t("technician.locationPermission.explainTitle")}
            </h2>
            <p className="text-xs text-text-muted">{t("technician.locationPermission.explainBody")}</p>
            <Button type="button" size="lg" className="w-full" disabled={requesting} onClick={onAllow}>
              {t("technician.locationPermission.allowButton")}
            </Button>
            <p className="text-xs font-medium text-text">{t("technician.locationPermission.explainHint")}</p>
          </div>
        </div>
      </section>
    )
  }

  const platform = detectLocationHelpPlatform(typeof navigator === "undefined" ? "" : navigator.userAgent)
  // Steps are step1..stepN string keys (the i18n files hold only strings, no arrays).
  const steps = t(`technician.locationPermission.steps.${STEP_KEYS[platform]}`, { returnObjects: true }) as unknown
  const stepList = steps && typeof steps === "object" ? Object.values(steps as Record<string, string>) : []

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard blocked in some in-app browsers — the link is shown as selectable text below.
    }
  }

  return (
    <section role="alert" className="mx-4 mb-3 rounded-xl border border-danger/30 bg-danger/10 px-4 py-4 print:hidden">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 size-5 shrink-0 text-danger" aria-hidden />
        <div className="min-w-0 flex-1 space-y-2">
          <h2 className="text-sm font-semibold text-danger">{t("technician.locationPermission.blockedTitle")}</h2>
          <p className="text-xs text-text">{t("technician.locationPermission.blockedIntro")}</p>
          <ol className="list-decimal space-y-1 pl-5 text-xs text-text">
            {stepList.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          {platform === "inapp" ? (
            <div className="space-y-2">
              <p className="select-all break-all rounded-md bg-surface px-2 py-1 text-xs text-text">{window.location.href}</p>
              <Button type="button" size="lg" variant="outline" className="w-full" onClick={() => void copyLink()}>
                {copied ? t("technician.locationPermission.copied") : t("technician.locationPermission.copyLink")}
              </Button>
            </div>
          ) : null}
          <Button type="button" size="lg" className="w-full" onClick={() => window.location.reload()}>
            {t("technician.locationPermission.checkAgain")}
          </Button>
        </div>
      </div>
    </section>
  )
}
