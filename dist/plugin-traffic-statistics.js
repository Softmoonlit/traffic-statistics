const PATH = 'data/third/traffic-statistics'
const TAGS_FILE = PATH + '/tags.json'
const DataVersion = '-v2'

window[Plugin.id] = window[Plugin.id] || {
  state: {
    currentMonth: '',
    data: null,
    tagsConfig: {},
    lastConnections: {},
    unregs: [],
    isDirty: false,
    isSaving: false
  }
}

const store = window[Plugin.id].state

const NON_DOMAIN_TARGET = '__NON_DOMAIN_TARGET__'
const NO_POLICY_GROUP = '__NO_POLICY_GROUP__'
const TRAFFIC_DETAIL_PAGE_SIZES = new Set([10, 20, 50, 100])
const TRAFFIC_DETAIL_SORT_FIELDS = new Set(['up', 'down', 'connections'])

const createTrafficBucket = () => ({ up: 0, down: 0, hits: 0 })
const createScopedBucket = () => ({ proxy: createTrafficBucket(), nonProxy: createTrafficBucket() })
const createRankBucket = (hasHits = true) => (hasHits ? createScopedBucket() : { proxy: { up: 0, down: 0 }, nonProxy: { up: 0, down: 0 } })

const createEmptyStats = () => ({
  summary: createScopedBucket(),
  trafficDetails: {}
})

const createMonthlyStats = () => ({ ...createEmptyStats(), daily: {} })

const getRootDomain = (host) => {
  if (!host) return host

  let hostname = host.split(':')[0].replace(/[\[\]]/g, '')
  hostname = hostname.replace(/\.$/, '')
  if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname) || !hostname.includes('.')) {
    return hostname
  }

  const parts = hostname.split('.')
  if (parts.length <= 2) return hostname

  const secondToLast = parts[parts.length - 2].toLowerCase()
  const last = parts[parts.length - 1].toLowerCase()

  const commonSecondLevel = ['com', 'co', 'net', 'org', 'gov', 'edu', 'ac']
  if (last.length === 2 && commonSecondLevel.includes(secondToLast)) {
    return parts.slice(-3).join('.')
  }

  return parts.slice(-2).join('.')
}

const isDomainTarget = (target) => {
  if (!target) return false
  const hostname = target.split(':')[0].replace(/[\[\]]/g, '').replace(/\.$/, '')
  if (!hostname.includes('.')) return false
  if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return false
  if (/^[a-f0-9:]+$/i.test(hostname) && hostname.includes(':')) return false
  return /[a-z]/i.test(hostname)
}

const getTrafficDetailRoot = (domain) => (isDomainTarget(domain) ? getRootDomain(domain) : NON_DOMAIN_TARGET)

const getProcessName = (processPath = 'system') => {
  const parts = String(processPath || 'system').split(/[\\/]/)
  return parts[parts.length - 1] || processPath || 'system'
}

const getChainAttribution = (chains = []) => {
  const validChains = Array.isArray(chains) ? chains.filter(Boolean) : []
  return {
    node: validChains.length > 0 ? validChains[0] : 'DIRECT',
    policyGroup: validChains.length > 1 ? validChains[validChains.length - 1] : NO_POLICY_GROUP
  }
}

const isNonProxyNodeName = (name) => {
  return name === 'DIRECT' || name === 'REJECT'
}

const _SENTINEL_NON_DOMAIN = '__NON_DOMAIN_TARGET__'
const _SENTINEL_NO_POLICY = '__NO_POLICY_GROUP__'

const attribution = {
  attributeConnection(chains, host, processPath) {
    const validChains = Array.isArray(chains) ? chains.filter(Boolean) : []
    const node = validChains.length > 0 ? validChains[0] : 'DIRECT'
    const policyGroup = validChains.length > 1 ? validChains[validChains.length - 1] : null
    const domain = host || 'unknown'
    const rootDomain = attribution.getRootDomain(domain)
    const isDomain = isDomainTarget(domain)
    return {
      rootDomain: isDomain ? rootDomain : null,
      domain,
      node,
      policyGroup,
      processPath: processPath || 'system'
    }
  },

  getRootDomain(host) {
    return getRootDomain(host)
  },

  attributionToKey(record) {
    return JSON.stringify([
      record.rootDomain === null ? _SENTINEL_NON_DOMAIN : record.rootDomain,
      record.domain,
      record.node || 'DIRECT',
      record.policyGroup === null ? _SENTINEL_NO_POLICY : record.policyGroup,
      record.processPath || 'system'
    ])
  },

  keyToAttribution(key) {
    try {
      const [rootDomainRaw, domain, node, policyGroupRaw, processPath] = JSON.parse(key)
      return {
        rootDomain: rootDomainRaw === _SENTINEL_NON_DOMAIN ? null : rootDomainRaw,
        domain,
        node: node || 'DIRECT',
        policyGroup: policyGroupRaw === _SENTINEL_NO_POLICY ? null : policyGroupRaw,
        processPath: processPath || 'system'
      }
    } catch (e) {
      return null
    }
  },

  isNonProxyNodeName(name) {
    return isNonProxyNodeName(name)
  }
}

