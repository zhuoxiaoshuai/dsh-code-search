/**
 * 控制台的演示节点：只实现插件用到的 5 个节点接口。
 *
 * 数据是虚构的，但字段严格按节点契约来：仓库/分支/命中的形状一旦和
 * protocol.ts 读的不一致，演示就会自己暴露出来。
 */
import { createHash } from 'node:crypto'
import { DiagnosticError, diagnostic } from '../src/diagnostics.ts'

const sha256 = value => createHash('sha256').update(value).digest('hex')
const sha1 = value => createHash('sha1').update(value).digest('hex')

const gitUrlOf = (group, name) => `https://git.internal.example.com/${group}/${name}.git`

const repoSpecs = [
  {name: 'pay-center', group: 'pay', default: 'master', extra: [
    'develop', 'feature/order-timeout', 'feature/index-rebuild', 'feature/unreachable', 'feature/refund-v2',
    'feature/idempotency', 'feature/settle-retry', 'feature/bank-channel', 'feature/risk-hold', 'feature/split-bill',
    'feature/merchant-portal', 'feature/offline-pay', 'feature/locale-cny', 'feature/order-search', 'feature/reconcile',
    'release/2026.12', 'release/2026.11', 'release/2026.10', 'hotfix/refund-npe', 'hotfix/order-timeout',
    'refactor/channel-router', 'refactor/order-core', 'chore/upgrade-spring', 'test/contract-suite',
    'feature/bank-channel-2', 'feature/bank-channel-3', 'feature/order-split-2', 'feature/order-split-3',
    'feature/refund-v3', 'feature/merchant-export', 'feature/risk-rule', 'feature/settle-report',
  ]},
  {name: 'online-service', group: 'online', default: 'master', extra: [
    'develop', 'release/2026.12', 'feature/agent-session', 'feature/session-replay', 'hotfix/session-leak',
    'refactor/session-store', 'feature/online-status',
  ]},
  {name: 'trend-radar', group: 'data', default: 'main', extra: [
    'develop', 'feature/keyword-cluster', 'feature/score-model', 'release/2026.11', 'hotfix/cluster-oom',
    'feature/source-weibo', 'feature/source-xhs',
  ]},
  {name: 'api-workbench', group: 'tools', default: 'main', extra: [
    'develop', 'release/1.4', 'feature/proxy-trace', 'feature/endpoint-store', 'hotfix/cors',
    'refactor/runner', 'feature/assert-diff',
  ]},
  {name: 'dsh-code-search', group: 'dsh', default: 'main', extra: [
    'develop', 'refactor/search-flow', 'refactor/open-flow', 'release/0.7', 'feature/page-token',
    'feature/budget-split', 'hotfix/commit-check',
  ]},
  {name: 'remote-exec', group: 'dsh', default: 'main', extra: ['develop', 'feature/fifo', 'release/0.2', 'hotfix/ssh-timeout']},
  {name: 'dsh-database', group: 'dsh', default: 'main', extra: ['develop', 'feature/pg-adapter', 'feature/sqlite-wal', 'release/0.9']},
  {name: 'plugin-installer', group: 'dsh', default: 'main', extra: ['develop', 'feature/progress-ux', 'release/v9', 'hotfix/profile-lock']},
  {name: 'dsh-tool-search', group: 'dsh', default: 'main', extra: ['develop', 'feature/score-v2', 'release/0.1']},
  {name: 'visualization', group: 'dsh', default: 'main', extra: ['develop', 'feature/chart-kit', 'release/0.4']},
  {name: 'settlement-batch', group: 'finance', default: 'master', extra: ['develop', 'feature/batch-close', 'release/2026.12', 'hotfix/batch-retry']},
  {name: 'risk-engine', group: 'risk', default: 'master', extra: ['develop', 'feature/rule-dsl', 'feature/blacklist', 'release/2026.11']},
  {name: 'message-gateway', group: 'infra', default: 'master', extra: ['develop', 'feature/sms-fallback', 'release/2026.12']},
  {name: 'auth-service', group: 'infra', default: 'master', extra: ['develop', 'feature/oauth-device', 'hotfix/token-refresh']},
  {name: 'report-center', group: 'finance', default: 'master', extra: ['develop', 'feature/export-xlsx', 'release/2026.10']},
  {name: 'config-center', group: 'infra', default: 'master', extra: ['develop', 'feature/gray-release', 'release/2026.12']},
  {name: 'gateway-proxy', group: 'infra', default: 'main', extra: ['develop', 'feature/rate-limit', 'hotfix/upstream-502']},
  {name: 'job-scheduler', group: 'infra', default: 'main', extra: ['develop', 'feature/cron-preview', 'release/2026.09']},
]

