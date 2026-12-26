#!/usr/bin/env node
// One-command OTA publish: build the web bundle, zip it, sign the
// manifest, and drop both into public/ota/<channel>/ so the next Vercel
// deploy (a plain git push — no store build) serves it.
//
// Usage:
//   OTA_PRIVATE_KEY_PATH=../../_local_only/secrets/ota/ota-signing-private.jwk.json \
//   node scripts/ota-publish.mjs --channel technician-test --build 3 --min-native-build 1 [--frozen] [--notes "..."]
//
// The private key path defaults to the standard _local_only/secrets
// location two levels above the worktree root, so a normal release from
// the main checkout needs no env var at all.

import { execFileSync } from "node:child_process"
import { createHash, sign } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import AdmZip from "adm-zip"

// Keep only this many most-recent bundle files per channel (owner decision,
// 2026-10-29): bounds how much the repo grows per release, and keeps the
// previous build's zip around so a rollback (point the manifest back at
// it) never needs a rebuild. 2 is the minimum that allows "roll back one
// release" at all — raise it if that's ever not enough.
const BUNDLES_TO_KEEP_PER_CHANNEL = 2

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")

function parseArgs(argv) {
  const args = { channel: "technician-test", frozen: false, notes: "" }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--channel") args.channel = argv[++i]
    else if (a === "--build") args.buildNumber = Number(argv[++i])
    else if (a === "--min-native-build") args.minNativeBuild = Number(argv[++i])
    else if (a === "--frozen") args.frozen = true
    else if (a === "--notes") args.notes = argv[++i]
    else if (a === "--private-key") args.privateKeyPath = argv[++i]
  }
  return args
}

function pruneOldBundles(outDir, justPublishedBuildNumber) {
  const bundleFiles = readdirSync(outDir)
    .map((name) => {
      const match = /^bundle-(\d+)\.zip$/.exec(name)
      return match ? { name, buildNumber: Number(match[1]) } : null
    })
    .filter(Boolean)
    .sort((a, b) => b.buildNumber - a.buildNumber)

  const toDelete = bundleFiles.slice(BUNDLES_TO_KEEP_PER_CHANNEL)
  for (const { name, buildNumber } of toDelete) {
    // Never delete the one the manifest we're about to write points at,
    // even if --build was re-run with an old number for some reason.
    if (buildNumber === justPublishedBuildNumber) continue
    rmSync(join(outDir, name))
    console.log(`  pruned old bundle: ${name}`)
  }
}

function canonicalManifestString(m) {
  return [m.channel, m.version, String(m.buildNumber), m.url, m.checksum, String(m.minNativeBuild), String(m.frozen), m.publishedAt].join("|")
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.channel !== "production" && args.channel !== "technician-test") {
    throw new Error(`--channel must be "production" or "technician-test", got "${args.channel}"`)
  }
  if (!Number.isFinite(args.buildNumber) || args.buildNumber <= 0) {
    throw new Error("--build <positive integer> is required (strictly increasing per channel)")
  }
  if (!Number.isFinite(args.minNativeBuild) || args.minNativeBuild <= 0) {
    throw new Error("--min-native-build <positive integer> is required (native versionCode floor)")
  }

  const privateKeyPath = args.privateKeyPath ?? process.env.OTA_PRIVATE_KEY_PATH ?? resolve(repoRoot, "..", "..", "..", "secrets", "ota", "ota-signing-private.jwk.json")
  if (!existsSync(privateKeyPath)) {
    throw new Error(`OTA signing private key not found at ${privateKeyPath}. Pass --private-key <path> or set OTA_PRIVATE_KEY_PATH.`)
  }

  console.log("> npm run build")
  // shell:true is required for npm.cmd to spawn correctly from some Windows
  // shells (git-bash included); safe here since the command/args are fixed
  // literals, never derived from this script's own CLI input.
  execFileSync("npm", ["run", "build"], { cwd: repoRoot, stdio: "inherit", shell: true })

  const distDir = join(repoRoot, "dist")
  if (!existsSync(distDir)) throw new Error("dist/ not found after build")

  console.log("> zipping dist/")
  const zip = new AdmZip()
  // public/ota/** is copied into dist/ by the build; leaving it in would pack every earlier bundle inside the new one.
  zip.addLocalFolder(distDir, "", (name) => !/^ota[\\/]/.test(name))
  const zipBuffer = zip.toBuffer()

  const version = `${new Date().toISOString().slice(0, 10)}-b${args.buildNumber}`
  const outDir = join(repoRoot, "public", "ota", args.channel)
  mkdirSync(outDir, { recursive: true })
  // Versioned filename (not a fixed "bundle.zip") so the last
  // BUNDLES_TO_KEEP_PER_CHANNEL builds can coexist — that's what makes a
  // rollback possible without rebuilding an old bundle from source.
  const bundleFileName = `bundle-${args.buildNumber}.zip`
  writeFileSync(join(outDir, bundleFileName), zipBuffer)

  const checksum = createHash("sha256").update(zipBuffer).digest("hex")

  pruneOldBundles(outDir, args.buildNumber)

  // Filled in by the owner's deploy — the publish script doesn't know the
  // final Vercel domain, so it writes a placeholder the deploy step (or a
  // manual edit) must replace before pushing. See PUBLISH.md.
  const siteOrigin = process.env.OTA_SITE_ORIGIN ?? "https://REPLACE_WITH_VERCEL_DOMAIN"

  const payload = {
    channel: args.channel,
    version,
    buildNumber: args.buildNumber,
    url: `${siteOrigin}/ota/${args.channel}/${bundleFileName}`,
    checksum,
    minNativeBuild: args.minNativeBuild,
    frozen: args.frozen,
    publishedAt: new Date().toISOString(),
  }

  const privateKeyJwk = JSON.parse(readFileSync(privateKeyPath, "utf8"))
  const privateKey = { key: privateKeyJwk, format: "jwk" }
  const message = Buffer.from(canonicalManifestString(payload), "utf8")
  const signature = sign(null, message, privateKey).toString("base64")

  const manifest = { ...payload, signature }
  writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2))

  console.log(`\nWrote public/ota/${args.channel}/manifest.json and ${bundleFileName}`)
  console.log(`  version: ${version}  buildNumber: ${args.buildNumber}  checksum: ${checksum}`)
  if (siteOrigin.includes("REPLACE_WITH_VERCEL_DOMAIN")) {
    console.log(`\n  WARNING: manifest.url uses a placeholder domain. Re-run with OTA_SITE_ORIGIN=https://<your-vercel-domain> before committing, or hand-edit the url field.`)
  }
  console.log("\nNext: commit public/ota/** and push to main (Vercel deploys it automatically — no store build needed).")
}

main()
