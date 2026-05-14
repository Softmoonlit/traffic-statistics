const test = require('node:test')
const assert = require('node:assert')

global.window = {}
global.Plugin = { id: 'test_id', name: 'test plugin', ApiAddress: '127.0.0.1:0' }
global.Plugins = {
  formatDate: () => '2026-05',
  ReadFile: async () => '{}',
  WriteFile: async () => {},
  ReadDir: async () => [],
  StartServer: async () => {},
  StopServer: async () => {},
  useKernelApiStore: () => ({
    onConnections: () => () => {},
    onLogs: () => () => {},
    onTraffic: () => () => {},
    onMemory: () => () => {}
  })
}

const { attribution } = require('../plugin-traffic-statistics.js')

test('attributeConnection 对空 chains 返回 DIRECT 节点和 null 策略组', () => {
  const record = attribution.attributeConnection([], 'example.com', '/usr/bin/curl')
  assert.strictEqual(record.node, 'DIRECT')
  assert.strictEqual(record.policyGroup, null)
  assert.strictEqual(record.domain, 'example.com')
  assert.strictEqual(record.processPath, '/usr/bin/curl')
})

test('attributeConnection 对单元素 DIRECT chains 返回 DIRECT 节点和 null 策略组', () => {
  const record = attribution.attributeConnection(['DIRECT'], 'example.com', 'system')
  assert.strictEqual(record.node, 'DIRECT')
  assert.strictEqual(record.policyGroup, null)
})

test('attributeConnection 对多元素代理链返回首元素节点和末元素策略组', () => {
  const record = attribution.attributeConnection(['TW-Node', 'Auto-Group', '谷歌'], 'google.com', '/usr/bin/curl')
  assert.strictEqual(record.node, 'TW-Node')
  assert.strictEqual(record.policyGroup, '谷歌')
})

test('attributeConnection 对含 REJECT 的 chains 正确归因', () => {
  const record = attribution.attributeConnection(['REJECT'], 'ad.example.com', 'system')
  assert.strictEqual(record.node, 'REJECT')
  assert.strictEqual(record.policyGroup, null)
})

test('attributeConnection 对 DIRECT 带策略组正确归因', () => {
  const record = attribution.attributeConnection(['DIRECT', '国内'], 'baidu.com', 'system')
  assert.strictEqual(record.node, 'DIRECT')
  assert.strictEqual(record.policyGroup, '国内')
})

test('attributeConnection 对非域名目标返回 rootDomain 为 null', () => {
  const record = attribution.attributeConnection(['DIRECT'], '192.0.2.1', 'system')
  assert.strictEqual(record.rootDomain, null)
  assert.strictEqual(record.domain, '192.0.2.1')
})

test('attributeConnection 对域名目标返回 rootDomain 为根域名', () => {
  const record = attribution.attributeConnection(['US-Proxy', '节点'], 'video.google.com', '/usr/bin/curl')
  assert.strictEqual(record.rootDomain, 'google.com')
  assert.strictEqual(record.domain, 'video.google.com')
})

test('attributeConnection 对 null chains 返回默认值', () => {
  const record = attribution.attributeConnection(null, 'example.com', '/usr/bin/curl')
  assert.strictEqual(record.node, 'DIRECT')
  assert.strictEqual(record.policyGroup, null)
})

test('attributeConnection 对空 host 返回 unknown', () => {
  const record = attribution.attributeConnection(['DIRECT'], '', 'system')
  assert.strictEqual(record.domain, 'unknown')
  assert.strictEqual(record.rootDomain, null)
})

test('attributeConnection 对空 processPath 返回 system', () => {
  const record = attribution.attributeConnection(['DIRECT'], 'example.com', '')
  assert.strictEqual(record.processPath, 'system')
})

test('attributionToKey 编码域名目标 key 与现有手动拼装格式一致', () => {
  const record = {
    rootDomain: 'google.com',
    domain: 'video.google.com',
    node: 'HK-Node',
    policyGroup: '谷歌',
    processPath: 'C:\\Program Files\\Browser\\browser.exe'
  }
  const key = attribution.attributionToKey(record)
  const expected = JSON.stringify(['google.com', 'video.google.com', 'HK-Node', '谷歌', 'C:\\Program Files\\Browser\\browser.exe'])
  assert.strictEqual(key, expected)
})