const filesByRepo = {
  'pay-center': [
    {path: 'src/main/java/com/example/pay/order/OrderService.java', content: `package com.example.pay.order;

import com.example.pay.channel.ChannelRouter;
import com.example.pay.order.model.CreateOrderCommand;
import org.springframework.stereotype.Service;

@Service
public class OrderService {
    private final OrderRepository repository;
    private final ChannelRouter channels;
    private final OrderTimeoutConfig timeoutConfig;

    public OrderService(OrderRepository repository, ChannelRouter channels, OrderTimeoutConfig timeoutConfig) {
        this.repository = repository;
        this.channels = channels;
        this.timeoutConfig = timeoutConfig;
    }

    public OrderResult createOrder(CreateOrderCommand command) {
        Order order = Order.from(command);
        repository.save(order);
        return channels.dispatch(order, timeoutConfig.channelTimeout());
    }

    public OrderResult queryOrder(String orderId) {
        Order order = repository.find(orderId);
        return OrderResult.of(order);
    }

    public void closeExpiredOrders() {
        for (Order order : repository.scanTimeout(timeoutConfig.closeAfter())) {
            channels.close(order);
        }
    }
}
`},
    {path: 'src/main/java/com/example/pay/order/OrderTimeoutConfig.java', content: `package com.example.pay.order;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "pay.order")
public class OrderTimeoutConfig {
    private Duration channelTimeout = Duration.ofSeconds(8);
    private Duration closeAfter = Duration.ofMinutes(30);
    private int maxAttempts = 3;

    public Duration channelTimeout() {
        return channelTimeout;
    }

    public Duration closeAfter() {
        return closeAfter;
    }

    public int maxAttempts() {
        return maxAttempts;
    }
}
`},
    {path: 'src/main/java/com/example/pay/order/OrderController.java', content: `package com.example.pay.order;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/orders")
public class OrderController {
    private final OrderService orderService;

    public OrderController(OrderService orderService) {
        this.orderService = orderService;
    }

    @PostMapping
    public OrderResult create(@RequestBody CreateOrderCommand command) {
        return orderService.createOrder(command);
    }

    @GetMapping("/{orderId}")
    public OrderResult query(@PathVariable String orderId) {
        return orderService.queryOrder(orderId);
    }
}
`},
    {path: 'src/main/java/com/example/pay/order/OrderRepository.java', content: `package com.example.pay.order;

import java.time.Instant;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

@Repository
public class OrderRepository {
    private final JdbcTemplate jdbc;

    public OrderRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void save(Order order) {
        jdbc.update("insert into pay_order (id, amount, status, created_at) values (?, ?, ?, ?)",
            order.id(), order.amount(), order.status(), order.createdAt());
    }

    public Order find(String orderId) {
        return jdbc.queryForObject("select * from pay_order where id = ?", Order.class, orderId);
    }

    public List<Order> scanTimeout(Instant before) {
        return jdbc.query("select * from pay_order where status = 'OPEN' and created_at < ?",
            Order.class, before);
    }
}
`},
    {path: 'src/main/resources/application.yml', content: `server:
  port: 8080

pay:
  order:
    channel-timeout: 8s
    close-after: 30m
    max-attempts: 3
  channel:
    router:
      default: mockpay
      fallback: bank-direct

search:
  index:
    branch: refs/heads/master
    refresh-after: 60s
`},
    {path: 'docs/order-lifecycle.md', content: `# Order lifecycle

An order moves through four states: DRAFT, OPEN, PAID and CLOSED.

1. createOrder writes the order and asks the channel router to dispatch it.
2. The channel timeout comes from pay.order.channel-timeout (8 seconds by default).
3. A scheduled job calls closeExpiredOrders every minute.
4. Orders older than pay.order.close-after are closed and released.

The order search index is refreshed from refs/heads/master. When the index is
still building, /search returns INDEX_PENDING and the caller retries once after
60 seconds. Do not rewrite the order row while a close is in flight.
`},
    {path: 'src/main/java/com/example/pay/channel/ChannelRouter.java', content: `package com.example.pay.channel;

import com.example.pay.order.Order;
import com.example.pay.order.OrderResult;
import java.time.Duration;
import java.util.List;

public class ChannelRouter {
    private final List<Channel> channels;

    public ChannelRouter(List<Channel> channels) {
        this.channels = channels;
    }

    public OrderResult dispatch(Order order, Duration timeout) {
        for (Channel channel : channels) {
            if (channel.supports(order)) {
                return channel.pay(order, timeout);
            }
        }
        throw new IllegalStateException("no channel for " + order.id());
    }

    public void close(Order order) {
        channels.forEach(channel -> channel.close(order));
    }
}
`},
    {path: 'README.md', content: `# pay-center

Payment order service. Owns order creation, channel dispatch and timeout close.

Run locally with JDK 21 and Maven 3.9. The search node indexes refs/heads/master;
other branches need a sync before the first query.
`},
  ],
  'dsh-code-search': [
    {path: 'src/search-flow.ts', content: `/**
 * Search flow: node call, hit validation, ordering, window slicing and background sync.
 */
const SEARCH_LIMIT = PAGE_SIZE

async searchResult(record, query, taskId, signal) {
  const payload = {repoId: record.repoId, gitUrl: record.gitUrl, branch: record.branch, query}
  const data = await this.callNode('/search', payload, budget, signal)
  const usable = all.flatMap(raw => validateHit(raw))
  const ordered = orderMatches(usable)
  const hits = ordered.slice(0, SEARCH_LIMIT)
  const cursor = ordered.length > hits.length ? this.pages.create({...record, hits: ordered, offset: hits.length}) : undefined
  return {status: 'ready', total: all.length, matches: this.toMatches(record, hits, taskId)}
}

slice(cursor, taskId) {
  const page = this.pages.read(cursor)
  if (!page) return undefined
  return {status: 'ready', query: page.record.query, matches: this.toMatches(page.record, page.hits, taskId)}
}
`},
    {path: 'src/open-flow.ts', content: `/**
 * Open flow: window check, commit echo check and content budget.
 */
async openOne(ref, entry, taskId, span, signal) {
  const startLine = Math.max(1, entry.line - span.before)
  const endLine = startLine + span.before + span.after
  const data = await this.callNode('/open', {
    repoId: entry.repoId, gitUrl: entry.gitUrl, branch: entry.branch,
    commit: entry.commit, path: entry.path, startLine, endLine,
  }, undefined, signal)
  if (typeof data.content !== 'string' || data.content.length === 0) {
    return {status: 'unknown', ref, commit: entry.commit, why: 'empty content'}
  }
  if (data.commit !== entry.commit) {
    return {status: 'unknown', ref, why: 'commit mismatch'}
  }
  return {status: 'ok', ref, commit: entry.commit, startLine, endLine, content: data.content}
}
`},
    {path: 'src/code-tool.ts', content: `/**
 * CodeTool: task id, session pointer, resolution and search/open orchestration.
 */
export class CodeTool {
  async execute(args, options = {}) {
    const cursor = text(args.cursor)
    if (cursor) return this.slice(cursor, options)
    const session = this.session(options.sessionKey)
    const task = this.taskIdFor(args, options, session)
    return this.tag(await this.run(args, options, task, session), task.taskId)
  }

  taskIdFor(args, options, session) {
    if (options.taskId) return {taskId: options.taskId, source: 'explicit'}
    const ref = text(args.ref)
    if (ref) {
      const entry = this.results.read(ref)
      if (entry?.taskId) return {taskId: entry.taskId, source: 'ref'}
    }
    return session.active ? {taskId: session.active, source: 'active'} : {taskId: generatedTaskId(), source: 'generated'}
  }
}
`},
    {path: 'src/status.ts', content: `export const STATUSES = [
  'ready', 'ok', 'indexing',
  'need_repo', 'need_branch',
  'unknown', 'invalid', 'expired', 'not_found', 'denied',
  'unavailable', 'error', 'aborted',
] as const

export const STATUS_LABELS = {
  ready: '已定位仓库',
  ok: '已打开文件',
  indexing: '索引构建中',
  need_repo: '需要选择仓库',
  need_branch: '需要选择分支',
}
`},
    {path: 'README.md', content: `# dsh-code-search

Zoekt-backed code search tools for DSH. The plugin resolves a repository and a
branch, pins every hit to a full commit, and opens files inside a fixed window.

The code search node exposes /repos, /branches, /search, /open and /sync.
`},
  ],
  'online-service': [
    {path: 'src/session/AgentSession.ts', content: `import { randomUUID } from 'node:crypto'

export class AgentSession {
  readonly id = randomUUID()
  private active = true
  private cursor = 0

  append(event: unknown): void {
    if (!this.active) throw new Error('session closed')
    this.events.push(event)
    this.cursor += 1
  }

  replay(): unknown[] {
    return this.events.slice(0, this.cursor)
  }

  close(): void {
    this.active = false
    this.events = []
  }
}
`},
    {path: 'src/api/sessionRoute.ts', content: `export async function sessionStatus(request, reply) {
  const session = await store.get(request.params.id)
  if (!session) {
    reply.code(404)
    return {error: 'SESSION_NOT_FOUND'}
  }
  return {id: session.id, active: session.active, cursor: session.cursor}
}
`},
    {path: 'README.md', content: `# online-service

Conversation session service. Sessions are append-only until closed; replay reads
from a cursor and never rewinds the shared pointer.
`},
  ],
  'api-workbench': [
    {path: 'src/routes/proxy.ts', content: `export async function proxyRoute(request, reply) {
  const endpoint = await store.resolve(request.params.id)
  if (!endpoint) return reply.code(404).send({error: 'ENDPOINT_NOT_FOUND'})
  const started = Date.now()
  const response = await fetch(endpoint.url, {
    method: request.method,
    headers: request.headers,
    body: request.body,
  })
  return {status: response.status, durationMs: Date.now() - started}
}
`},
    {path: 'src/store/endpointStore.ts', content: `export class EndpointStore {
  private rows = new Map()

  async resolve(id: string) {
    return this.rows.get(id)
  }

  async save(endpoint: {id: string; url: string}) {
    this.rows.set(endpoint.id, endpoint)
  }
}
`},
    {path: 'README.md', content: `# api-workbench

Small API workbench. The proxy route records upstream status and duration; the
endpoint store is in-memory and resets on restart.
`},
  ],
  'trend-radar': [
    {path: 'src/pipeline/keywordCluster.ts', content: `export function clusterKeywords(items: string[], threshold = 0.82): string[][] {
  const clusters: string[][] = []
  for (const item of items) {
    const bucket = clusters.find(cluster => similarity(cluster[0], item) >= threshold)
    if (bucket) bucket.push(item)
    else clusters.push([item])
  }
  return clusters
}
`},
    {path: 'README.md', content: `# trend-radar

Keyword trend pipeline. Clusters are built from the last 24 hours of posts and
recomputed every five minutes; the score model is behind the feature flag.
`},
  ],
}

