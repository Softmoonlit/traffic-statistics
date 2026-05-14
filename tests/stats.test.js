const test = require('node:test');
const assert = require('node:assert');

global.window = {};
global.Plugin = { id: 'test_id', name: 'test plugin', ApiAddress: '127.0.0.1:0' };
let routeHandler = null;
let monthFiles = [];
global.Plugins = {
  formatDate: () => '2026-05',
  ReadFile: async () => '{}',
  WriteFile: async () => {},
  ReadDir: async () => monthFiles,
  StartServer: async (address, id, handler) => {
    routeHandler = handler;
  },
  StopServer: async () => {},
  useKernelApiStore: () => ({
    onConnections: () => () => {},
    onLogs: () => () => {},
    onTraffic: () => () => {},
    onMemory: () => () => {}
  })
};

const plugin = require('../plugin-traffic-statistics.js');

test('应该将 DIRECT 节点流量完全累加到 nonProxy 项', () => {
  const target = plugin.createEmptyStats();

  plugin.updateStats(target, 100, 200, true, {
    node: 'DIRECT',
    domain: 'example.com',
    rootDomain: 'example.com',
    processPath: 'curl',
    rule: 'Match',
    tags: [],
    clientIP: '127.0.0.1'
  });

});

test('应该将 REJECT 节点流量完全累加到 nonProxy 项', () => {
  const target = plugin.createEmptyStats();

  plugin.updateStats(target, 30, 40, true, {
    node: 'REJECT',
    domain: 'blocked.example.com',
    rootDomain: 'example.com',
    processPath: 'curl',
    rule: 'Match',
    tags: [],
    clientIP: '127.0.0.1'
  });

});

test('应该将代理节点流量完全累加到 proxy 项', () => {
  const target = plugin.createEmptyStats();

  plugin.updateStats(target, 11, 22, true, {
    node: 'US-Proxy',
    domain: 'proxy.example.com',
    rootDomain: 'example.com',
    processPath: 'curl',
    rule: 'Match',
    tags: [],
    clientIP: '127.0.0.1'
  });

});

test('同一域名在代理与非代理流量下应分别累加', () => {
  const target = plugin.createEmptyStats();

  plugin.updateStats(target, 10, 20, true, {
    node: 'DIRECT',
    domain: 'mixed.example.com',
    rootDomain: 'example.com',
    processPath: 'curl',
    rule: 'Match',
    tags: [],
    clientIP: '127.0.0.1'
  });

  plugin.updateStats(target, 7, 13, true, {
    node: 'US-Proxy',
    domain: 'mixed.example.com',
    rootDomain: 'example.com',
    processPath: 'curl',
    rule: 'Match',
    tags: [],
    clientIP: '127.0.0.1'
  });

});


test('投影函数应该正确输出 all/proxy/nonProxy 结果', () => {
  const projectedAll = plugin.projectTrafficBucket({
    proxy: { up: 3, down: 4, hits: 1 },
    nonProxy: { up: 7, down: 8, hits: 2 }
  }, 'all');
  const projectedProxy = plugin.projectTrafficBucket({
    proxy: { up: 3, down: 4, hits: 1 },
    nonProxy: { up: 7, down: 8, hits: 2 }
  }, 'proxy');
  const projectedNonProxy = plugin.projectTrafficBucket({
    proxy: { up: 3, down: 4, hits: 1 },
    nonProxy: { up: 7, down: 8, hits: 2 }
  }, 'nonProxy');

  assert.deepStrictEqual(projectedAll, { up: 10, down: 12, hits: 3 });
  assert.deepStrictEqual(projectedProxy, { up: 3, down: 4, hits: 1 });
  assert.deepStrictEqual(projectedNonProxy, { up: 7, down: 8, hits: 2 });
  assert.deepStrictEqual(plugin.projectRankValue(5), { count: 5 });
});

test('节点语义判断应该正确', () => {
  assert.strictEqual(plugin.attribution.isNonProxyNodeName('DIRECT'), true);
  assert.strictEqual(plugin.attribution.isNonProxyNodeName('REJECT'), true);
  assert.strictEqual(plugin.attribution.isNonProxyNodeName('US-Proxy'), false);
});

