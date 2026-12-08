import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { ScanLine } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { SERIAL_FORMATS, cameraErrorKey, cameraScanSupported, pickSerial, type DetectedCode } from "@/lib/barcodeScan"

type Detector = { detect: (source: HTMLVideoElement) => Promise<DetectedCode[]> }
type DetectorCtor = new (opts: { formats: string[] }) => Detector

/**
 * serial numbers S3: opens the camera, reads the serial barcode and hands it to `onScan`. Hidden where the device
 * can't scan. The value lands in an editable box, so staff confirm it by eye. The camera always stops on close.
 */
export function ScanSerialButton({ onScan, label }: { onScan: (serial: string) => void; label: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  if (!cameraScanSupported()) return null
  return (
    <>
      <Button type="button" size="icon-sm" variant="outline" aria-label={label} title={label} onClick={() => setOpen(true)}>
        <ScanLine className="size-4" />
      </Button>
      {open ? (
        <Dialog open onOpenChange={(o) => !o && setOpen(false)}>
          <DialogContent>
            <DialogTitle>{t("scan.title")}</DialogTitle>
            <DialogDescription>{t("scan.hint")}</DialogDescription>
            <CameraReader
              onSerial={(s) => {
                onScan(s)
                setOpen(false)
              }}
            />
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  )
}

function CameraReader({ onSerial }: { onSerial: (serial: string) => void }) {
  const { t } = useTranslation()
  const videoRef = useRef<HTMLVideoElement>(null)
  const [message, setMessage] = useState<{ key: string; warn?: boolean } | null>(null)
  const onSerialRef = useRef(onSerial)
  onSerialRef.current = onSerial

  useEffect(() => {
    let stream: MediaStream | null = null
    let timer: number | undefined
    let stopped = false
    const Ctor = (globalThis as unknown as { BarcodeDetector: DetectorCtor }).BarcodeDetector
    const detector = new Ctor({ formats: SERIAL_FORMATS })

    async function tick() {
      const video = videoRef.current
      if (stopped || !video) return
      try {
        if (video.readyState >= 2) {
          const pick = pickSerial(await detector.detect(video))
          if (stopped) return
          if (pick && "serial" in pick) return onSerialRef.current(pick.serial)
          if (pick) setMessage({ key: "scan.productCode", warn: true })
        }
      } catch {
        // one bad frame: keep trying
      }
      timer = window.setTimeout(tick, 250)
    }

    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: "environment" }, audio: false })
      .then((s) => {
        if (stopped) return s.getTracks().forEach((tr) => tr.stop())
        stream = s
        if (videoRef.current) {
          videoRef.current.srcObject = s
          void videoRef.current.play().catch(() => undefined)
        }
        void tick()
      })
      .catch((err) => setMessage({ key: cameraErrorKey(err) }))

    return () => {
      stopped = true
      window.clearTimeout(timer)
      stream?.getTracks().forEach((tr) => tr.stop())
    }
  }, [])

  return (
    <div className="space-y-2">
      <video ref={videoRef} muted playsInline className="aspect-[4/3] w-full rounded-xl bg-black object-cover" aria-hidden />
      {message ? (
        <p role="alert" className={message.warn ? "text-sm text-warning" : "text-sm text-danger"}>
          {t(message.key)}
        </p>
      ) : null}
    </div>
  )
}
