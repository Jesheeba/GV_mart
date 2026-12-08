# Barcode scan into serial boxes (S3) — 2026-12-07

## Purpose
Read the serial barcode on the product box and fill the serial box automatically, with no typing.

## Architecture
- **Handheld scanner (USB/Bluetooth):** acts as a keyboard. No library. Handled in S2 (Enter moves to the next box).
- **Phone/tablet camera:** one shared `ScanSerialButton` → opens a camera sheet → decodes → fills the box it belongs to → closes.
  - Decoder: the standard `BarcodeDetector` API where the browser has it (Android Chrome/WebView), else a lazy-loaded WASM polyfill (`barcode-detector` package, zxing-based). Both are one API and one code path. The library loads only when the camera opens.
  - Formats: Code 128, Code 39, QR, Data Matrix, EAN-13/UPC.
  - Android app: add `android.permission.CAMERA` to the manifest. Capacitor's WebView grants `getUserMedia` once the app has the permission. **New APK required** (OTA can't add permissions). iOS: `NSCameraUsageDescription`.
- Result stays editable in the box, and staff confirm it by eye.
- If the code is EAN-13/UPC (usually the *product* barcode, not the serial), show "This looks like the product code, not the serial — scan the serial barcode" and don't fill the box.
- Exact package version chosen at build (must support current Chrome/WebView; pinned in package.json).

## Impact map
| Touches | Risk |
|---|---|
| `package.json` (new dep) | Bundle size: lazy import only, measured before/after. |
| `AndroidManifest.xml`, iOS `Info.plist` | Needs a new APK/IPA. Until users install it, the camera button shows "Update the app to scan". Typing and the handheld scanner still work. |
| Capacitor OTA (`@capgo/capacitor-updater`) | The web bundle with the scan button can ship OTA. Old APKs without the permission must fail gracefully. |
| S2 serial boxes, S4 Add serial, S5 technician job | All use the same button. |

## Edge cases
- Camera permission denied → message, box still typeable.
- No camera (desktop) → button hidden when `mediaDevices` is missing.
- Several barcodes in view → the first non-EAN code read is used. Staff can rescan.
- Sheet closed mid-scan → camera stream stopped (no camera light left on).
- HTTP (non-secure) origin → camera unavailable → button hidden.

## Acceptance criteria
1. Code 128 serial scanned → box filled and sheet closed; stream tracks stopped.
2. EAN-13 scanned → warning, box unchanged.
3. Permission denied / no camera → no crash; typing works.
4. Decoder library absent from the main bundle (lazy chunk).
5. Android APK with CAMERA permission scans in the app (manual device check, recorded in TESTING.md).

## As built — S3 (2026-12-08)
- Changed from plan: **no polyfill library**. Native `BarcodeDetector` only (Android Chrome + Android app WebView). Where it's missing (desktop Windows Chrome, iOS) the Scan button is hidden; typing and the handheld scanner still work. Reason: no new dependency, and the target devices are Android phones. If the device check shows the app WebView lacks it, add the `barcode-detector` package as a lazy fallback.
- `src/lib/barcodeScan.ts` (pure: `pickSerial`, `cameraScanSupported`, `cameraErrorKey`), `src/components/shared/ScanSerialButton.tsx` (dialog + camera, scans every 250 ms, stops the camera on close).
- Used in the New Sale serial boxes (S2); S4/S5 reuse it.
- `AndroidManifest.xml`: CAMERA permission + `uses-feature camera required=false`. **New APK needed** (OTA can't add permissions); old APKs show "Camera blocked… update the app".
- AC4 (lazy chunk) is moot: no library. AC5 needs a manual device check after the new APK.