test('module.exports 应清理旧归因导出并暴露 attribution 对象', () => {
  assert.strictEqual(typeof plugin.attribution, 'object');
  assert.strictEqual('getChainAttribution' in plugin, false);
  assert.strictEqual('getTrafficDetailRoot' in plugin, false);
  assert.strictEqual('getProcessName' in plugin, false);
  assert.strictEqual('isNonProxyNodeName' in plugin, false);
});

test('月份文件名清理应该去掉版本后缀并过滤无关文件', () => {
  assert.strictEqual(plugin.cleanMonthFilename('2026-05-v2.json'), '2026-05');
  assert.strictEqual(plugin.cleanMonthFilename('2026-04-v1.json'), null);
  assert.strictEqual(plugin.cleanMonthFilename('2026-03.json'), null);
  assert.strictEqual(plugin.cleanMonthFilename('2026-03-v10.json'), null);
  assert.strictEqual(plugin.cleanMonthFilename('tags.json'), null);
  assert.strictEqual(plugin.cleanMonthFilename('readme.txt'), null);
  assert.strictEqual(plugin.cleanMonthFilename('data.json'), null);
});

test('历史月份接口应该只返回 v2 月份文件', async () => {
  monthFiles = [
    { name: '2026-04-v1.json' },
    { name: '2026-05-v2.json' },
    { name: '2026-03.json' },
    { name: '2026-06-v2.json' },
    { name: '2026-05-v2.json' },
    { name: 'tags.json' }
  ];

  await plugin.Start();

  let response = null;
  await routeHandler(
    { method: 'GET', url: '/v1/stats/history/months' },
    { end: (code, headers, body) => { response = { code, headers, body }; } }
  );

  assert.strictEqual(response.code, 200);
  assert.deepStrictEqual(JSON.parse(response.body), ['2026-06', '2026-05']);
});

test('概览接口应该返回当前月份实际存在的日期列表', async () => {
  const monthlyStats = plugin.createMonthlyStats();
  monthlyStats.daily['10'] = plugin.createEmptyStats();
  monthlyStats.daily['2'] = plugin.createEmptyStats();
  global.Plugins.ReadFile = async () => JSON.stringify(monthlyStats);

  await plugin.onReady();

  let response = null;
  await routeHandler(
    { method: 'GET', url: '/v1/stats/overview' },
    { end: (code, headers, body) => { response = { code, headers, body }; } }
  );

  assert.strictEqual(response.code, 200);
  assert.deepStrictEqual(JSON.parse(response.body).available_days, ['2', '10']);
});

test('createMonthlyStats 应该生成带 daily 的 v2 月数据结构', () => {
  const stats = plugin.createMonthlyStats();
  assert.deepStrictEqual(stats.summary, {
    proxy: { up: 0, down: 0, hits: 0 },
    nonProxy: { up: 0, down: 0, hits: 0 }
  });
  assert.deepStrictEqual(stats.daily, {});
});


test('联合明细行应该按联合键聚合并投影为展示字段', () => {
  const target = plugin.createEmptyStats();

  plugin.updateStats(target, 100, 200, true, {
    node: 'HK-Node',
    policyGroup: '谷歌',
    domain: 'video.google.com',
    rootDomain: 'google.com',
    processPath: 'C:\\Program Files\\Browser\\browser.exe',
    rule: 'Rule-1',
    tags: [],
    clientIP: '127.0.0.1'
  });
  plugin.updateStats(target, 50, 70, false, {
    node: 'HK-Node',
    policyGroup: '谷歌',
    domain: 'video.google.com',
    rootDomain: 'google.com',
    processPath: 'C:\\Program Files\\Browser\\browser.exe',
    rule: 'Rule-1',
    tags: [],
    clientIP: '127.0.0.1'
  });

  const rows = plugin.buildTrafficDetailItems(target, 'all');
  assert.strictEqual(rows.length, 1);
  assert.deepStrictEqual(rows[0], {
    rootDomain: 'google.com',
    domain: 'video.google.com',
    node: 'HK-Node',
    policyGroup: '谷歌',
    processPath: 'C:\\Program Files\\Browser\\browser.exe',
    processName: 'browser.exe',
    up: 150,
    down: 270,
    connections: 1
  });
});

