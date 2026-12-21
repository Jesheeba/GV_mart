import { useState } from "react"
import { useTranslation } from "react-i18next"
import { useParams } from "react-router-dom"
import { useMutation, useQuery } from "@tanstack/react-query"
import { CheckCircle2, Loader2, Star, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { LanguageToggle } from "@/components/shared/LanguageToggle"
import { safeGoogleUrl } from "@/lib/reviewLink"
import { getRatingLinkView, markGoogleOpened, ratePageState, submitRatingViaLink, type RatingSubmitResult } from "@/services/publicRating"

const MAX_REVIEW = 1000
const textareaClass =
  "w-full min-w-0 rounded-xl border border-input bg-surface px-3.5 py-2.5 text-sm text-text transition-colors outline-none placeholder:text-text-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"

/**
 * Public, no-login page behind the customer's post-service WhatsApp link (/rate/:token). Must stay outside
 * RequireAuth (router.tsx). build-docs/features/customer-whatsapp-rating.md.
 */
export function RateVisitPage() {
  const { t } = useTranslation()
  const { token = "" } = useParams()
  const [stars, setStars] = useState(0)
  const [review, setReview] = useState("")
  const [result, setResult] = useState<RatingSubmitResult | null>(null)

  const view = useQuery({ queryKey: ["public-rating", token], queryFn: () => getRatingLinkView(token), retry: 1, staleTime: Infinity })
  const submit = useMutation({
    mutationFn: () => submitRatingViaLink({ token, stars, review: review.trim() }),
    onSuccess: (res) => {
      if (res.status === "already_rated") void view.refetch()
      setResult(res)
    },
  })

  return (
    <div className="min-h-screen bg-bg px-4 py-6 text-text">
      <div className="mx-auto max-w-md space-y-4">
        <div className="flex items-center justify-between">
          <p className="text-sm font-semibold text-text">GV Mart</p>
          <LanguageToggle />
        </div>
        {renderBody()}
      </div>
    </div>
  )

  // Plain render helpers (not components): a component declared inside RateVisitPage would remount on every
  // keystroke and drop the textarea's focus.
  function renderBody() {
    if (view.isLoading) {
      return (
        <Card className="items-center gap-2 py-10 text-center" role="status">
          <Loader2 className="size-6 animate-spin text-text-muted" aria-hidden />
          <p className="text-sm text-text-muted">{t("publicRating.loading")}</p>
        </Card>
      )
    }
    if (view.isError || !view.data) {
      return (
        <Card className="items-center gap-3 border-danger/30 bg-danger/5 py-8 text-center" role="alert">
          <TriangleAlert className="size-8 text-danger" aria-hidden />
          <p className="text-sm font-medium text-danger">{t("publicRating.loadFailed")}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => view.refetch()}>{t("publicRating.retry")}</Button>
        </Card>
      )
    }

    const state = ratePageState(view.data, result)
    if (state.kind === "thanks") return renderThanks(safeGoogleUrl(state.googleUrl))
    if (state.kind === "invalid") return <Message title={t("publicRating.invalidTitle")} body={t("publicRating.invalidBody")} />
    if (state.kind === "expired") return <Message title={t("publicRating.expiredTitle")} body={t("publicRating.expiredBody")} />
    if (state.kind === "rated") {
      const url = safeGoogleUrl(state.googleUrl)
      return (
        <Card className="items-center gap-3 px-4 py-8 text-center">
          <CheckCircle2 className="size-10 text-success" aria-hidden />
          <p className="text-base font-semibold">{t("publicRating.alreadyTitle")}</p>
          <p className="text-sm text-text-muted">{t("publicRating.alreadyBody", { count: state.stars })}</p>
          {url ? renderGoogleButton(url) : null}
        </Card>
      )
    }

    return (
      <>
        <div>
          <h1 className="text-xl font-bold">{t("publicRating.title")}</h1>
          {state.customerName ? <p className="mt-1 text-sm text-text">{t("publicRating.greeting", { name: state.customerName })}</p> : null}
          <p className="text-sm text-text-muted">
            {state.technicianName && state.complaint
              ? t("publicRating.subtitle", { technician: state.technicianName, complaint: state.complaint })
              : t("publicRating.subtitleNoName")}
          </p>
        </div>

        <Card className="items-center gap-4 py-6">
          <div role="radiogroup" aria-label={t("publicRating.tapToRate")} className="flex gap-2">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={stars === n}
                aria-label={t("publicRating.starAria", { count: n })}
                onClick={() => setStars(n)}
                className="rounded-lg p-1 focus-visible:ring-3 focus-visible:ring-ring/30 focus-visible:outline-none"
              >
                <Star className={`size-10 ${n <= stars ? "fill-warning text-warning" : "text-border"}`} aria-hidden />
              </button>
            ))}
          </div>
          <p className="text-sm text-text-muted" aria-live="polite">
            {stars > 0 ? t(`publicRating.starLabel.${stars}`) : t("publicRating.tapToRate")}
          </p>
        </Card>

        <Card className="gap-2 px-4">
          <Label htmlFor="rate-comment" className="px-1 text-sm font-semibold">{t("publicRating.commentLabel")}</Label>
          <textarea
            id="rate-comment"
            value={review}
            maxLength={MAX_REVIEW}
            onChange={(e) => setReview(e.target.value)}
            placeholder={t("publicRating.commentPlaceholder")}
            rows={3}
            className={textareaClass}
          />
        </Card>

        {submit.isError ? <p className="text-sm text-danger" role="alert">{t("publicRating.submitFailed")}</p> : null}
        <Button type="button" className="w-full" disabled={stars < 1 || submit.isPending} onClick={() => submit.mutate()}>
          {submit.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : t("publicRating.submit")}
        </Button>
      </>
    )
  }

  function renderThanks(googleUrl: string | null) {
    return (
      <Card className="items-center gap-3 px-4 py-8 text-center">
        <CheckCircle2 className="size-10 text-success" aria-hidden />
        <p className="text-base font-semibold">{t("publicRating.thanksTitle")}</p>
        {googleUrl ? (
          <>
            <p className="text-sm text-text-muted">{t("publicRating.googleAsk")}</p>
            {renderGoogleButton(googleUrl)}
          </>
        ) : stars < 5 ? (
          <p className="text-sm text-text-muted">{t("publicRating.lowThanks")}</p>
        ) : null}
      </Card>
    )
  }

  function renderGoogleButton(url: string) {
    return (
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex h-10 w-full items-center justify-center rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground"
        onClick={() => void markGoogleOpened(token).catch(() => {})}
      >
        {t("publicRating.googleButton")}
      </a>
    )
  }
}

function Message({ title, body }: { title: string; body: string }) {
  return (
    <Card className="items-center gap-2 px-4 py-8 text-center">
      <p className="text-base font-semibold">{title}</p>
      <p className="text-sm text-text-muted">{body}</p>
    </Card>
  )
}
