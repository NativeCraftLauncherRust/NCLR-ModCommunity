const names = ['GITHUB_OAUTH_CLIENT_ID','GITHUB_OAUTH_CLIENT_SECRET','GITHUB_APP_ID','GITHUB_APP_PRIVATE_KEY','GITHUB_INSTALLATION_ID','GITHUB_WEBHOOK_SECRET','SESSION_SECRET']
const token = process.env.CLOUDFLARE_API_TOKEN
const account = process.env.CLOUDFLARE_ACCOUNT_ID
if (!token || !account) throw new Error('Cloudflare deployment credentials are unavailable.')
for (const name of names) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not configured in the protected deployment environment.`)
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/nclr-mod-community/secrets`, {
    method:'PUT', headers:{Authorization:`Bearer ${token}`,'content-type':'application/json'},
    body:JSON.stringify({name,type:'secret_text',text:value}), redirect:'error'
  })
  if (!response.ok) throw new Error(`Could not set ${name}: HTTP ${response.status}`)
}
console.log(`Provisioned ${names.length} server-only Worker secrets.`)
