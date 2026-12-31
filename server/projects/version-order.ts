type Identifier = number | string
type ParsedVersion = { core: Identifier[]; prerelease: Identifier[]; build: Identifier[] }

const identifier = (value: string): Identifier => /^\d+$/.test(value) ? Number(value) : value

function parseVersion(value: string): ParsedVersion {
  const buildAt = value.indexOf('+')
  const withoutBuild = buildAt < 0 ? value : value.slice(0, buildAt)
  const build = buildAt < 0 ? [] : value.slice(buildAt + 1).split('.').map(identifier)
  const prereleaseAt = withoutBuild.indexOf('-')
  const core = (prereleaseAt < 0 ? withoutBuild : withoutBuild.slice(0, prereleaseAt)).split('.').map(identifier)
  const prerelease = prereleaseAt < 0 ? [] : withoutBuild.slice(prereleaseAt + 1).split('.').map(identifier)
  return { core, prerelease, build }
}

function compareIdentifier(a: Identifier, b: Identifier): number {
  if (typeof a === 'number' && typeof b === 'number') return a === b ? 0 : a < b ? -1 : 1
  if (typeof a === 'number') return -1
  if (typeof b === 'number') return 1
  return a === b ? 0 : a < b ? -1 : 1
}

/**
 * Natural order for community version labels. Numeric components are compared
 * as numbers (0.9.12 > 0.9.2), ordinary releases outrank prereleases, and the
 * build suffix used for port revisions breaks ties (+nclr.1 > +nclr.0 > none).
 * Returns a negative number when a is older than b, zero when equivalent.
 */
export function compareVersionStrings(a: string, b: string): number {
  const x = parseVersion(a), y = parseVersion(b)
  const length = Math.max(x.core.length, y.core.length)
  for (let i = 0; i < length; i++) {
    const result = compareIdentifier(x.core[i] ?? 0, y.core[i] ?? 0)
    if (result) return result
  }
  if (!x.prerelease.length || !y.prerelease.length) {
    if (x.prerelease.length !== y.prerelease.length) return x.prerelease.length ? -1 : 1
  } else {
    const count = Math.max(x.prerelease.length, y.prerelease.length)
    for (let i = 0; i < count; i++) {
      if (i >= x.prerelease.length) return -1
      if (i >= y.prerelease.length) return 1
      const result = compareIdentifier(x.prerelease[i], y.prerelease[i])
      if (result) return result
    }
  }
  // SemVer ignores build metadata for precedence, but these builds identify
  // newer NCLR/port revisions of the same upstream version. Sort them
  // numerically as well so the revision shown first is the newest build.
  if (!x.build.length || !y.build.length) {
    if (x.build.length !== y.build.length) return x.build.length ? 1 : -1
  } else {
    const count = Math.max(x.build.length, y.build.length)
    for (let i = 0; i < count; i++) {
      if (i >= x.build.length) return -1
      if (i >= y.build.length) return 1
      const result = compareIdentifier(x.build[i], y.build[i])
      if (result) return result
    }
  }
  return a === b ? 0 : a < b ? -1 : 1
}

export function sortVersionsNewestFirst<T extends { version: string }>(versions: readonly T[]): T[] {
  return [...versions].sort((a, b) => compareVersionStrings(b.version, a.version))
}