test('联合明细行应该按 chains 两端提取最终节点和命中策略组', () => {
  const target = plugin.createEmptyStats();

  plugin.updateStats(target, 10, 20, true, {
    ...plugin.attribution.attributeConnection(['TW-Node', 'Auto-Group', '谷歌'], 'www.google.com', '/usr/bin/curl'),
    rule: 'Match',
    tags: [],
    clientIP: '127.0.0.1'
  });

  const rows = plugin.buildTrafficDetailItems(target, 'all');
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].node, 'TW-Node');
  assert.strictEqual(rows[0].policyGroup, '谷歌');
  assert.strictEqual(rows[0].connections, 1);
});

test('联合明细行应该处理单元素 chains 与 DIRECT/REJECT 空策略组', () => {
  const target = plugin.createEmptyStats();

  for (const [chains, down] of [[['DIRECT'], 10], [['REJECT'], 20]]) {
    plugin.updateStats(target, 1, down, true, {
      ...plugin.attribution.attributeConnection(chains, `${chains[0].toLowerCase()}.example.com`, 'system'),
      rule: 'Match',
      tags: [],
      clientIP: '127.0.0.1'
    });
  }

  const rows = plugin.buildTrafficDetailItems(target, 'all').sort((a, b) => a.node.localeCompare(b.node));
  assert.deepStrictEqual(rows.map((row) => row.node), ['DIRECT', 'REJECT']);
  assert.deepStrictEqual(rows.map((row) => row.policyGroup), [null, null]);
  assert.strictEqual(rows[0].connections, 1);
  assert.strictEqual(rows[1].connections, 1);
});

test('联合明细行应该保留 DIRECT/REJECT 的上层命中策略组', () => {
  const target = plugin.createEmptyStats();

  plugin.updateStats(target, 3, 4, true, {
    ...plugin.attribution.attributeConnection(['DIRECT', '国内'], 'direct.example.com', 'system'),
    rule: 'Match',
    tags: [],
    clientIP: '127.0.0.1'
  });

  const rows = plugin.buildTrafficDetailItems(target, 'all');
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].node, 'DIRECT');
  assert.strictEqual(rows[0].policyGroup, '国内');
  assert.deepStrictEqual(plugin.projectTrafficBucket(target.trafficDetails[Object.keys(target.trafficDetails)[0]], 'nonProxy'), {
    up: 3,
    down: 4,
    hits: 1
  });
});

test('联合明细行应该保留非域名目标与空命中策略组的 null 语义', () => {
  const target = plugin.createEmptyStats();

  plugin.updateStats(target, 1, 2, true, {
    node: 'DIRECT',
    policyGroup: null,
    domain: '192.0.2.1',
    rootDomain: null,
    processPath: 'system',
    rule: 'Match',
    tags: [],
    clientIP: '127.0.0.1'
  });

  const rows = plugin.buildTrafficDetailItems(target, 'all');
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].domain, '192.0.2.1');
  assert.strictEqual(rows[0].rootDomain, null);
  assert.strictEqual(rows[0].policyGroup, null);
  assert.notStrictEqual(rows[0].rootDomain, '__NON_DOMAIN_TARGET__');
  assert.notStrictEqual(rows[0].policyGroup, '__NO_POLICY_GROUP__');
});

test('联合明细行应该按完整进程路径聚合而不是进程名', () => {
  const target = plugin.createEmptyStats();
  const baseInfo = {
    node: 'US-Proxy',
    policyGroup: '节点',
    domain: 'api.example.com',
    rootDomain: 'example.com',
    rule: 'Match',
    tags: [],
    clientIP: '127.0.0.1'
  };

  plugin.updateStats(target, 1, 2, true, {
    ...baseInfo,
    processPath: 'C:\\Tools\\curl.exe'
  });
  plugin.updateStats(target, 3, 4, true, {
    ...baseInfo,
    processPath: 'D:\\Tools\\curl.exe'
  });

  const rows = plugin.buildTrafficDetailItems(target, 'all').sort((a, b) => a.processPath.localeCompare(b.processPath));
  assert.strictEqual(rows.length, 2);
  assert.deepStrictEqual(rows.map((row) => row.processName), ['curl.exe', 'curl.exe']);
  assert.deepStrictEqual(rows.map((row) => row.processPath), ['C:\\Tools\\curl.exe', 'D:\\Tools\\curl.exe']);
});