const extraContent = name => `# ${name}

Internal service. The search node indexes refs/heads/main and refs/heads/master
only after a sync request; unindexed branches return INDEX_PENDING.

This fixture repository exists so the console can exercise pagination without
shipping real source code.
`

function dateOf(index, base = '2026-12-12T09:30:00+08:00') {
  const stamp = Date.parse(base) - index * 36 * 60 * 1000
  return new Date(stamp).toISOString()
}

export const repos = repoSpecs.map((spec, repoIndex) => {
  const repoId = sha256(`dsh-code-search-console:${spec.name}`)
  const gitUrl = gitUrlOf(spec.group, spec.name)
  const branches = [{name: spec.default, lastUpdated: dateOf(repoIndex, '2026-12-13T18:00:00+08:00')}]
  spec.extra.forEach((name, index) => branches.push({name, lastUpdated: dateOf(repoIndex * 3 + index)}))
  const files = filesByRepo[spec.name] ?? [{path: 'README.md', content: extraContent(spec.name)}]
  return {
    repoId,
    gitUrl,
    name: spec.name,
    branches: branches.map((branch, index) => ({
      name: `refs/heads/${branch.name}`,
      lastUpdated: branch.lastUpdated,
    })),
    files,
  }
})

const repoByName = new Map(repos.map(repo => [repo.name, repo]))