test('attributionToKey 编码非域名目标使用哨兵值', () => {
  const record = {
    rootDomain: null,
    domain: '192.0.2.1',
    node: 'DIRECT',
    policyGroup: null,
    processPath: 'system'
  }
  const key = attribution.attributionToKey(record)
  const expected = JSON.stringify(['__NON_DOMAIN_TARGET__', '192.0.2.1', 'DIRECT', '__NO_POLICY_GROUP__', 'system'])
  assert.strictEqual(key, expected)
})

test('attributionToKey 与 keyToAttribution 往返一致', () => {
  const records = [
    { rootDomain: 'google.com', domain: 'video.google.com', node: 'HK-Node', policyGroup: '谷歌', processPath: '/usr/bin/curl' },
    { rootDomain: null, domain: '192.0.2.1', node: 'DIRECT', policyGroup: null, processPath: 'system' },
    { rootDomain: 'example.com', domain: 'api.example.com', node: 'US-Proxy', policyGroup: null, processPath: 'C:\\Tools\\curl.exe' },
    { rootDomain: null, domain: '10.0.0.1', node: 'REJECT', policyGroup: '广告拦截', processPath: '/usr/local/bin/app' }
  ]

  for (const original of records) {
    const key = attribution.attributionToKey(original)
    const restored = attribution.keyToAttribution(key)
    assert.deepStrictEqual(restored, original)
  }
})

test('keyToAttribution 将历史哨兵字符串映射为 null', () => {
  const legacyKey = JSON.stringify(['__NON_DOMAIN_TARGET__', '192.0.2.1', 'DIRECT', '__NO_POLICY_GROUP__', 'system'])
  const record = attribution.keyToAttribution(legacyKey)
  assert.strictEqual(record.rootDomain, null)
  assert.strictEqual(record.policyGroup, null)
  assert.strictEqual(record.domain, '192.0.2.1')
  assert.strictEqual(record.node, 'DIRECT')
  assert.strictEqual(record.processPath, 'system')
})

test('keyToAttribution 对无效 JSON 返回 null', () => {
  assert.strictEqual(attribution.keyToAttribution('not-json'), null)
  assert.strictEqual(attribution.keyToAttribution(''), null)
})

test('keyToAttribution 对空策略组哨兵正确映射', () => {
  const key = JSON.stringify(['example.com', 'api.example.com', 'DIRECT', '__NO_POLICY_GROUP__', 'system'])
  const record = attribution.keyToAttribution(key)
  assert.strictEqual(record.rootDomain, 'example.com')
  assert.strictEqual(record.policyGroup, null)
})

test('getRootDomain 行为与现有实现一致', () => {
  assert.strictEqual(attribution.getRootDomain('video.google.com'), 'google.com')
  assert.strictEqual(attribution.getRootDomain('example.com'), 'example.com')
  assert.strictEqual(attribution.getRootDomain('192.0.2.1'), '192.0.2.1')
  assert.strictEqual(attribution.getRootDomain('localhost'), 'localhost')
  assert.strictEqual(attribution.getRootDomain('www.example.co.uk'), 'example.co.uk')
  assert.strictEqual(attribution.getRootDomain(null), null)
})

test('isNonProxyNodeName 行为与现有实现一致', () => {
  assert.strictEqual(attribution.isNonProxyNodeName('DIRECT'), true)
  assert.strictEqual(attribution.isNonProxyNodeName('REJECT'), true)
  assert.strictEqual(attribution.isNonProxyNodeName('US-Proxy'), false)
  assert.strictEqual(attribution.isNonProxyNodeName('HK-Node'), false)
})

test('归因 Module 哨兵常量不暴露给外部', () => {
  const keys = Object.keys(attribution)
  assert.strictEqual(keys.includes('_SENTINEL_NON_DOMAIN'), false)
  assert.strictEqual(keys.includes('_SENTINEL_NO_POLICY'), false)
  assert.strictEqual(keys.includes('NON_DOMAIN_TARGET'), false)
  assert.strictEqual(keys.includes('NO_POLICY_GROUP'), false)
})
