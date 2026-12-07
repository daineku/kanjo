import assert from 'node:assert/strict'
import { test } from 'node:test'

import { STORE_BRAND, STORE_NAME, STORE_TITLE } from './brand.ts'
import { clientIpFromHeaders, storeConfigFromEnv } from './config.ts'

const headers = (map: Record<string, string>) => (name: string) => map[name.toLowerCase()] ?? null

test('on Vercel, the edge header wins over anything the visitor can send', () => {
  const get = headers({
    'x-vercel-forwarded-for': '203.0.113.9',
    'x-real-ip': '198.51.100.1',
    'x-forwarded-for': '10.9.9.9, 203.0.113.9',
  })
  assert.equal(clientIpFromHeaders(get, { onVercel: true }), '203.0.113.9')
})

test('off Vercel, x-vercel-forwarded-for is just a header a visitor typed', () => {
  const get = headers({ 'x-vercel-forwarded-for': '1.2.3.4', 'x-real-ip': '198.51.100.1' })
  assert.equal(clientIpFromHeaders(get, { onVercel: false }), '198.51.100.1')
})

test('falls back to the first forwarded hop, then to one shared bucket', () => {
  assert.equal(clientIpFromHeaders(headers({ 'x-forwarded-for': '2001:db8::1, 10.0.0.1' }), { onVercel: false }), '2001:db8::1')
  assert.equal(clientIpFromHeaders(headers({}), { onVercel: true }), 'unknown')
})

test('a value that is not an address is never forwarded to the backend', () => {
  for (const value of ['<script>', 'a'.repeat(200), 'drop table', '1.2.3.4\r\nx-injected: 1', '']) {
    assert.equal(clientIpFromHeaders(headers({ 'x-real-ip': value }), { onVercel: false }), 'unknown', value)
  }
  // A bad first candidate does not stop a good later one.
  assert.equal(
    clientIpFromHeaders(headers({ 'x-vercel-forwarded-for': 'nonsense!', 'x-real-ip': '198.51.100.7' }), { onVercel: true }),
    '198.51.100.7',
  )
})

test('the store stays off on a half or malformed configuration', () => {
  assert.equal(storeConfigFromEnv({}).enabled, false)
  assert.equal(storeConfigFromEnv({ STORE_CMS_URL: 'https://cms.shop.example' }).enabled, false)
  assert.equal(storeConfigFromEnv({ STORE_CMS_URL: 'http://cms.shop.example', STORE_CMS_TOKEN: 't' }).enabled, false)
  assert.equal(storeConfigFromEnv({ STORE_CMS_URL: 'https://u:p@cms.shop.example', STORE_CMS_TOKEN: 't' }).enabled, false)
  const on = storeConfigFromEnv({ STORE_CMS_URL: 'https://cms.shop.example/', STORE_CMS_TOKEN: 't' })
  assert.equal(on.enabled && on.apiUrl, 'https://cms.shop.example/api/storefront')
})

test('the public store name is LAPFIRE, in one place', () => {
  assert.equal(STORE_BRAND, 'LAPFIRE')
  assert.equal(STORE_NAME, 'LAPFIRE PARTS')
  assert.equal(STORE_TITLE, 'LAPFIRE Parts')
})
