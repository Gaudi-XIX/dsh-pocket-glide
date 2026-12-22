// isInternetTunnelHost — classification only, no network, no bridge constructed.
// A public tunnel host that lands on loopback must be read as 'tunnel'; a plain
// LAN / unknown host must not be, or the phone is told to re-scan forever.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { isInternetTunnelHost } from '../lib/bridge.js'

test('serveo public hosts are read as internet tunnels', () => {
  assert.equal(isInternetTunnelHost('3ffd5f2423701e3c-141-11-127-91.serveousercontent.com'), true)
  // normalization: upper case and a trailing root dot still match
  assert.equal(isInternetTunnelHost('ABC.SERVEOUSERCONTENT.COM'), true)
  assert.equal(isInternetTunnelHost('abc.serveousercontent.com.'), true)
})

test('localhost.run (lhr.life) public hosts are read as internet tunnels', () => {
  assert.equal(isInternetTunnelHost('abcd1234.lhr.life'), true)
  assert.equal(isInternetTunnelHost('abcd1234.app.lhr.life'), true)
})

test('trycloudflare stays a tunnel but the API host does not', () => {
  assert.equal(isInternetTunnelHost('abc-1.trycloudflare.com'), true)
  assert.equal(isInternetTunnelHost('api.trycloudflare.com'), false)
})

test('pinggy public hosts are read as internet tunnels', () => {
  assert.equal(isInternetTunnelHost('xyz.pinggy.link'), true)
  assert.equal(isInternetTunnelHost('xyz.pinggy-free.link'), true)
  assert.equal(isInternetTunnelHost('xyz.pinggy.online'), true)
})

test('plain LAN and unknown hosts are not internet tunnels', () => {
  for (const host of [
    'localhost',
    '127.0.0.1',
    '192.168.1.10',
    '10.0.0.5',
    'my-pc.local',
    'pocket.local',
    'example.com',
    '',
  ]) {
    assert.equal(isInternetTunnelHost(host), false, `${JSON.stringify(host)} is not a tunnel`)
  }
})

test('the suffix match keeps the label boundary; apex and look-alikes do not match', () => {
  // a bare apex is not a *.serveousercontent.com / *.lhr.life host
  assert.equal(isInternetTunnelHost('serveousercontent.com'), false)
  assert.equal(isInternetTunnelHost('lhr.life'), false)
  // "…serveousercontent.com" without the dot separator is a different domain
  assert.equal(isInternetTunnelHost('evilserveousercontent.com'), false)
  assert.equal(isInternetTunnelHost('evillhr.life'), false)
})