const cleanMonthFilename = (filename) => {
  const match = filename.match(/^(\d{4}-\d{2})-v2\.json$/)
  return match ? match[1] : null
}

const getBucketScope = (node) => (isNonProxyNodeName(node) ? 'nonProxy' : 'proxy')

const ensureTrafficBucket = (container, scope, hasHits = true) => {
  if (!container[scope]) {
    container[scope] = hasHits ? createTrafficBucket() : { up: 0, down: 0 }
  }
  return container[scope]
}

const ensureScopedBucket = (map, key, hasHits = true) => {
  if (!map[key]) {
    map[key] = createRankBucket(hasHits)
  }
  return map[key]
}

const ensureTrafficDetailBucket = (target, record) => {
  if (!target.trafficDetails) target.trafficDetails = {}
  const key = attribution.attributionToKey(record)
  if (!target.trafficDetails[key]) {
    target.trafficDetails[key] = createScopedBucket()
  }
  return target.trafficDetails[key]
}

const addTraffic = (bucket, diffUp, diffDown, isNew, hasHits = true) => {
  bucket.up += diffUp
  bucket.down += diffDown
  if (hasHits && isNew) bucket.hits += 1
}

const projectTrafficBucket = (value, scope = 'all') => {
  if (!value) return { up: 0, down: 0, hits: 0 }
  const proxy = value.proxy || createTrafficBucket()
  const nonProxy = value.nonProxy || createTrafficBucket()

  if (scope === 'proxy') {
    return {
      up: proxy.up || 0,
      down: proxy.down || 0,
      hits: proxy.hits || 0
    }
  }

  if (scope === 'nonProxy') {
    return {
      up: nonProxy.up || 0,
      down: nonProxy.down || 0,
      hits: nonProxy.hits || 0
    }
  }

  return {
    up: (proxy.up || 0) + (nonProxy.up || 0),
    down: (proxy.down || 0) + (nonProxy.down || 0),
    hits: (proxy.hits || 0) + (nonProxy.hits || 0)
  }
}

const projectRankValue = (value, scope = 'all') => {
  if (typeof value === 'number') return { count: value }
  if (value && typeof value === 'object' && 'proxy' in value && 'nonProxy' in value) {
    return projectTrafficBucket(value, scope)
  }
  if (value && typeof value === 'object' && 'hits' in value) {
    return { ...value }
  }
  return value || {}
}

const loadMonthData = async (month) => {
  const content = await Plugins.ReadFile(`${PATH}/${month}${DataVersion}.json`)
  return JSON.parse(content)
}

const initMonthlyData = async () => {
  const month = Plugins.formatDate(Date.now(), 'YYYY-MM')
  const content = await Plugins.ReadFile(`${PATH}/${month}${DataVersion}.json`).catch(() => JSON.stringify(createMonthlyStats()))
  store.data = JSON.parse(content)
  if (!store.data.daily) store.data.daily = {}
  store.currentMonth = month
}

const saveMonthlyData = async () => {
  if (!store.currentMonth || !store.data || store.isSaving || !store.isDirty) return
  
  store.isSaving = true
  store.isDirty = false
  
  try {
    const path = `${PATH}/${store.currentMonth}${DataVersion}.json`
    await Plugins.WriteFile(path, JSON.stringify(store.data))
  } catch (err) {
    store.isDirty = true
    console.error(`[${Plugin.name}] Save failed`, err)
  } finally {
    store.isSaving = false
  }
}

const updateStats = (target, diffUp, diffDown, isNew, info) => {
  if (!target) return
  const { node } = info
  const normalizedNode = node || 'DIRECT'
  const bucketScope = getBucketScope(normalizedNode)
  const record = { ...info, node: normalizedNode }

  addTraffic(ensureTrafficBucket(target.summary, bucketScope, true), diffUp, diffDown, isNew, true)

  addTraffic(ensureTrafficBucket(ensureTrafficDetailBucket(target, record), bucketScope, true), diffUp, diffDown, isNew, true)
  
  store.isDirty = true
}

const handleConnections = async (data) => {
  const connections = data.connections || []
  const now = new Date()
  const month = Plugins.formatDate(now.getTime(), 'YYYY-MM')

  if (month !== store.currentMonth) {
    await saveMonthlyData()
    await initMonthlyData()
  }

  const day = now.getDate().toString()
  const currentIDs = new Set()

  if (!store.data.daily[day]) store.data.daily[day] = createEmptyStats()
  const dayData = store.data.daily[day]

  for (const conn of connections) {
    const { id, download, upload, chains, metadata, rule } = conn
    currentIDs.add(id)
    const prev = store.lastConnections[id] || { download: 0, upload: 0 }
    const diffDown = download - prev.download
    const diffUp = upload - prev.upload

    if (diffDown > 0 || diffUp > 0) {
      let clientIP = metadata.sourceIP || 'unknown'
      if (clientIP.startsWith('fdfe') || clientIP.startsWith('172.18.')) {
        clientIP = '127.0.0.1'
      }

      const host = metadata.host || metadata.destinationIP || 'unknown'
      const record = attribution.attributeConnection(chains, host, metadata.processPath)
      const info = {
        ...record,
        rule: rule || 'Match',
        tags: store.tagsConfig[record.rootDomain] || store.tagsConfig[record.domain] || [],
        clientIP
      }
      const isNew = prev.download === 0
      updateStats(store.data, diffUp, diffDown, isNew, info)
      updateStats(dayData, diffUp, diffDown, isNew, info)
    }
    store.lastConnections[id] = { download, upload }
  }
  for (const id in store.lastConnections) {
    if (!currentIDs.has(id)) delete store.lastConnections[id]
  }
}