test('联合明细接口应该返回默认每页 50 且按下载降序的分页结构', async () => {
  const monthlyStats = plugin.createMonthlyStats();
  plugin.updateStats(monthlyStats, 1, 20, true, {
    node: 'DIRECT',
    policyGroup: null,
    domain: '192.0.2.1',
    rootDomain: null,
    processPath: 'system',
    rule: 'Match',
    tags: [],
    clientIP: '127.0.0.1'
  });
  plugin.updateStats(monthlyStats, 1, 40, true, {
    node: 'US-Proxy',
    policyGroup: '节点',
    domain: 'api.example.com',
    rootDomain: 'example.com',
    processPath: '/usr/bin/curl',
    rule: 'Match',
    tags: [],
    clientIP: '127.0.0.1'
  });
  global.Plugins.ReadFile = async () => JSON.stringify(monthlyStats);

  await plugin.onReady();

  let response = null;
  await routeHandler(
    { method: 'GET', url: '/v1/stats/traffic-details' },
    { end: (code, headers, body) => { response = { code, headers, body }; } }
  );

  const body = JSON.parse(response.body);
  assert.strictEqual(response.code, 200);
  assert.strictEqual(body.pageNum, 1);
  assert.strictEqual(body.pageSize, 50);
  assert.strictEqual(body.total, 2);
  assert.strictEqual(body.list[0].domain, 'api.example.com');
  assert.strictEqual(body.list[0].down, 40);
  assert.strictEqual(body.list[1].rootDomain, null);
  assert.strictEqual(body.list[1].policyGroup, null);
});

test('概览与联合明细接口应该按相同作用域和日期筛选', async () => {
  const monthlyStats = plugin.createMonthlyStats();
  monthlyStats.daily['12'] = plugin.createEmptyStats();

  plugin.updateStats(monthlyStats, 1, 10, true, {
    node: 'DIRECT',
    policyGroup: null,
    domain: 'direct.example.com',
    rootDomain: 'example.com',
    processPath: 'system',
    rule: 'Match',
    tags: [],
    clientIP: '127.0.0.1'
  });
  plugin.updateStats(monthlyStats, 3, 30, true, {
    node: 'US-Proxy',
    policyGroup: '节点',
    domain: 'proxy.example.com',
    rootDomain: 'example.com',
    processPath: '/usr/bin/curl',
    rule: 'Match',
    tags: [],
    clientIP: '127.0.0.1'
  });
  plugin.updateStats(monthlyStats.daily['12'], 2, 20, true, {
    node: 'US-Proxy',
    policyGroup: '节点',
    domain: 'daily.example.com',
    rootDomain: 'example.com',
    processPath: '/usr/bin/curl',
    rule: 'Match',
    tags: [],
    clientIP: '127.0.0.1'
  });
  global.Plugins.ReadFile = async () => JSON.stringify(monthlyStats);

  await plugin.onReady();

  let overviewResponse = null;
  await routeHandler(
    { method: 'GET', url: '/v1/stats/overview?scope=proxy&day=12' },
    { end: (code, headers, body) => { overviewResponse = { code, headers, body }; } }
  );

  let detailsResponse = null;
  await routeHandler(
    { method: 'GET', url: '/v1/stats/traffic-details?scope=proxy&day=12' },
    { end: (code, headers, body) => { detailsResponse = { code, headers, body }; } }
  );

  const overview = JSON.parse(overviewResponse.body);
  const details = JSON.parse(detailsResponse.body);
  assert.strictEqual(overviewResponse.code, 200);
  assert.deepStrictEqual(overview.month_summary, { up: 2, down: 20, hits: 1 });
  assert.deepStrictEqual(overview.available_days, ['12']);
  assert.strictEqual(detailsResponse.code, 200);
  assert.strictEqual(details.total, 1);
  assert.strictEqual(details.list[0].domain, 'daily.example.com');
  assert.strictEqual(details.list[0].down, overview.month_summary.down);
});

