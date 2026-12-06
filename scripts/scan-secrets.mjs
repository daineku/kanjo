/**
 * Secret scan for tracked files.
 *
 * The repository is public. This fails the build when a tracked file contains
 * something shaped like a real credential: a payment key, a webhook signing
 * secret, a private key, a cloud access key, a signed token, or a database URL
 * with a password in it.
 *
 * It is a pattern check, not a guarantee — it catches the accident, not a
 * determined leak. Placeholders (`<…>`, `…`, `USER:PASSWORD@HOST`), values
 * built from variables, and addresses of local or CI databases are not
 * credentials and are ignored. A line that must legitimately match can carry
 * the marker `secret-scan:allow` with the reason next to it.
 *
 *   node scripts/scan-secrets.mjs            every tracked file
 *   node scripts/scan-secrets.mjs --self-test
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const RULES = [
  ['Stripe live secret key', /\b[sr]k_live_[A-Za-z0-9]{16,}/],
  ['Stripe test secret key', /\bsk_test_[A-Za-z0-9]{24,}/],
  ['Stripe webhook signing secret', /\bwhsec_[A-Za-z0-9]{24,}/],
  ['private key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/],
  ['AWS-style access key id', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['signed JWT', /\beyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{20,}/],
  ['Supabase secret key', /\bsb_secret_[A-Za-z0-9_-]{20,}|\bsbp_[a-f0-9]{40}\b/],
  ['Resend API key', /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}\b/],
  // A database URL whose password is a literal: not a placeholder, not a variable, not a local or CI server.
  ['database URL with a password', /\bpostgres(?:ql)?:\/\/[A-Za-z0-9_.-]+:(?!PASSWORD\b|\[|<|\$|%|\{|\*|x{3,}|\.\.\.)[^@\s'"`<>]{8,}@(?!(?:localhost|127\.0\.0\.1|postgres|db|HOST|host)(?:[:/]|$)|\$|<|\[)[A-Za-z0-9.-]+/],
]

const SKIP = /(^|\/)(package-lock\.json|.*\.(png|jpe?g|webp|avif|gif|ico|woff2?|ttf|mp4|webm|pdf|glb|svg))$/i

export function findSecrets(text) {
  const found = []
  text.split('\n').forEach((line, index) => {
    if (line.includes('secret-scan:allow')) return
    for (const [name, pattern] of RULES) {
      if (pattern.test(line)) found.push({ line: index + 1, name })
    }
  })
  return found
}

function selfTest() {
  const key = (prefix, n) => prefix + 'A1b2C3d4'.repeat(Math.ceil(n / 8)).slice(0, n)
  const mustMatch = [
    key('sk_live_', 24),
    key('rk_live_', 24),
    key('sk_test_', 24),
    key('whsec_', 32),
    '-----BEGIN ' + 'PRIVATE KEY-----',
    'AKIA' + 'ABCDEFGHIJKLMNOP',
    `postgres://store_cms:${key('', 20)}@db.abcdefghijklmnop.supabase.co:5432/postgres`,
  ]
  const mustPass = [
    'sk_live_…',
    'STRIPE_SECRET_KEY=sk_test_x',
    'DATABASE_URL=postgresql://USER:PASSWORD@HOST:5432/postgres',
    'postgres://postgres:postgres@localhost:5432/store_test',
    'postgres://store_cms:$CMS_DB_PASSWORD@$PG:5432/$DATABASE',
    'postgres://store_cms:<password>@<host>:5432/postgres',
    'postgres://store_cms:ci-only-password@localhost:5432/store_staging',
  ]
  const missed = mustMatch.filter((sample) => findSecrets(sample).length === 0)
  const falsePositives = mustPass.filter((sample) => findSecrets(sample).length > 0)
  if (missed.length || falsePositives.length) {
    console.error('secret scan self-test FAILED', { missed: missed.length, falsePositives })
    process.exit(1)
  }
  console.log(`secret scan self-test passed (${mustMatch.length} credentials caught, ${mustPass.length} placeholders ignored)`)
}

if (process.argv.includes('--self-test')) {
  selfTest()
} else {
  const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter((file) => file && !SKIP.test(file))
  let problems = 0
  for (const file of files) {
    let text
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    if (text.includes('\u0000')) continue
    for (const hit of findSecrets(text)) {
      problems += 1
      // The matching text is deliberately not printed.
      console.error(`${file}:${hit.line}: looks like a ${hit.name}`)
    }
  }
  if (problems > 0) {
    console.error(`\nsecret scan: ${problems} possible credential(s) in tracked files. Remove them (and rotate them if they were real).`)
    process.exit(1)
  }
  console.log(`secret scan: ${files.length} tracked files, nothing that looks like a credential`)
}