const handleLogs = async (data) => {
  // 按照 CONTEXT.md，不再在后端追踪 DNS 与 log levels，单维统计已被移除
}

const Start = async (params = Plugin) => {
  console.log(`[${Plugin.name}] Start()`)
  const router = new Router()
  registerStatsApi(router)
  registerTagsApi(router)
  registerUIApi(router)
  router.get('/v1/docs/json', {}, (req, res) =>
    res.json(
      200,
      router.routes.map((r) => ({ method: r.method, path: r.path, metadata: r.metadata }))
    )
  )
  await Plugins.StartServer(params.ApiAddress, Plugin.id, async (req, res) => router.match(req, res))
  registerHandler()

  // 定时自动保存数据，每 5 分钟保存一次
  const timer = setInterval(() => {
    saveMonthlyData().catch(err => console.error(`[${Plugin.name}] Auto save error:`, err))
  }, 5 * 60 * 1000)
  store.unregs.push(() => clearInterval(timer))

  return 1
}

const Stop = async () => {
  console.log(`[${Plugin.name}] Stop()`)
  await saveMonthlyData()
  await Plugins.StopServer(Plugin.id)
  unRegisterHandler()
  return 2
}

const registerHandler = () => {
  const kernel = Plugins.useKernelApiStore()
  store.unregs.push(kernel.onConnections(handleConnections))
  store.unregs.push(kernel.onLogs(handleLogs))
  store.unregs.push(kernel.onTraffic((data) => {}))
  store.unregs.push(kernel.onMemory((data) => {}))
}

const unRegisterHandler = () => {
  store.unregs.forEach((u) => u?.())
  store.unregs = []
}

const onBeforeCoreStart = async (config, profile) => {
  if (Plugins.APP_TITLE.includes('SingBox')) {
    config.log.level = 'debug'
  }
  return config
}

const onReady = async () => {
  await initMonthlyData()
  await Stop().catch((err) => {
    console.log(`[${Plugin.name}] onReady: Stop()`, err)
  })
  await Start().catch((err) => {
    console.log(`[${Plugin.name}] onReady: Start()`, err)
  })
  return 1
}

const onShutdown = async () => {
  await Stop().catch((err) => {
    console.log(`[${Plugin.name}] onShutdown: Stop()`, err)
  })
  return 2
}

const onReload = async () => {
  await saveMonthlyData()
}

const onRun = async () => {
  let baseUrl = Plugin.ApiAddress
  if (!baseUrl.startsWith('http://') && !baseUrl.startsWith('https://')) {
    baseUrl = 'http://' + baseUrl
  }

  try {
    await Plugins.OpenURI(`${baseUrl}/v1/ui`)
  } catch (e) {
    Plugins.message.error('打开 UI 失败: ' + e.message)
  }
}

const Utils = {
  paginate(data, pageNum, pageSize) {
    if (!Array.isArray(data)) {
      throw new Error('data must be an array')
    }

    pageNum = Math.max(1, Number(pageNum))
    pageSize = Math.max(1, Number(pageSize))

    const total = data.length
    const startIndex = (pageNum - 1) * pageSize
    const endIndex = startIndex + pageSize

    return {
      pageNum,
      pageSize,
      total,
      list: data.slice(startIndex, endIndex)
    }
  },
  sortByField(arr, field, order = 'desc') {
    return arr.sort((a, b) => {
      const valA = a[field]
      const valB = b[field]

      if (valA == null && valB == null) return 0
      if (valA == null) return 1
      if (valB == null) return -1

      if (typeof valA === 'number' && typeof valB === 'number') {
        return order === 'desc' ? valB - valA : valA - valB
      }

      return order === 'desc' ? String(valB).localeCompare(String(valA)) : String(valA).localeCompare(String(valB))
    })
  },
  paginateAndSort(list, query) {
    const { sort, pageNum = 1, pageSize = 10, order } = query
    sort && Utils.sortByField(list, sort, order)
    return Utils.paginate(list, pageNum, pageSize)
  },
  empty(query) {
    return {
      pageNum: Number(query.pageNum || 1),
      pageSize: Number(query.pageSize || 10),
      total: 0,
      list: []
    }
  },
  async getTargetData(query) {
    const targetMonthData = await Utils.getTargetMonthData(query)
    if (!targetMonthData) return null
    const target = query.day ? targetMonthData.daily?.[query.day] : targetMonthData
    return target || null
  },
  async getTargetMonthData(query) {
    const { month, day } = query
    let targetMonthData = store.data
    if (month && month !== store.currentMonth) {
      try {
        targetMonthData = await loadMonthData(month)
      } catch (e) {
        return null
      }
    }
    return targetMonthData || null
  },
  getAvailableDays(monthData) {
    return Object.keys(monthData?.daily || {}).sort((a, b) => Number(a) - Number(b))
  },
  getScope(query) {
    return query.scope === 'proxy' || query.scope === 'nonProxy' ? query.scope : 'all'
  },
  getTrafficDetailPageSize(query) {
    const pageSize = Number(query.pageSize || 50)
    return TRAFFIC_DETAIL_PAGE_SIZES.has(pageSize) ? pageSize : 50
  },
  getTrafficDetailPageNum(query) {
    const pageNum = Number(query.pageNum || 1)
    return Number.isInteger(pageNum) && pageNum > 0 ? pageNum : 1
  },
  getTrafficDetailSort(query) {
    return TRAFFIC_DETAIL_SORT_FIELDS.has(query.sort) ? query.sort : 'down'
  },
  getOrder(query) {
    return query.order === 'asc' ? 'asc' : 'desc'
  }
}

