import type { Manifest } from '../storage/uploads.ts'
import { portablePackageFilename } from '../storage/filename.ts'

export const catalogPackageLimit = 512 * 1024 ** 2
const internalId = /^[a-z][a-z0-9_]{0,63}$/
const projectId = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/
const semver = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/

export function validReleaseVersion(value: string): boolean {
  return Buffer.byteLength(value, 'utf8') <= 96 && semver.test(value)
}

/** Returns the metadata field that prevents this release from entering a signed catalog. */
export function releaseIssue(
  version: { version: string; filename: string; size: number; hash: string },
  manifest: Manifest,
): string | null {
  // The filename is normalized by the uploader and again by the catalog
  // builder, so check the same portable representation the launcher receives.
  if (portablePackageFilename(version.filename) !== version.filename) return 'file.name'
  if (!validReleaseVersion(version.version)) return 'version'
  if (!Number.isSafeInteger(version.size) || version.size < 1 || version.size > catalogPackageLimit) return 'file.size'
  if (!/^[a-f0-9]{64}$/.test(version.hash)) return 'file.sha256'
  if (manifest.wasm && (!/^[a-f0-9]{128}$/.test(manifest.wasm.sha512) || !manifest.wasm.toolchain.trim()
    || !['client', 'server', 'both'].includes(manifest.wasm.side)
    || Object.entries(manifest.wasm.linked ?? {}).some(([id, hash]) => !internalId.test(id) || !/^[a-f0-9]{128}$/.test(hash))))
    return 'wasm'
  const relations = [...(manifest.dependencies ?? []), ...(manifest.conflicts ?? [])] as Array<{
    internalId?: string; projectId?: string | null; side?: string | null
  }>
  const invalidRelation = relations.some(relation =>
    (relation.internalId !== undefined && !internalId.test(relation.internalId))
    || (relation.projectId != null && !projectId.test(relation.projectId))
    || (relation.projectId == null && relation.internalId == null)
    || (relation.side != null && !['client', 'server', 'both'].includes(relation.side)))
  return invalidRelation ? 'relation' : null
}
