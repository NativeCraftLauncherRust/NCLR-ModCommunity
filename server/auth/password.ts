import { argon2, randomBytes, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { fail } from '../http.ts'

const derive = promisify(argon2)
let active = 0
async function key(password: string, salt: Buffer) {
  if (active >= 4) fail(429, 'auth_busy', 'Authentication is busy. Try again shortly.')
  active++
  try {
    return await derive('argon2id', { message: password, nonce: salt, memory: 32768, passes: 3, parallelism: 1, tagLength: 32 })
  } finally { active-- }
}
export async function hashPassword(password: string) {
  const salt = randomBytes(16)
  return ['argon2id-v1', salt.toString('base64url'), (await key(password, salt)).toString('base64url')].join('$')
}
const dummy = randomBytes(32)
export async function checkPassword(password: string, stored?: string | null) {
  const parts = stored?.split('$')
  const valid = parts?.length === 3 && parts[0] === 'argon2id-v1'
  const actual = await key(password, valid ? Buffer.from(parts[1], 'base64url') : dummy.subarray(0, 16))
  const expected = valid ? Buffer.from(parts[2], 'base64url') : dummy
  return actual.length === expected.length && timingSafeEqual(actual, expected) && !!valid
}