const trafficDetailMatchesKeyword = (row, keyword) => {
  const normalizedKeyword = String(keyword || '').trim().toLowerCase()
  if (!normalizedKeyword) return true

  return [
    row.rootDomain,
    row.domain,
    row.node,
    row.policyGroup,
    row.processName,
    row.processPath
  ].some((value) => String(value || '').toLowerCase().includes(normalizedKeyword))
}

const buildTrafficDetailItems = (target, scope = 'all') => {
  return Object.entries(target?.trafficDetails || {})
    .map(([key, value]) => {
      const decoded = attribution.keyToAttribution(key)
      if (!decoded) return null
      const projected = projectTrafficBucket(value, scope)
      if (projected.up <= 0 && projected.down <= 0 && projected.hits <= 0) return null
      return {
        ...decoded,
        processName: getProcessName(decoded.processPath),
        up: projected.up,
        down: projected.down,
        connections: projected.hits
      }
    })
    .filter(Boolean)
}

function registerStatsApi(router) {
  router.get(
    '/v1/stats/overview',
    {
      description: {
        zh: '统计概览'
      }
    },
    async (req, res) => {
      const targetMonthData = await Utils.getTargetMonthData(req.query)
      const target = req.query.day ? targetMonthData?.daily?.[req.query.day] : targetMonthData
      const scope = Utils.getScope(req.query)
      res.json(200, {
        month_summary: projectTrafficBucket(target?.summary, scope),
        current_month: req.query.month || store.currentMonth,
        available_days: Utils.getAvailableDays(targetMonthData)
      })
    }
  )

  router.get(
    '/v1/stats/traffic-details',
    {
      description: {
        zh: '联合流量统计明细'
      }
    },
    async (req, res) => {
      const target = await Utils.getTargetData(req.query)
      if (!target) {
        return res.json(200, { pageNum: Utils.getTrafficDetailPageNum(req.query), pageSize: Utils.getTrafficDetailPageSize(req.query), total: 0, list: [] })
      }

      const pageNum = Utils.getTrafficDetailPageNum(req.query)
      const pageSize = Utils.getTrafficDetailPageSize(req.query)
      const sort = Utils.getTrafficDetailSort(req.query)
      const order = Utils.getOrder(req.query)
      const list = buildTrafficDetailItems(target, Utils.getScope(req.query))
        .filter((row) => trafficDetailMatchesKeyword(row, req.query.keyword))
      Utils.sortByField(list, sort, order)
      res.json(200, Utils.paginate(list, pageNum, pageSize))
    }
  )

  router.get('/v1/stats/history/months', {}, async (req, res) => {
    try {
      const files = await Plugins.ReadDir(PATH)
      const months = files
        .map((f) => cleanMonthFilename(f.name))
        .filter(Boolean)
        .filter((month, index, arr) => arr.indexOf(month) === index)
        .sort((a, b) => b.localeCompare(a))
      res.json(200, months)
    } catch (e) {
      res.json(200, [])
    }
  })
}

function registerTagsApi(router) {
  router.get('/v1/tags', {}, (req, res) => res.json(200, store.tagsConfig))
  router.post('/v1/tags', {}, async (req, res) => {
    store.tagsConfig = Plugins.deepAssign(store.tagsConfig, req.body)
    await Plugins.WriteFile(TAGS_FILE, JSON.stringify(store.tagsConfig))
    res.json(200, 'OK')
  })
}

function registerUIApi(router) {
  router.get('/v1/ui', {}, async (req, res) => {
    try {
      const content = await Plugins.ReadFile('standalone/index.html')
      if (content) {
        return res.end(200, { 'Content-Type': 'text/html; charset=utf-8' }, content)
      }
    } catch (e) {}

    res.end(200, { 'Content-Type': 'text/html; charset=utf-8' }, getEmbeddedUI())
  })
}