test('联合明细接口按作用域过滤掉当前作用域没有统计值的行', async () => {
  const monthlyStats = plugin.createMonthlyStats();
  plugin.updateStats(monthlyStats, 1, 10, true, {
    node: 'DIRECT',
    policyGroup: null,
    domain: 'direct.example.com',
    rootDomain: 'example.com',
    processPath: 'system',
    rule: 'Match',
    tags: [],
    clientIP: '127.0.0.1'
  });
  plugin.updateStats(monthlyStats, 3, 30, true, {
    node: 'US-Proxy',
    policyGroup: '节点',
    domain: 'proxy.example.com',
    rootDomain: 'example.com',
    processPath: '/usr/bin/curl',
    rule: 'Match',
    tags: [],
    clientIP: '127.0.0.1'
  });
  global.Plugins.ReadFile = async () => JSON.stringify(monthlyStats);

  await plugin.onReady();

  let proxyResponse = null;
  await routeHandler(
    { method: 'GET', url: '/v1/stats/traffic-details?scope=proxy' },
    { end: (code, headers, body) => { proxyResponse = { code, headers, body }; } }
  );
  let nonProxyResponse = null;
  await routeHandler(
    { method: 'GET', url: '/v1/stats/traffic-details?scope=nonProxy' },
    { end: (code, headers, body) => { nonProxyResponse = { code, headers, body }; } }
  );

  const proxyBody = JSON.parse(proxyResponse.body);
  const nonProxyBody = JSON.parse(nonProxyResponse.body);
  assert.strictEqual(proxyBody.total, 1);
  assert.deepStrictEqual(proxyBody.list.map((row) => row.domain), ['proxy.example.com']);
  assert.strictEqual(nonProxyBody.total, 1);
  assert.deepStrictEqual(nonProxyBody.list.map((row) => row.domain), ['direct.example.com']);
});

test('联合明细接口支持排序、分页和跨分页返回契约', async () => {
  const monthlyStats = plugin.createMonthlyStats();
  for (let i = 1; i <= 12; i++) {
      plugin.updateStats(monthlyStats, i, 120 - i, true, {
        node: 'US-Proxy',
        policyGroup: '节点',
        domain: `row-${String(i).padStart(2, '0')}.example.com`,
        rootDomain: 'example.com',
        processPath: '/usr/bin/curl',
        rule: 'Match',
        tags: [],
        clientIP: '127.0.0.1'
    });
  }
  global.Plugins.ReadFile = async () => JSON.stringify(monthlyStats);

  await plugin.onReady();

  let response = null;
  await routeHandler(
    { method: 'GET', url: '/v1/stats/traffic-details?sort=up&order=asc&pageSize=10&pageNum=2' },
    { end: (code, headers, body) => { response = { code, headers, body }; } }
  );

  const body = JSON.parse(response.body);
  assert.strictEqual(response.code, 200);
  assert.strictEqual(body.pageNum, 2);
  assert.strictEqual(body.pageSize, 10);
  assert.strictEqual(body.total, 12);
  assert.strictEqual(body.list.length, 2);
  assert.deepStrictEqual(body.list.map((row) => row.domain), ['row-11.example.com', 'row-12.example.com']);
});

test('联合明细接口对排序字段、分页大小和页码使用稳定默认值', async () => {
  const monthlyStats = plugin.createMonthlyStats();
  for (let i = 1; i <= 3; i++) {
      plugin.updateStats(monthlyStats, i, i * 10, true, {
        node: 'US-Proxy',
        policyGroup: '节点',
        domain: `default-${i}.example.com`,
        rootDomain: 'example.com',
        processPath: '/usr/bin/curl',
        rule: 'Match',
        tags: [],
        clientIP: '127.0.0.1'
    });
  }
  global.Plugins.ReadFile = async () => JSON.stringify(monthlyStats);

  await plugin.onReady();

  let response = null;
  await routeHandler(
    { method: 'GET', url: '/v1/stats/traffic-details?sort=name&order=sideways&pageSize=2&pageNum=bad' },
    { end: (code, headers, body) => { response = { code, headers, body }; } }
  );

  const body = JSON.parse(response.body);
  assert.strictEqual(response.code, 200);
  assert.strictEqual(body.pageNum, 1);
  assert.strictEqual(body.pageSize, 50);
  assert.strictEqual(body.total, 3);
  assert.deepStrictEqual(body.list.map((row) => row.domain), ['default-3.example.com', 'default-2.example.com', 'default-1.example.com']);
});

