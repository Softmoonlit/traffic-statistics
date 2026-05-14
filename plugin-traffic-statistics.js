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

const ensureTrafficDetailBucket = (target, info) => {
  if (!target.trafficDetails) target.trafficDetails = {}
  const policyGroup = info.policyGroup || NO_POLICY_GROUP
  const processPath = info.process || 'system'
  const keyParts = [getTrafficDetailRoot(info.fqdn), info.fqdn, info.node || 'DIRECT', policyGroup, processPath]
  const key = JSON.stringify(keyParts)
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

  addTraffic(ensureTrafficBucket(target.summary, bucketScope, true), diffUp, diffDown, isNew, true)

  addTraffic(ensureTrafficBucket(ensureTrafficDetailBucket(target, { ...info, node: normalizedNode }), bucketScope, true), diffUp, diffDown, isNew, true)
  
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
      const info = {
        ...getChainAttribution(chains),
        fqdn: host,
        root: getRootDomain(host),
        process: metadata.processPath || 'system',
        rule: rule || 'Match',
        tags: store.tagsConfig[getRootDomain(host)] || store.tagsConfig[host] || [],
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

const decodeTrafficDetailKey = (key) => {
  try {
    const [rootDomain, domain, node, policyGroup, processPath] = JSON.parse(key)
    return { rootDomain, domain, node, policyGroup, processPath }
  } catch (e) {
    return null
  }
}

const presentTrafficDetailValue = (row) => ({
  ...row,
  rootDomain: row.rootDomain === NON_DOMAIN_TARGET ? '非域名目标' : row.rootDomain,
  policyGroup: row.policyGroup === NO_POLICY_GROUP ? '未命中策略组' : row.policyGroup,
  processName: getProcessName(row.processPath)
})

const trafficDetailMatchesKeyword = (row, keyword) => {
  const normalizedKeyword = String(keyword || '').trim().toLowerCase()
  if (!normalizedKeyword) return true

  return [
    row.rootDomain === '非域名目标' ? '' : row.rootDomain,
    row.domain,
    row.node,
    row.policyGroup === '未命中策略组' ? '' : row.policyGroup,
    row.processName,
    row.processPath
  ].some((value) => String(value || '').toLowerCase().includes(normalizedKeyword))
}

const buildTrafficDetailItems = (target, scope = 'all') => {
  return Object.entries(target?.trafficDetails || {})
    .map(([key, value]) => {
      const decoded = decodeTrafficDetailKey(key)
      if (!decoded) return null
      const projected = projectTrafficBucket(value, scope)
      if (projected.up <= 0 && projected.down <= 0 && projected.hits <= 0) return null
      return presentTrafficDetailValue({
        ...decoded,
        up: projected.up,
        down: projected.down,
        connections: projected.hits
      })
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
</head>
<body>
  <main style="font-family: sans-serif; margin: 40px auto; max-width: 720px; line-height: 1.6; color: #e5e7eb; background: #111827; padding: 24px; border-radius: 12px;">
    <h1 style="margin-top: 0;">流量统计</h1>
    <p>内嵌 UI 已启用，当前独立 UI 源不可用。</p>
    <p>如需完整界面，请确认 <code>standalone/index.html</code> 可被插件服务读取，或运行构建脚本将独立 UI 嵌入插件。</p>
  </main>
</body>
</html>`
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