// 内置 UI（由构建脚本自动生成，请勿手动修改）
const getEmbeddedUI = () => {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>流量统计</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <script src="https://unpkg.com/vue@3/dist/vue.global.prod.js"></script>
  <style>
    [v-cloak] { display: none; }
    ::-webkit-scrollbar { width: 6px; height: 6px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb { background: #4b5563; border-radius: 3px; }
    ::-webkit-scrollbar-thumb:hover { background: #6b7280; }
  </style>
</head>
<body class="bg-gray-900 text-gray-100 min-h-screen">
  <div id="app" v-cloak>
    <!-- 顶部导航 -->
    <header class="bg-gray-800 border-b border-gray-700 sticky top-0 z-50">
      <div class="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between">
        <h1 class="text-xl font-bold">流量统计</h1>
        <div class="flex items-center gap-4">
          <!-- 月份选择 -->
          <select v-model="selectedMonth" class="bg-gray-700 border border-gray-600 rounded px-3 py-1.5 text-sm">
            <option value="">当前月份</option>
            <option v-for="m in historyMonths" :key="m" :value="m">{{ m }}</option>
          </select>
          <select v-model="selectedDay" class="bg-gray-700 border border-gray-600 rounded px-3 py-1.5 text-sm">
            <option value="">全部日期</option>
            <option v-for="d in dayOptions" :key="d" :value="d">{{ d }}日</option>
          </select>
          <div class="inline-flex rounded-lg overflow-hidden border border-gray-600 text-sm">
            <button v-for="scope in scopeOptions" :key="scope.value" @click="setScope(scope.value)"
              :class="currentScope === scope.value ? 'bg-blue-600 text-white' : 'bg-gray-700 text-gray-300 hover:bg-gray-600'"
              class="px-3 py-1.5 transition-colors">
              {{ scope.label }}
            </button>
          </div>
        </div>
      </div>
    </header>

    <!-- 主内容区 -->
    <main class="max-w-7xl mx-auto px-4 py-6 space-y-6">
      <section class="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div class="bg-gray-800 rounded-lg p-4 border border-gray-700">
          <div class="text-gray-400 text-sm">总上传</div>
          <div class="text-2xl font-bold text-blue-400">{{ formatBytes(overview?.month_summary?.up || 0) }}</div>
        </div>
        <div class="bg-gray-800 rounded-lg p-4 border border-gray-700">
          <div class="text-gray-400 text-sm">总下载</div>
          <div class="text-2xl font-bold text-green-400">{{ formatBytes(overview?.month_summary?.down || 0) }}</div>
        </div>
        <div class="bg-gray-800 rounded-lg p-4 border border-gray-700">
          <div class="text-gray-400 text-sm">当前视图</div>
          <div class="text-2xl font-bold text-purple-400">{{ scopeLabel }}</div>
        </div>
        <div class="bg-gray-800 rounded-lg p-4 border border-gray-700">
          <div class="text-gray-400 text-sm">统计月份</div>
          <div class="text-2xl font-bold">{{ currentMonth || '-' }}</div>
        </div>
      </section>

      <section class="bg-gray-800 rounded-lg border border-gray-700 overflow-hidden">
        <div class="px-4 py-3 border-b border-gray-700 flex flex-wrap items-center justify-between gap-4">
          <h2 class="font-semibold flex items-center gap-2">
            <span>流量统计明细</span>
            <span v-if="trafficDetails.data" class="text-sm text-gray-400">({{ trafficDetails.data.total }} 条记录)</span>
          </h2>
          <div class="flex flex-wrap items-center gap-3">
            <div>
              <div class="relative">
                <button @click="submitTrafficDetailsSearch" :disabled="trafficDetails.loading"
                  class="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-blue-400 disabled:opacity-50"
                  aria-label="搜索">
                  <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-4.35-4.35m1.35-5.65a7 7 0 11-14 0 7 7 0 0114 0z"></path>
                  </svg>
                </button>
                <input v-model="trafficDetailsSearchDraft" @keydown.enter="submitTrafficDetailsSearch" placeholder="输入关键词搜索"
                  class="w-56 bg-gray-900 border border-gray-700 rounded pl-8 pr-3 py-1.5 text-sm text-gray-200 focus:outline-none focus:border-blue-500">
              </div>
              <div v-if="trafficDetailsSearchChanged" class="text-xs text-amber-400 mt-1">
                搜索词有变更，按回车或点击图标搜索
              </div>
            </div>
            <label class="text-sm text-gray-400 flex items-center gap-2">
              <span>每页</span>
              <select :value="trafficDetails.query.pageSize" @change="setTrafficDetailsPageSize(Number(\$event.target.value))"
                class="bg-gray-900 border border-gray-700 rounded px-2 py-1.5 text-gray-200 focus:outline-none focus:border-blue-500">
                <option v-for="size in trafficDetailPageSizes" :key="size" :value="size">{{ size }}</option>
              </select>
            </label>
            <button @click="refreshAll" :disabled="loading"
              class="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-3 py-1.5 rounded text-sm flex items-center gap-1">
              <svg class="w-4 h-4" :class="{'animate-spin': loading}" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"></path>
              </svg>
              刷新
            </button>
          </div>
        </div>
        <div class="p-4">
          <div v-if="trafficDetails.loading" class="flex items-center justify-center py-8">
            <svg class="animate-spin w-8 h-8 text-gray-400" fill="none" viewBox="0 0 24 24">
              <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
              <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
            </svg>
          </div>
          <div v-else-if="!trafficDetails.data?.list?.length" class="text-center text-gray-500 py-8">
            当前筛选条件下没有匹配结果
          </div>
          <template v-else>
            <div class="overflow-x-auto">
              <table class="w-full text-sm">
                <thead>
                  <tr class="border-b border-gray-700">
                    <th class="text-left py-2 px-3">序号</th>
                    <th class="text-left py-2 px-3">根域名</th>
                    <th class="text-left py-2 px-3">域名</th>
                    <th class="text-left py-2 px-3">节点</th>
                    <th class="text-left py-2 px-3">策略组</th>
                    <th class="text-left py-2 px-3">进程</th>
                    <th class="text-right py-2 px-3 cursor-pointer hover:text-blue-400" @click="setTrafficDetailsSort('up')">
                      上传 {{ trafficDetails.query.sort === 'up' ? (trafficDetails.query.order === 'desc' ? '↓' : '↑') : '' }}
                    </th>
                    <th class="text-right py-2 px-3 cursor-pointer hover:text-blue-400" @click="setTrafficDetailsSort('down')">
                      下载 {{ trafficDetails.query.sort === 'down' ? (trafficDetails.query.order === 'desc' ? '↓' : '↑') : '' }}
                    </th>
                    <th class="text-right py-2 px-3 cursor-pointer hover:text-blue-400" @click="setTrafficDetailsSort('connections')">
                      连接数 {{ trafficDetails.query.sort === 'connections' ? (trafficDetails.query.order === 'desc' ? '↓' : '↑') : '' }}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(item, index) in trafficDetails.data.list" :key="\`\${item.rootDomain}|\${item.domain}|\${item.node}|\${item.policyGroup}|\${item.processPath}\`"
                    class="border-b border-gray-700/50 hover:bg-gray-700/30">
                    <td class="py-2 px-3 text-gray-400">{{ (trafficDetails.query.pageNum - 1) * trafficDetails.query.pageSize + index + 1 }}</td>
                    <td class="py-2 px-3 truncate max-w-[10rem]" :title="item.rootDomain === '非域名目标' ? '' : item.rootDomain">{{ item.rootDomain === '非域名目标' ? '-' : item.rootDomain }}</td>
                    <td class="py-2 px-3 truncate max-w-[14rem]" :title="item.domain">{{ item.domain }}</td>
                    <td class="py-2 px-3 truncate max-w-[10rem]" :title="item.node">{{ item.node }}</td>
                    <td class="py-2 px-3 truncate max-w-[10rem]" :title="item.policyGroup === '未命中策略组' ? '' : item.policyGroup">{{ item.policyGroup === '未命中策略组' ? '-' : item.policyGroup }}</td>
                    <td class="py-2 px-3 truncate max-w-[10rem]" :title="item.processPath">{{ item.processName }}</td>
                    <td class="text-right py-2 px-3 text-blue-400">{{ formatBytes(item.up || 0) }}</td>
                    <td class="text-right py-2 px-3 text-green-400">{{ formatBytes(item.down || 0) }}</td>
                    <td class="text-right py-2 px-3 text-gray-300">{{ formatNumber(item.connections || 0) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div v-if="trafficDetails.data.total > trafficDetails.query.pageSize" class="flex items-center justify-between mt-4 pt-4 border-t border-gray-700">
              <div class="text-sm text-gray-400">
                共 {{ trafficDetails.data.total }} 条，第 {{ trafficDetails.query.pageNum }} / {{ totalPages(trafficDetails.data) }} 页
              </div>
              <div class="flex gap-2">
                <button @click="prevTrafficDetailsPage" :disabled="trafficDetails.query.pageNum <= 1"
                  class="px-3 py-1 bg-gray-700 rounded disabled:opacity-50 hover:bg-gray-600">上一页</button>
                <button @click="nextTrafficDetailsPage" :disabled="trafficDetails.query.pageNum >= totalPages(trafficDetails.data)"
                  class="px-3 py-1 bg-gray-700 rounded disabled:opacity-50 hover:bg-gray-600">下一页</button>
              </div>
            </div>
          </template>
        </div>
      </section>

    </main>

  </div>

  <script>
    const { createApp, ref, computed, watch, onMounted } = Vue

    // 工具函数
    function formatBytes(bytes, decimals = 2) {
      if (bytes === 0) return '0 B'
      const k = 1024
      const sizes = ['B', 'KB', 'MB', 'GB', 'TB']
      const i = Math.floor(Math.log(bytes) / Math.log(k))
      return parseFloat((bytes / Math.pow(k, i)).toFixed(decimals)) + ' ' + sizes[i]
    }

    function formatNumber(num) {
      return num?.toLocaleString('zh-CN') || '0'
    }

    // API 客户端
    class Api {
      constructor(baseUrl = '') {
        this.baseUrl = baseUrl
      }

      async request(path, params) {
        let url = \`\${this.baseUrl}\${path}\`
        if (params) {
          const searchParams = new URLSearchParams()
          for (const [key, value] of Object.entries(params)) {
            if (value !== undefined && value !== null) searchParams.append(key, String(value))
          }
          const qs = searchParams.toString()
          if (qs) url += \`?\${qs}\`
        }
        const res = await fetch(url)
        if (!res.ok) throw new Error(\`请求失败: \${res.status}\`)
        return res.json()
      }

      async getOverview(params) { return this.request('/v1/stats/overview', params) }
      async getTrafficDetails(params) { return this.request('/v1/stats/traffic-details', params) }
      async getHistoryMonths() { return this.request('/v1/stats/history/months') }
    }

    // 存储
    const storage = {
      get(key, def) {
        try { return JSON.parse(localStorage.getItem(key)) ?? def }
        catch { return def }
      },
      set(key, val) { localStorage.setItem(key, JSON.stringify(val)) }
    }

    const trafficDetailPageSizes = [10, 20, 50, 100]
    const trafficDetailSortFields = ['up', 'down', 'connections']

    function getStoredTrafficDetailQuery() {
      const query = storage.get('trafficDetailsQuery', {})
      return {
        sort: trafficDetailSortFields.includes(query.sort) ? query.sort : 'down',
        order: query.order === 'asc' ? 'asc' : 'desc',
        pageNum: 1,
        pageSize: trafficDetailPageSizes.includes(Number(query.pageSize)) ? Number(query.pageSize) : 50
      }
    }

    createApp({
      setup() {
        const api = new Api()

        // 状态
        const loading = ref(false)
        const overview = ref(null)
        const currentMonth = ref('')
        const historyMonths = ref([])
        const selectedMonth = ref('')
        const selectedDay = ref('')
        const availableDays = ref([])
        const currentScope = ref(storage.get('currentScope', 'all'))
        const trafficDetails = ref({ loading: false, data: null, query: getStoredTrafficDetailQuery() })
        const trafficDetailsSearchDraft = ref('')

        const scopeOptions = [
          { value: 'all', label: '全部' },
          { value: 'proxy', label: '代理' },
          { value: 'nonProxy', label: '非代理' }
        ]

        // 计算属性
        const scopeLabel = computed(() => scopeOptions.find((item) => item.value === currentScope.value)?.label || '全部')
        const dayOptions = computed(() => availableDays.value)
        const trafficDetailsSearchChanged = computed(() => trafficDetailsSearchDraft.value !== (trafficDetails.value.query.keyword || ''))

        // 方法
        const totalPages = (data) => Math.ceil(data.total / data.pageSize) || 1

        const setScope = (scope) => {
          currentScope.value = scope
          storage.set('currentScope', scope)
          trafficDetails.value.query.pageNum = 1
          resetTrafficDetailsSearch()
          refreshAll()
        }

        const resetTrafficDetailsSearch = () => {
          trafficDetailsSearchDraft.value = ''
          trafficDetails.value.query.keyword = ''
          trafficDetails.value.query.pageNum = 1
        }

        const submitTrafficDetailsSearch = () => {
          const keyword = trafficDetailsSearchDraft.value.trim()
          trafficDetailsSearchDraft.value = keyword
          trafficDetails.value.query.keyword = keyword
          trafficDetails.value.query.pageNum = 1
          fetchTrafficDetails()
        }

        const fetchTrafficDetails = async () => {
          trafficDetails.value.loading = true
          try {
            const params = { ...trafficDetails.value.query, scope: currentScope.value }
            if (!params.keyword) delete params.keyword
            if (selectedMonth.value) params.month = selectedMonth.value
            if (selectedDay.value) params.day = selectedDay.value
            trafficDetails.value.data = await api.getTrafficDetails(params)
          } catch (e) {
            console.error('获取流量统计明细失败:', e)
            trafficDetails.value.data = null
          } finally {
            trafficDetails.value.loading = false
          }
        }

        const saveTrafficDetailPreferences = () => {
          storage.set('trafficDetailsQuery', {
            sort: trafficDetails.value.query.sort,
            order: trafficDetails.value.query.order,
            pageSize: trafficDetails.value.query.pageSize
          })
        }

        const setTrafficDetailsSort = (field) => {
          if (!trafficDetailSortFields.includes(field)) return
          if (trafficDetails.value.query.sort === field) {
            trafficDetails.value.query.order = trafficDetails.value.query.order === 'desc' ? 'asc' : 'desc'
          } else {
            trafficDetails.value.query.sort = field
            trafficDetails.value.query.order = 'desc'
          }
          trafficDetails.value.query.pageNum = 1
          saveTrafficDetailPreferences()
          fetchTrafficDetails()
        }

        const setTrafficDetailsPageSize = (pageSize) => {
          if (!trafficDetailPageSizes.includes(pageSize)) return
          trafficDetails.value.query.pageSize = pageSize
          trafficDetails.value.query.pageNum = 1
          saveTrafficDetailPreferences()
          fetchTrafficDetails()
        }

        const prevTrafficDetailsPage = () => {
          if (trafficDetails.value.query.pageNum > 1) {
            trafficDetails.value.query.pageNum--
            fetchTrafficDetails()
          }
        }

        const nextTrafficDetailsPage = () => {
          if (trafficDetails.value.query.pageNum < totalPages(trafficDetails.value.data)) {
            trafficDetails.value.query.pageNum++
            fetchTrafficDetails()
          }
        }

        const fetchOverview = async () => {
          try {
            const params = { scope: currentScope.value }
            if (selectedMonth.value) params.month = selectedMonth.value
            if (selectedDay.value) params.day = selectedDay.value
            overview.value = await api.getOverview(params)
            currentMonth.value = overview.value.current_month
            availableDays.value = overview.value.available_days || []
            if (selectedDay.value && !availableDays.value.includes(selectedDay.value)) {
              selectedDay.value = ''
            }
          } catch (e) {
            console.error('获取概览失败:', e)
          }
        }

        const fetchHistoryMonths = async () => {
          try {
            historyMonths.value = await api.getHistoryMonths()
          } catch {
            historyMonths.value = []
          }
        }

        const refreshAll = async () => {
          loading.value = true
          resetTrafficDetailsSearch()
          try {
            await fetchOverview()
            await fetchTrafficDetails()
          } finally {
            loading.value = false
          }
        }

        watch(currentScope, (val) => {
          storage.set('currentScope', val)
          trafficDetails.value.query.pageNum = 1
        })

        // 月份变化
        watch(selectedMonth, () => {
          selectedDay.value = ''
          trafficDetails.value.query.pageNum = 1
          resetTrafficDetailsSearch()
          refreshAll()
        })

        watch(selectedDay, () => {
          trafficDetails.value.query.pageNum = 1
          resetTrafficDetailsSearch()
          refreshAll()
        })

        onMounted(async () => {
          await fetchHistoryMonths()
          await refreshAll()
        })

        return {
          loading, overview, currentMonth, historyMonths, selectedMonth, selectedDay,
          trafficDetails, trafficDetailPageSizes, trafficDetailsSearchDraft, trafficDetailsSearchChanged,
          currentScope, scopeOptions, scopeLabel, dayOptions, totalPages,
          setTrafficDetailsSort, setTrafficDetailsPageSize, submitTrafficDetailsSearch,
          prevTrafficDetailsPage, nextTrafficDetailsPage, refreshAll, formatBytes, formatNumber, setScope
        }
      }
    }).mount('#app')
  </script>
</body>
</html>
`
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    createEmptyStats,
    createMonthlyStats,
    updateStats,
    getRootDomain,
    isNonProxyNodeName,
    projectTrafficBucket,
    projectRankValue,
    buildTrafficDetailItems,
    getChainAttribution,
    getTrafficDetailRoot,
    getProcessName,
    cleanMonthFilename,
    attribution,
    Start,
    Stop,
    onReady,
    onShutdown,
    onReload,
    onRun,
    getEmbeddedUI
  }
}

class Router {
  constructor() {
    this.routes = []
    this.middlewares = []
  }

  use(middleware) {
    this.middlewares.push(middleware)
  }

  escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }

  register(method, path, metadata, handler) {
    const keys = []

    const [pathname] = path.split('?')

    const segments = pathname.split('/').map((segment) => {
      if (segment.startsWith(':')) {
        const key = segment.slice(1)
        keys.push(key)
        return '([^\\/]+)'
      }
      return this.escapeRegex(segment)
    })

    const regexPath = segments.join('/')
    const regex = new RegExp(`^${regexPath}$`)

    this.routes.push({
      method,
      regex,
      keys,
      metadata,
      handler,
      path: pathname
    })
  }

  get(path, metadata, handler) {
    this.register('GET', path, metadata, handler)
  }

  post(path, metadata, handler) {
    this.register('POST', path, metadata, handler)
  }

  put(path, metadata, handler) {
    this.register('PUT', path, metadata, handler)
  }

  delete(path, metadata, handler) {
    this.register('DELETE', path, metadata, handler)
  }

  async match(req, res) {
    res.json = (code, data) => res.end(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }, JSON.stringify(data))

    for (const middleware of this.middlewares) {
      const next = await middleware(req, res)
      if (!next) return
    }

    const { method } = req
    const urlObj = new URL(req.url, 'http://localhost')
    const pathname = urlObj.pathname
    req.query = Object.fromEntries(urlObj.searchParams)

    for (const route of this.routes) {
      if (route.method !== method) continue

      const match = pathname.match(route.regex)
      if (!match) continue

      const params = route.keys.reduce((acc, key, index) => {
        acc[key] = decodeURIComponent(match[index + 1])
        return acc
      }, {})

      req.params = params
      req.query = req.query

      try {
        await route.handler(req, res, params)
      } catch (error) {
        res.json(500, error.message || error)
      }
      return
    }

    res.json(404, 'Not Found')
  }
}
