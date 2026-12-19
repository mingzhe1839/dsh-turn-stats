/**
 * dsh-turn-stats — Client half.
 *
 * One extra pill in the completed Turn's icon row, seated beside the shipped
 * `用量 … tok` pill: this Turn's elapsed time, first-token latency, output
 * speed, and its prompt/output/cache token accounting.
 *
 * Data: the Client Session event window, folded with the same algorithm as the
 * shipped `sessionStats` projection (`@deepseek-ai/dsh-session-stats`), scoped
 * to one Turn. Reading events rather than assembled Chat nodes matters: a node's
 * `timing.firstTokenTime` is only recorded while the page watched the stream
 * live, so for any Turn replayed from the durable log both TTFT and throughput
 * would vanish. The compact attempt stream embedded in `assistant/message`
 * answers the same question on replay, so this plugin decodes it locally.
 *
 * Chrome copies the shipped `.trigger` metrics (`TurnUsagePanel.module.css`), so
 * the pill shares the row's 28px height, colour and type size.
 */

window.__ModuleLoader__.load({
  id: 'dsh-turn-stats',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Row text per locale. Units stay locale-free. */
    const DICT = {
      zh: {
        turnTag: '本轮',
        generating: '生成中',
        speed: value => `${value} tok/s`,
        firstToken: value => `首字 ${value}`,
        firstTokenAvg: value => `首字平均 ${value}`,
        took: value => `耗时 ${value}`,
        modelTime: value => `模型用时 ${value}`,
        input: value => `入 ${value}`,
        output: value => `出 ${value}`,
        cacheHit: value => `缓存 ${value}`,
        cacheReadTag: value => `缓存读 ${value}`,
        cacheWriteTag: value => `缓存写 ${value}`,
        reasoning: value => `其中推理 ${value}`,
        steps: count => `${count} 步`,
        turnNo: value => `第 ${value} 轮`,
      },
      en: {
        turnTag: 'Turn',
        generating: 'generating',
        speed: value => `${value} tok/s`,
        firstToken: value => `first token ${value}`,
        firstTokenAvg: value => `avg first token ${value}`,
        took: value => `took ${value}`,
        modelTime: value => `model time ${value}`,
        input: value => `in ${value}`,
        output: value => `out ${value}`,
        cacheHit: value => `cache ${value}`,
        cacheReadTag: value => `cache read ${value}`,
        cacheWriteTag: value => `cache write ${value}`,
        reasoning: value => `reasoning ${value}`,
        steps: count => `${count} step${count === 1 ? '' : 's'}`,
        turnNo: value => `Turn ${value}`,
      },
    }

    const EMPTY_LIST = []
    const EMPTY_MAP = new Map()
    const EMPTY_WINDOW = { turns: EMPTY_MAP, messageTurns: EMPTY_MAP }

    // --- compact Assistant stream readers ----------------------------------
    //
    // Mirrors `assistantStreamFirstTokenTime` and the `usage` chunk read of
    // `@deepseek-ai/dsh-llm`: a delta run packs its first timestamp as `time0`
    // and each later member as a gap in `dt`, so a member's time is the running
    // sum. Reimplemented here because a Client plugin bundle resolves only the
    // shared module table, which does not include that package.

    function isTokenDeltaChunk(chunk) {
      if (!chunk) return false
      switch (chunk.type) {
        case 'text-delta':
        case 'reasoning-delta':
          return chunk.text !== ''
        case 'tool-call-delta':
          return chunk.argumentsDelta !== '' || chunk.name !== undefined
        default:
          return false
      }
    }

    /**
     * Time of the first member of one packed delta run that counts as a token.
     * @param run - one packed run record.
     * @returns the member's original timestamp, or undefined when none qualifies.
     */
    function runFirstTokenTime(run) {
      if (!run || typeof run !== 'object') return undefined
      if (run.type === 'tool-call-chunks' && run.name !== undefined) return run.time0
      const fragments = run.type === 'tool-call-chunks' ? run.args : run.texts
      if (!Array.isArray(fragments)) return undefined
      let time = run.time0
      if (!Number.isFinite(time)) return undefined
      const dts = Array.isArray(run.dt) ? run.dt : []
      for (let index = 0; index < fragments.length; index += 1) {
        if (index > 0) {
          const delta = dts[index - 1]
          if (!Number.isFinite(delta)) return undefined
          time += delta
        }
        if (fragments[index] !== '') return time
      }
      return undefined
    }

    /**
     * Time of the first token in one compact attempt stream.
     * @param stream - packed records from a durable Assistant event.
     * @returns the first token's timestamp, or undefined when the stream carries none.
     */
    function assistantStreamFirstTokenTime(stream) {
      if (!Array.isArray(stream)) return undefined
      for (const record of stream) {
        if (record === null || record === undefined) continue
        const time = record.type === 'chunk'
          ? (isTokenDeltaChunk(record.chunk) ? record.time : undefined)
          : runFirstTokenTime(record)
        if (time !== undefined) return time
      }
      return undefined
    }

    /**
     * The last `usage` chunk of one compact attempt stream.
     * @param stream - packed records from a durable Assistant event.
     * @returns that chunk's usage, or undefined when the stream carries none.
     */
    function lastStreamUsage(stream) {
      if (!Array.isArray(stream)) return undefined
      for (let index = stream.length - 1; index >= 0; index -= 1) {
        const record = stream[index]
        if (record === null || record === undefined || record.type !== 'chunk') continue
        const chunk = record.chunk
        if (chunk && chunk.type === 'usage') return chunk.usage
      }
      return undefined
    }

    // --- readings ----------------------------------------------------------

    function isCount(value) {
      return typeof value === 'number' && Number.isFinite(value) && value >= 0
    }

    function readUsage(usage) {
      if (typeof usage !== 'object' || usage === null) return null
      const known = {
        input: isCount(usage.inputTokens) ? usage.inputTokens : undefined,
        output: isCount(usage.outputTokens) ? usage.outputTokens : undefined,
        cacheRead: isCount(usage.cacheReadTokens) ? usage.cacheReadTokens : undefined,
        cacheWrite: isCount(usage.cacheWriteTokens) ? usage.cacheWriteTokens : undefined,
        reasoning: isCount(usage.reasoningTokens) ? usage.reasoningTokens : undefined,
      }
      let present = false
      for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning']) {
        if (known[key] !== undefined) present = true
      }
      return present ? known : null
    }

    /** Whole tokens from ten up, one decimal below — the shipped TPS reading. */
    function formatRate(rate) {
      const clamped = Math.max(0, rate)
      return clamped >= 10 ? String(Math.round(clamped)) : String(Math.round(clamped * 10) / 10)
    }

    /** 517 / 12.2k / 517k / 1.2M. */
    function formatTokens(value) {
      if (!Number.isFinite(value) || value < 0) return '0'
      const scaled = candidate => (candidate >= 100
        ? String(Math.round(candidate))
        : String(Math.round(candidate * 10) / 10))
      if (value < 1000) return String(Math.round(value))
      if (value < 999500) return `${scaled(value / 1000)}k`
      return `${scaled(value / 1000000)}M`
    }

    /** 0.7s under a minute, 2m42s from there on. */
    function formatDuration(ms) {
      if (!Number.isFinite(ms) || ms < 0) return '—'
      const seconds = ms / 1000
      if (seconds < 59.95) return `${Math.round(seconds * 10) / 10}s`
      const whole = Math.round(seconds)
      return `${Math.floor(whole / 60)}m${whole % 60}s`
    }

    function cacheHitPercent(cacheRead, promptTokens) {
      if (!isCount(cacheRead) || !isCount(promptTokens) || promptTokens <= 0) return null
      if (cacheRead >= promptTokens) return 100
      const percent = Math.round((cacheRead / promptTokens) * 100)
      return percent >= 100 ? 99 : percent
    }

    function emptyTurn(turn) {
      return {
        turn,
        steps: 0,
        llmMs: 0,
        ttftMs: 0,
        ttftSteps: 0,
        firstTtft: null,
        decodeMs: 0,
        decodeTokens: 0,
        startTime: null,
        endTime: null,
        openStep: null,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 0,
          attempts: 0,
          readAll: true,
          writeAll: true,
          reasoningAll: true,
          any: false,
        },
      }
    }

    function accumulateUsage(stats, usage) {
      const known = readUsage(usage)
      if (known === null) return
      const bucket = stats.usage
      bucket.any = true
      bucket.attempts += 1
      if (known.input !== undefined) bucket.input += known.input
      if (known.output !== undefined) bucket.output += known.output
      if (known.cacheRead === undefined) bucket.readAll = false
      else bucket.cacheRead += known.cacheRead
      if (known.cacheWrite === undefined) bucket.writeAll = false
      else bucket.cacheWrite += known.cacheWrite
      if (known.reasoning === undefined) bucket.reasoningAll = false
      else bucket.reasoning += known.reasoning
    }

    /**
     * Fold the whole Session event window in one pass.
     *
     * Mirrors the shipped `sessionStats` projection per Turn, and additionally
     * indexes which Turn owns each finalized assistant message so the icon-row
     * seat can address its own Turn. Results are cached per window revision —
     * every mounted Turn pill reads the same fold.
     * @param entries - the Session event window entries.
     * @returns per-Turn readings plus the message-to-Turn index.
     */
    function foldWindow(entries) {
      const turns = new Map()
      const messageTurns = new Map()
      const get = turn => {
        let stats = turns.get(turn)
        if (stats === undefined) {
          stats = emptyTurn(turn)
          turns.set(turn, stats)
        }
        return stats
      }
      for (const entry of entries) {
        const event = entry === null || entry === undefined ? undefined : entry.event
        if (event === null || event === undefined || typeof event.type !== 'string') continue
        const data = event.data
        if (data === null || typeof data !== 'object') continue
        switch (event.type) {
          case 'turn/start': {
            get(data.turn).startTime = event.time
            break
          }
          case 'turn/end': {
            get(data.turn).endTime = event.time
            break
          }
          case 'step/start': {
            const stats = get(data.turn)
            stats.openStep = { step: data.step, startTime: event.time, firstTokenTime: null }
            break
          }
          case 'step/end': {
            const stats = get(data.turn)
            stats.steps += 1
            stats.openStep = null
            break
          }
          case 'assistant/live-chunk': {
            const stats = get(data.turn)
            const open = stats.openStep
            if (open === null || open.step !== data.step) break
            if (open.firstTokenTime === null && isTokenDeltaChunk(data.chunk)) {
              open.firstTokenTime = event.time
            }
            break
          }
          case 'assistant/attempt': {
            const stats = get(data.turn)
            const open = stats.openStep
            if (open === null || open.step !== data.step || open.firstTokenTime !== null) break
            const first = assistantStreamFirstTokenTime(data.stream)
            if (first !== undefined) open.firstTokenTime = first
            break
          }
          case 'assistant/message': {
            const stats = get(data.turn)
            const id = data.message === undefined || data.message === null ? undefined : data.message.id
            if (typeof id === 'string' && !messageTurns.has(id)) messageTurns.set(id, data.turn)
            const usage = data.usage ?? lastStreamUsage(data.stream)
            const open = stats.openStep
            if (open === null || open.step !== data.step) {
              // Window may have truncated step/start; still record usage if present.
              accumulateUsage(stats, usage)
              break
            }
            const streamFirst = assistantStreamFirstTokenTime(data.stream)
            const firstToken = open.firstTokenTime !== null
              ? open.firstTokenTime
              : (streamFirst === undefined ? null : streamFirst)
            stats.llmMs += Math.max(0, event.time - open.startTime)
            if (firstToken !== null) {
              const ttft = Math.max(0, firstToken - open.startTime)
              stats.ttftMs += ttft
              stats.ttftSteps += 1
              if (stats.firstTtft === null) stats.firstTtft = ttft
              const known = readUsage(usage)
              const outputTokens = known !== null && known.output !== undefined ? known.output : null
              if (outputTokens !== null) {
                stats.decodeMs += Math.max(0, event.time - firstToken)
                stats.decodeTokens += outputTokens
              }
            }
            accumulateUsage(stats, usage)
            stats.openStep = null
            break
          }
          default:
            break
        }
      }
      return { turns, messageTurns }
    }

    const windowCache = new WeakMap()

    /**
     * Cached fold of one window revision.
     * @param entries - the Session event window entries.
     * @returns the shared fold result for that array identity.
     */
    function foldWindowCached(entries) {
      if (!Array.isArray(entries) || entries.length === 0) return EMPTY_WINDOW
      let cached = windowCache.get(entries)
      if (cached === undefined) {
        cached = foldWindow(entries)
        windowCache.set(entries, cached)
      }
      return cached
    }

    /**
     * Turn raw readings into display values, resolving the live clock.
     * @param stats - one Turn's folded readings.
     * @param now - reference instant for an unfinished Turn.
     * @returns display readings, or null without a Turn.
     */
    function toReading(stats, now) {
      if (stats === null || stats === undefined) return null
      const running = stats.endTime === null
      const endTime = stats.endTime !== null ? stats.endTime : (running ? now : null)
      const elapsedMs = stats.startTime !== null && endTime !== null
        ? Math.max(0, endTime - stats.startTime)
        : (stats.llmMs > 0 ? stats.llmMs : null)
      const bucket = stats.usage
      const cacheRead = bucket.any && bucket.readAll && bucket.attempts > 0 ? bucket.cacheRead : null
      const cacheWrite = bucket.any && bucket.writeAll && bucket.attempts > 0 ? bucket.cacheWrite : null
      const reasoning = bucket.any && bucket.reasoningAll && bucket.attempts > 0 ? bucket.reasoning : null
      return {
        turn: stats.turn,
        steps: stats.steps,
        running,
        elapsedMs,
        modelMs: stats.llmMs > 0 ? stats.llmMs : null,
        firstTtft: stats.firstTtft,
        avgTtft: stats.ttftSteps > 0 ? stats.ttftMs / stats.ttftSteps : null,
        rate: stats.decodeMs > 0 && stats.decodeTokens > 0 ? (stats.decodeTokens / stats.decodeMs) * 1000 : null,
        usage: bucket.any
          ? {
            input: bucket.input,
            output: bucket.output,
            cacheRead,
            cacheWrite,
            reasoning,
            promptTokens: bucket.input + (cacheRead ?? 0) + (cacheWrite ?? 0),
          }
          : null,
      }
    }

    /**
     * The segments the pill reads out, in reading order.
     * @param reading - display readings.
     * @param d - active-locale labels.
     * @returns segments, possibly empty.
     */
    function pillSegments(reading, d) {
      const segments = []
      const head = []
      if (reading.elapsedMs !== null) head.push(formatDuration(reading.elapsedMs))
      if (reading.firstTtft !== null) head.push(d.firstToken(formatDuration(reading.firstTtft)))
      if (reading.rate !== null) head.push(d.speed(formatRate(reading.rate)))
      if (head.length > 0) segments.push(`${d.turnTag} ${head.join(' · ')}`)
      else segments.push(`${d.turnTag} ${d.generating}`)
      const usage = reading.usage
      if (usage !== null) {
        segments.push(d.input(formatTokens(usage.input)))
        segments.push(d.output(formatTokens(usage.output)))
        const hit = cacheHitPercent(usage.cacheRead, usage.promptTokens)
        if (hit !== null) segments.push(d.cacheHit(`${hit}%`))
      }
      return segments
    }

    /** Multi-line reading for the native hover tooltip. */
    function detailText(reading, d) {
      const lines = []
      const head = [d.turnNo(reading.turn)]
      if (reading.steps > 0) head.push(d.steps(reading.steps))
      lines.push(head.join(' · '))
      if (reading.elapsedMs !== null) lines.push(d.took(formatDuration(reading.elapsedMs)))
      if (reading.modelMs !== null
        && (reading.elapsedMs === null || reading.elapsedMs - reading.modelMs > 500)) {
        lines.push(d.modelTime(formatDuration(reading.modelMs)))
      }
      if (reading.firstTtft !== null) lines.push(d.firstToken(formatDuration(reading.firstTtft)))
      if (reading.avgTtft !== null && reading.firstTtft !== null
        && Math.abs(reading.avgTtft - reading.firstTtft) > 200) {
        lines.push(d.firstTokenAvg(formatDuration(reading.avgTtft)))
      }
      if (reading.rate !== null) lines.push(d.speed(formatRate(reading.rate)))
      const usage = reading.usage
      if (usage !== null) {
        lines.push(d.input(formatTokens(usage.input)))
        if (usage.cacheRead !== null) lines.push(d.cacheReadTag(formatTokens(usage.cacheRead)))
        if (usage.cacheWrite !== null && usage.cacheWrite > 0) {
          lines.push(d.cacheWriteTag(formatTokens(usage.cacheWrite)))
        }
        const isZh = d === DICT.zh
        const openP = isZh ? '（' : ' ('
        const closeP = isZh ? '）' : ')'
        const outputLine = usage.reasoning !== null && usage.reasoning > 0
          ? `${d.output(formatTokens(usage.output))}${openP}${d.reasoning(formatTokens(usage.reasoning))}${closeP}`
          : d.output(formatTokens(usage.output))
        lines.push(outputLine)
        const hit = cacheHitPercent(usage.cacheRead, usage.promptTokens)
        if (hit !== null) lines.push(d.cacheHit(`${hit}%`))
      }
      return lines.join('\n')
    }

    // --- localisation ------------------------------------------------------

    /**
     * Active-locale labels, re-read whenever the locale service publishes.
     * @param locale - the Client locale service.
     * @returns labels for the active language, falling back to English.
     */
    function useDict(locale) {
      const [, bump] = React.useState(0)
      React.useEffect(() => {
        if (!locale || typeof locale.subscribe !== 'function') return undefined
        return locale.subscribe(() => { bump(value => value + 1) })
      }, [locale])
      let active = 'en'
      try {
        active = String(locale.getLocale().active || 'en')
      } catch {
        active = 'en'
      }
      if (DICT[active]) return DICT[active]
      return active.toLowerCase().startsWith('zh') ? DICT.zh : DICT.en
    }

    /**
     * Live view of one Session's event window.
     *
     * The binding is resolved on every render rather than memoized: it is a
     * plain lookup over the retained scopes and returns the same object, so a
     * Session whose binding appears after this entry mounted still starts the
     * subscription instead of reading an empty window forever.
     * @param sessions - the Client sessions service.
     * @param sessionId - the viewed Session.
     * @returns the current window entries, or an empty list without a binding.
     */
    // Shared per-eventSource subscription so dozens of mounted pills do not
    // independently subscribe and re-fold the whole event window per token chunk.
    const sourceStores = new WeakMap()

    function getSourceStore(source) {
      let store = sourceStores.get(source)
      if (store === undefined) {
        const listeners = new Set()
        let currentFold = foldWindowCached(source.getSnapshot()?.entries)
        let unsub = null
        const notify = () => {
          currentFold = foldWindowCached(source.getSnapshot()?.entries)
          for (const listener of listeners) listener(currentFold)
        }
        store = {
          getFold: () => currentFold,
          subscribe(listener) {
            listeners.add(listener)
            if (unsub === null) {
              unsub = source.subscribe(notify)
            }
            return () => {
              listeners.delete(listener)
              if (listeners.size === 0 && unsub !== null) {
                unsub()
                unsub = null
              }
            }
          },
        }
        sourceStores.set(source, store)
      }
      return store
    }

    function readingKey(stats) {
      if (stats === null || stats === undefined) return ''
      const u = stats.usage
      return [
        stats.turn, stats.steps, stats.llmMs, stats.ttftMs, stats.ttftSteps,
        stats.firstTtft, stats.decodeMs, stats.decodeTokens, stats.startTime, stats.endTime,
        u.input, u.output, u.cacheRead, u.cacheWrite, u.reasoning, u.attempts,
        u.readAll, u.writeAll, u.reasoningAll, u.any,
      ].join('|')
    }

    function useTurnReading(sessions, sessionId, messageId) {
      let binding
      if (sessions && sessionId !== undefined && sessionId !== null) {
        try {
          binding = sessions.binding(sessionId)
        } catch {
          binding = undefined
        }
      }
      const computeStats = fold => {
        if (!fold || messageId === undefined) return null
        const turn = fold.messageTurns.get(messageId)
        return turn === undefined ? null : (fold.turns.get(turn) || null)
      }
      const [stats, setStats] = React.useState(() => {
        if (binding === undefined) return null
        return computeStats(foldWindowCached(binding.eventSource.getSnapshot()?.entries))
      })
      const keyRef = React.useRef(readingKey(stats))
      React.useEffect(() => {
        if (binding === undefined) {
          keyRef.current = ''
          setStats(null)
          return undefined
        }
        const store = getSourceStore(binding.eventSource)
        const sync = fold => {
          const next = computeStats(fold)
          const nextKey = readingKey(next)
          if (nextKey !== keyRef.current) {
            keyRef.current = nextKey
            setStats(next ? { ...next, usage: { ...next.usage } } : null)
          }
        }
        sync(store.getFold())
        return store.subscribe(sync)
      }, [binding, messageId])
      return React.useMemo(() => toReading(stats, Date.now()), [stats])
    }

    // --- chrome shared with the shipped Turn-usage pill ---------------------

    /** The shipped `TurnUsagePanel` `.root`, ordered to the end of the icon row. */
    const rootStyle = {
      display: 'inline-flex',
      minWidth: 0,
      // The slot seats plugin actions between the copy and branch controls; the
      // readings belong after the trailing usage and clock cluster instead, so
      // the row keeps one intact icon group. `order` reorders this flex item
      // without moving the official nodes.
      order: 99,
    }

    /** The shipped `TurnUsagePanel` `.trigger` metrics. */
    const triggerStyle = {
      display: 'inline-flex',
      alignItems: 'center',
      gap: '4px',
      minWidth: 0,
      maxWidth: '100%',
      boxSizing: 'border-box',
      height: 'calc(28px + var(--dsh-content-font-delta, 0px))',
      padding: '6px 8px',
      border: 'none',
      borderRadius: 'var(--dsw-radius-sm)',
      background: 'transparent',
      color: 'var(--dsw-alias-label-tertiary)',
      fontFamily: 'inherit',
      fontSize: 'calc(var(--dsh-content-font-size-secondary, 13px) - 1px)',
      fontVariantNumeric: 'tabular-nums',
      lineHeight: 'calc(24px + var(--dsh-content-font-delta, 0px))',
      whiteSpace: 'nowrap',
      cursor: 'default',
    }

    /** The shipped `.label`: shrink with an ellipsis instead of overflowing. */
    const labelStyle = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }

    const sepStyle = { color: 'var(--dsw-alias-separator-primary)', margin: '0 4px' }

    // --- the pill ----------------------------------------------------------

    /**
     * This Turn's readings, seated beside the shipped Turn-usage pill.
     * @param props - slot props: the message identity, injected services, the Session identity and the locale seat.
     * @returns the pill, or null before this Turn reports anything to read.
     */
    const TurnStatsAction = React.memo(function TurnStatsAction(props) {
      const d = useDict(props.locale)
      const reading = useTurnReading(props.sessionService, props.sessionId, props.messageId)
      if (reading === null || reading.steps === 0) return null

      const segments = pillSegments(reading, d)
      if (segments.length === 0) return null
      const children = []
      segments.forEach((segment, index) => {
        if (index > 0) {
          children.push(h('span', { key: `sep-${index}`, style: sepStyle, 'aria-hidden': true }, '·'))
        }
        children.push(h('span', { key: `part-${index}` }, segment))
      })

      return h('span', { style: rootStyle, 'data-turn-stats': 'turn' },
        h('span', { style: triggerStyle, title: detailText(reading, d) },
          h('span', { style: labelStyle }, children)))
    })

    class TurnStatsBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { failed: false }
      }
      static getDerivedStateFromError() {
        return { failed: true }
      }
      render() {
        return this.state.failed ? null : this.props.children
      }
    }

    // --- plugin ------------------------------------------------------------

    return {
      inject: ['slots', 'locale', 'sessions'],
      apply(ctx) {
        const locale = typeof ctx.get === 'function' ? ctx.get('locale') : ctx.locale
        const sessionService = typeof ctx.get === 'function' ? ctx.get('sessions') : ctx.sessions
        const decorate = component => props => h(
          TurnStatsBoundary,
          null,
          h(component, { ...props, locale, sessionService }),
        )
        ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
          name: 'conversation.chat.assistant-actions',
          id: 'turn-stats',
          order: 0,
        }, decorate(TurnStatsAction)))
      },
      _test: {
        runFirstTokenTime,
        formatTokens,
        formatDuration,
        foldWindow,
        toReading,
        pillSegments,
        detailText,
        DICT,
      },
    }
  },
})
