// Keep every published asset name portable to the launcher's signed Registry
// validator, regardless of what a browser or upload form sends as x-file-name.
const alphanumeric = /[\p{Alphabetic}\p{N}]/u
const allowed = /^[\p{Alphabetic}\p{N}_.+-]$/u
const maxStemBytes = 240

export function portablePackageFilename(value: string): string {
  const stem = value.normalize('NFC').replace(/\.hmod$/i, '')
  let normalized = ''
  for (const character of stem) {
    if (alphanumeric.test(character) || allowed.test(character)) {
      if (character === '-' && normalized.endsWith('-')) continue
      normalized += character
    } else if (normalized && !normalized.endsWith('-')) {
      normalized += '-'
    }
  }
  normalized = normalized.replace(/^[^\p{Alphabetic}\p{N}]+/u, '').replace(/[_.+-]+$/u, '')
  let bounded = ''
  let bytes = 0
  for (const character of normalized) {
    const size = Buffer.byteLength(character, 'utf8')
    if (bytes + size > maxStemBytes) break
    bounded += character
    bytes += size
  }
  bounded = bounded.replace(/[_.+-]+$/u, '')
  return (bounded || 'package') + '.hmod'
}
