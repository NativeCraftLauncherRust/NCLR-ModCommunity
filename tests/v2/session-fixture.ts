import { randomBytes } from 'node:crypto'
import { id, run } from '../../server/database/index.ts'
import { hashPassword } from '../../server/auth/password.ts'
import app from '../../server/app.ts'

// Call only from the isolated test process with a temporary SQLite database.
// Room and upload tests exercise authenticated requests without sending mail.
export async function fixtureSession(username: string, kind: 'app'|'web' = 'web', role?: 'superadmin'|'admin'|'creator') {
  if (process.env.NODE_ENV !== 'test' || !process.env.DATA_DIR) throw new Error('Test database required')
  const userId = id()
  const password = randomBytes(24).toString('base64url')
  run('INSERT INTO users(id,username,display_name,password,email_verified) VALUES(?,?,?,?,1)',
    userId, username, username.toUpperCase(), await hashPassword(password))
  if (role) run('INSERT INTO roles(user_id,role) VALUES(?,?)', userId, role)
  const response = await app.request('http://localhost:8080/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password, kind, label: 'Integration test' }),
  })
  if (response.status !== 200) throw new Error('Fixture login failed: ' + response.status)
  const { accessToken, csrf } = await response.json() as { accessToken?: string; csrf?: string }
  const cookie = response.headers.get('set-cookie')?.split(';')[0]
  if (kind === 'web' ? !cookie || !csrf : !accessToken) throw new Error('Missing fixture credentials')
  return { userId, accessToken, csrf, cookie }
}