test('联合明细接口支持按连接数排序', async () => {
  const monthlyStats = plugin.createMonthlyStats();
  const rows = [
    { domain: 'one.example.com', hits: 1 },
    { domain: 'three.example.com', hits: 3 },
    { domain: 'two.example.com', hits: 2 }
  ];

  for (const row of rows) {
    for (let i = 0; i < row.hits; i++) {
      plugin.updateStats(monthlyStats, 1, 10, true, {
        node: 'US-Proxy',
        policyGroup: '节点',
        domain: row.domain,
        rootDomain: 'example.com',
        processPath: '/usr/bin/curl',
        rule: 'Match',
        tags: [],
        clientIP: '127.0.0.1'
      });
    }
  }
  global.Plugins.ReadFile = async () => JSON.stringify(monthlyStats);

  await plugin.onReady();

  let response = null;
  await routeHandler(
    { method: 'GET', url: '/v1/stats/traffic-details?sort=connections&order=desc' },
    { end: (code, headers, body) => { response = { code, headers, body }; } }
  );

  const body = JSON.parse(response.body);
  assert.strictEqual(response.code, 200);
  assert.deepStrictEqual(body.list.map((row) => row.domain), ['three.example.com', 'two.example.com', 'one.example.com']);
  assert.deepStrictEqual(body.list.map((row) => row.connections), [3, 2, 1]);
});

test('联合明细接口支持关键词搜索并忽略展示占位文案', async () => {
  const monthlyStats = plugin.createMonthlyStats();
  plugin.updateStats(monthlyStats, 2, 20, true, {
    node: 'DIRECT',
    policyGroup: null,
    domain: 'direct.example.com',
    rootDomain: 'example.com',
    processPath: '/usr/local/bin/system-proxy',
    rule: 'Match',
    tags: [],
    clientIP: '127.0.0.1'
  });
  plugin.updateStats(monthlyStats, 1, 10, true, {
    node: 'DIRECT',
    policyGroup: null,
    domain: '192.0.2.1',
    rootDomain: null,
    processPath: '/usr/local/bin/ip-helper',
    rule: 'Match',
    tags: [],
    clientIP: '127.0.0.1'
  });
  plugin.updateStats(monthlyStats, 3, 30, true, {
    node: 'US-Proxy',
    policyGroup: '节点',
    domain: 'proxy.example.com',
    rootDomain: 'example.com',
    processPath: '/usr/bin/curl',
    rule: 'Match',
    tags: [],
    clientIP: '127.0.0.1'
  });
  global.Plugins.ReadFile = async () => JSON.stringify(monthlyStats);

  await plugin.onReady();

  let response = null;
  await routeHandler(
    { method: 'GET', url: '/v1/stats/traffic-details?keyword=system-proxy' },
    { end: (code, headers, body) => { response = { code, headers, body }; } }
  );

  const body = JSON.parse(response.body);
  assert.strictEqual(response.code, 200);
  assert.strictEqual(body.total, 1);
  assert.deepStrictEqual(body.list.map((row) => row.domain), ['direct.example.com']);
  assert.deepStrictEqual(body.list.map((row) => row.policyGroup), [null]);

  let placeholderResponse = null;
  await routeHandler(
    { method: 'GET', url: '/v1/stats/traffic-details?keyword=%E6%9C%AA%E5%91%BD%E4%B8%AD%E7%AD%96%E7%95%A5%E7%BB%84' },
    { end: (code, headers, body) => { placeholderResponse = { code, headers, body }; } }
  );

  const placeholderBody = JSON.parse(placeholderResponse.body);
  assert.strictEqual(placeholderResponse.code, 200);
  assert.strictEqual(placeholderBody.total, 0);

  let nonDomainPlaceholderResponse = null;
  await routeHandler(
    { method: 'GET', url: '/v1/stats/traffic-details?keyword=%E9%9D%9E%E5%9F%9F%E5%90%8D%E7%9B%AE%E6%A0%87' },
    { end: (code, headers, body) => { nonDomainPlaceholderResponse = { code, headers, body }; } }
  );

  const nonDomainPlaceholderBody = JSON.parse(nonDomainPlaceholderResponse.body);
  assert.strictEqual(nonDomainPlaceholderResponse.code, 200);
  assert.strictEqual(nonDomainPlaceholderBody.total, 0);

  let emptyKeywordResponse = null;
  await routeHandler(
    { method: 'GET', url: '/v1/stats/traffic-details?keyword=' },
    { end: (code, headers, body) => { emptyKeywordResponse = { code, headers, body }; } }
  );

  const emptyKeywordBody = JSON.parse(emptyKeywordResponse.body);
  assert.strictEqual(emptyKeywordBody.total, 3);
});