/** 演示节点里刻意保留的异常分支，用来在页面上看见 indexing / unavailable。 */
export const specialBranches = {
  indexing: {repo: 'pay-center', branch: 'refs/heads/feature/index-rebuild'},
  unavailable: {repo: 'pay-center', branch: 'refs/heads/feature/unreachable'},
}

function commitOf(repo, branch) {
  return sha1(`${repo.repoId}:${branch}`)
}

function previewOf(line) {
  const compact = line.replace(/\s+/g, ' ').trim()
  return compact.length > 240 ? `${compact.slice(0, 240)}…` : compact
}

function matchesFor(repo, query) {
  const raw = String(query ?? '').trim()
  const fileMode = raw.startsWith('file:')
  const symbolMode = raw.startsWith('sym:')
  const body = fileMode || symbolMode ? raw.slice(raw.indexOf(':') + 1).trim() : raw
  let regex
  if (!fileMode && !symbolMode && body.startsWith('/') && body.lastIndexOf('/') > 0) {
    const last = body.lastIndexOf('/')
    try { regex = new RegExp(body.slice(1, last), body.slice(last + 1) || 'i') } catch { regex = undefined }
  }
  const tokens = body.toLowerCase().split(/[\s,]+/).filter(Boolean)
  const matches = []
  for (const file of repo.files) {
    const lines = file.content.split('\n')
    lines.forEach((line, index) => {
      const lower = line.toLowerCase()
      let hit = false
      if (fileMode) hit = file.path.toLowerCase().includes(body.toLowerCase())
      else if (regex) hit = regex.test(line)
      else if (symbolMode) {
        const declaration = new RegExp(`(class|interface|function|const|let|public|private|protected|def|func)\\s+[\\w$]*${body.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i')
        hit = declaration.test(line)
      } else {
        hit = tokens.length > 0 && tokens.every(token => lower.includes(token))
      }
      if (!hit) return
      matches.push({path: file.path, line: index + 1, preview: previewOf(line)})
    })
  }
  return matches
}

/** 每个演示节点实例各自记住哪些分支已经 sync 过。 */
export function createDemoNode() {
  const indexed = new Set()
  const keyOf = (repoId, branch) => `${repoId}|${branch}`

  async function call(path, input = {}) {
    await new Promise(resolve => setTimeout(resolve, 10))
    if (path === '/repos') {
      const keyword = typeof input.keyword === 'string' ? input.keyword.trim().toLowerCase() : ''
      const list = repos
        .filter(repo => !keyword || repo.name.toLowerCase().includes(keyword))
        .map(repo => ({
          repoId: repo.repoId,
          gitUrl: repo.gitUrl,
          name: repo.name,
          branches: keyword ? [] : repo.branches.map(branch => ({name: branch.name, lastUpdated: branch.lastUpdated})),
        }))
      return {repositories: list}
    }
    if (path === '/branches') {
      const repo = repos.find(item => item.repoId === input.repoId)
      if (!repo) throw new DiagnosticError(diagnostic('INVALID_REPOSITORY', 'INVALID_REPOSITORY', 'node'))
      const keyword = typeof input.keyword === 'string' ? input.keyword.trim().toLowerCase() : ''
      const page = Number.isInteger(input.page) && input.page >= 1 ? input.page : 1
      const pageSize = Number.isInteger(input.pageSize) && input.pageSize >= 1 ? Math.min(input.pageSize, 100) : 10
      const all = repo.branches.filter(branch => !keyword || branch.name.toLowerCase().includes(keyword))
      const start = (page - 1) * pageSize
      return {
        branches: all.slice(start, start + pageSize).map(branch => ({
          name: branch.name,
          exact: keyword !== '' && branch.name.toLowerCase() === `refs/heads/${keyword}`,
          lastUpdated: branch.lastUpdated,
        })),
        total: all.length,
        page,
        pageSize,
        hasMore: start + pageSize < all.length,
      }
    }
    if (path === '/search') {
      const repo = repos.find(item => item.repoId === input.repoId)
      if (!repo) throw new DiagnosticError(diagnostic('INVALID_REPOSITORY', 'INVALID_REPOSITORY', 'node'))
      const branch = String(input.branch ?? '')
      const key = keyOf(repo.repoId, branch)
      if (branch.includes('unreachable')) {
        throw new DiagnosticError(diagnostic('DEPENDENCY_UNAVAILABLE', 'CONNECTION_REFUSED', 'node'))
      }
      if (branch.includes('index-rebuild') && !indexed.has(key)) {
        throw new DiagnosticError(diagnostic('INDEX_PENDING', 'INDEX_PENDING', 'node'))
      }
      const commit = commitOf(repo, branch)
      const matches = matchesFor(repo, input.query).map(item => ({...item, commit}))
      return {matches, truncated: false}
    }
    if (path === '/open') {
      const repo = repos.find(item => item.repoId === input.repoId)
      if (!repo) throw new DiagnosticError(diagnostic('INVALID_REPOSITORY', 'INVALID_REPOSITORY', 'node'))
      const file = repo.files.find(item => item.path === input.path)
      if (!file) throw new DiagnosticError(diagnostic('OUTPUT_LIMIT', 'RESOURCE_NOT_FOUND', 'node'))
      const lines = file.content.split('\n')
      const startLine = Math.max(1, Math.min(Number(input.startLine) || 1, lines.length))
      const endLine = Math.max(startLine, Math.min(Number(input.endLine) || startLine, lines.length))
      return {
        commit: String(input.commit),
        startLine,
        endLine,
        content: lines.slice(startLine - 1, endLine).join('\n'),
        truncated: false,
      }
    }
    if (path === '/sync') {
      const repo = repos.find(item => item.repoId === input.repoId)
      if (!repo) throw new DiagnosticError(diagnostic('INVALID_REPOSITORY', 'INVALID_REPOSITORY', 'node'))
      indexed.add(keyOf(repo.repoId, String(input.branch ?? '')))
      await new Promise(resolve => setTimeout(resolve, 240))
      return {ok: true}
    }
    throw new DiagnosticError(diagnostic('INVALID_REQUEST', 'ROUTE_NOT_FOUND', 'node'))
  }

  return {call, repoByName}
}

export { repoByName }