test('概览与联合明细接口应该按指定月份读取历史月数据', async () => {
  const currentStats = plugin.createMonthlyStats();
  const archivedStats = plugin.createMonthlyStats();
  archivedStats.daily['3'] = plugin.createEmptyStats();
  plugin.updateStats(archivedStats.daily['3'], 4, 40, true, {
    node: 'HK-Proxy',
    policyGroup: '节点',
    domain: 'archive.example.com',
    rootDomain: 'example.com',
    processPath: '/usr/bin/curl',
    rule: 'Match',
    tags: [],
    clientIP: '127.0.0.1'
  });
  global.Plugins.ReadFile = async (path) => {
    if (path.includes('2026-04-v2.json')) return JSON.stringify(archivedStats);
    return JSON.stringify(currentStats);
  };

  await plugin.onReady();

  let overviewResponse = null;
  await routeHandler(
    { method: 'GET', url: '/v1/stats/overview?month=2026-04&day=3&scope=proxy' },
    { end: (code, headers, body) => { overviewResponse = { code, headers, body }; } }
  );
  let detailsResponse = null;
  await routeHandler(
    { method: 'GET', url: '/v1/stats/traffic-details?month=2026-04&day=3&scope=proxy' },
    { end: (code, headers, body) => { detailsResponse = { code, headers, body }; } }
  );

  const overview = JSON.parse(overviewResponse.body);
  const details = JSON.parse(detailsResponse.body);
  assert.strictEqual(overview.current_month, '2026-04');
  assert.deepStrictEqual(overview.available_days, ['3']);
  assert.deepStrictEqual(overview.month_summary, { up: 4, down: 40, hits: 1 });
  assert.strictEqual(details.total, 1);
  assert.strictEqual(details.list[0].domain, 'archive.example.com');
});

test('目标月份或日期无数据时接口应该返回稳定空结果', async () => {
  const monthlyStats = plugin.createMonthlyStats();
  global.Plugins.ReadFile = async (path) => {
    if (path.includes('2026-04-v2.json')) throw new Error('not found');
    return JSON.stringify(monthlyStats);
  };

  await plugin.onReady();

  let overviewResponse = null;
  await routeHandler(
    { method: 'GET', url: '/v1/stats/overview?month=2026-04&day=3&scope=proxy' },
    { end: (code, headers, body) => { overviewResponse = { code, headers, body }; } }
  );
  let detailsResponse = null;
  await routeHandler(
    { method: 'GET', url: '/v1/stats/traffic-details?month=2026-04&day=3&scope=proxy' },
    { end: (code, headers, body) => { detailsResponse = { code, headers, body }; } }
  );

  const overview = JSON.parse(overviewResponse.body);
  const details = JSON.parse(detailsResponse.body);
  assert.deepStrictEqual(overview.month_summary, { up: 0, down: 0, hits: 0 });
  assert.deepStrictEqual(overview.available_days, []);
  assert.deepStrictEqual(details, { pageNum: 1, pageSize: 50, total: 0, list: [] });
});
