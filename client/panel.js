// dsh-job-watch — Web client half.
// Lives in the conversation View tab row, next to "Chat / Trace / Stats".
// Data: jobWatch/snapshot (polled) and jobWatch/kill (on demand).
window.__ModuleLoader__.load({
  id: 'dsh-job-watch',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const EN = {
      label: 'Jobs',
      title: 'Background jobs',
      subtitle: 'Output rate and silence per job. "No output" is measured, not guessed: a command that prints nothing looks the same as a hung one.',
      live: 'Live',
      paused: 'Paused',
      refresh: 'Refresh',
      updated: 'updated',
      colJob: 'Job',
      colState: 'State',
      colElapsed: 'Elapsed',
      colOutput: 'Output',
      colRate: 'Output rate',
      colIdle: 'Last output',
      colActions: '',
      running: 'running',
      stopping: 'stopping',
      completed: 'completed',
      killed: 'stopped',
      failed: 'failed',
      stalled: 'no output',
      stallHint: 'Nothing printed and the progress label did not change for a while. It may be working silently.',
      rateNote: 'Rate is growth of total output bytes. For a silent download it stays at zero even while the transfer moves.',
      kill: 'Stop',
      killBusy: 'Stopping…',
      killConfirm: 'Stop this job?',
      empty: 'No background jobs right now.',
      emptyHint: 'Long commands started with run_in_background appear here while they run.',
      unavailable: 'The jobs service is not available in this profile.',
      error: 'Error',
      hostPending: 'The Host half is not loaded yet. Restart DSH once after installing this plugin; this page already has the panel, but the RPC service behind it is not registered.',
      jobs: 'jobs',
      peak: 'peak',
      spill: 'spilled to',
    }

    const ZH = {
      label: '任务',
      title: '后台任务',
      subtitle: '每个任务的输出速率与静默时长。「无输出」是测出来的，不是猜的：确实不打印的命令，和卡死的看起来一样。',
      live: '实时',
      paused: '已暂停',
      refresh: '刷新',
      updated: '更新于',
      colJob: '任务',
      colState: '状态',
      colElapsed: '已用',
      colOutput: '输出',
      colRate: '输出速率',
      colIdle: '最后输出',
      colActions: '',
      running: '运行中',
      stopping: '停止中',
      completed: '已完成',
      killed: '已终止',
      failed: '失败',
      stalled: '无输出',
      stallHint: '已经有一段时间既没有新输出，进度标签也没变。它可能只是安静地在干活。',
      rateNote: '速率 = 累计输出字节的增长。静默下载即便在传数据也会显示 0。',
      kill: '终止',
      killBusy: '终止中…',
      killConfirm: '确定终止这个任务？',
      empty: '当前没有后台任务。',
      emptyHint: '用 run_in_background 启动的长命令，在运行期间会出现在这里。',
      unavailable: '当前 profile 没有可用的 jobs 服务。',
      error: '出错',
      hostPending: '宿主侧尚未加载。安装本插件后需要重启一次 DSH：这个页面已经有面板了，但它背后的 RPC 服务还没注册。',
      jobs: '个任务',
      peak: '峰值',
      spill: '溢出到',
    }

    const CSS = [
      '.jw_view { display: flex; flex-direction: column; gap: 12px; padding: 18px 22px 40px; max-width: 1040px; box-sizing: border-box; color: inherit; }',
      '.jw_head h2 { margin: 0 0 4px; font-size: 16px; font-weight: 600; }',
      '.jw_head p { margin: 0; opacity: .7; font-size: 12px; line-height: 1.5; max-width: 720px; }',
      '.jw_bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }',
      '.jw_btn { font: inherit; font-size: 12px; padding: 3px 10px; border-radius: 6px; border: 1px solid rgba(127,127,127,.35); background: transparent; color: inherit; cursor: pointer; }',
      '.jw_btn:hover { background: rgba(127,127,127,.14); }',
      '.jw_btn:disabled { opacity: .45; cursor: default; }',
      '.jw_btn.danger { border-color: rgba(239,68,68,.5); color: #ef4444; }',
      '.jw_meta { font-size: 12px; opacity: .6; }',
      '.jw_table { width: 100%; border-collapse: collapse; font-size: 12.5px; }',
      '.jw_table th { text-align: left; font-weight: 600; opacity: .6; padding: 6px 8px; border-bottom: 1px solid rgba(127,127,127,.25); white-space: nowrap; }',
      '.jw_table td { padding: 7px 8px; border-bottom: 1px solid rgba(127,127,127,.13); vertical-align: middle; }',
      '.jw_row:hover td { background: rgba(127,127,127,.07); }',
      '.jw_row.stalled td { background: rgba(249,115,22,.10); }',
      '.jw_name { font-weight: 500; }',
      '.jw_kind { opacity: .5; font-size: 11px; margin-left: 6px; }',
      '.jw_prog { opacity: .7; font-size: 11px; margin-top: 2px; }',
      '.jw_state { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }',
      '.jw_dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }',
      '.jw_dot.running { color: #22c55e; }',
      '.jw_dot.stopping { color: #eab308; }',
      '.jw_dot.completed { color: #38bdf8; }',
      '.jw_dot.killed { color: #94a3b8; }',
      '.jw_dot.failed { color: #ef4444; }',
      '.jw_dot.stalled { color: #f97316; }',
      '.jw_rate { display: flex; align-items: center; gap: 8px; white-space: nowrap; }',
      '.jw_spark { color: #38bdf8; flex: 0 0 auto; }',
      '.jw_spark.stalled { color: #f97316; }',
      '.jw_num { font-variant-numeric: tabular-nums; }',
      '.jw_idle.bad { color: #f97316; font-weight: 600; }',
      '.jw_badge { font-size: 10.5px; padding: 1px 6px; border-radius: 999px; border: 1px solid rgba(249,115,22,.6); color: #f97316; white-space: nowrap; }',
      '.jw_empty { padding: 22px 4px; font-size: 13px; opacity: .75; }',
      '.jw_empty small { display: block; margin-top: 6px; opacity: .8; }',
      '.jw_err { padding: 10px 12px; border-radius: 8px; background: rgba(239,68,68,.12); color: #ef4444; font-size: 12.5px; }',
      '.jw_note { font-size: 11.5px; opacity: .55; line-height: 1.5; }',
    ].join('\n')

    function makeT(ctx) {
      return function t(key, fallback) {
        let id = 'en'
        try {
          // LocaleSnapshot has `active` (not `id`); the old `.id` read was always
          // undefined, which pinned every panel to English.
          const snap = typeof ctx.locale.getLocale === 'function' ? ctx.locale.getLocale() : ctx.locale.getSnapshot()
          id = String((snap && (snap.active || snap.id || snap.locale)) || id)
        } catch {}
        const dict = String(id).toLowerCase().startsWith('zh') ? ZH : EN
        return dict[key] || fallback || key
      }
    }

    function makeApi(ctx) {
      function call(method, args) {
        return ctx.connection.rpc.call('/api', 'jobWatch/' + method, { args: args || {} }).then(
          function (response) {
            if (response && response.ok) return response.value
            const message = response && response.error ? response.error.message : 'job watch remote call failed'
            const error = new Error(message)
            error.code = response && response.error ? response.error.code : 'REMOTE_FAILED'
            throw error
          },
          function (failure) {
            // A 404 means the Host half never registered the namespace — usually the
            // package was installed but the process still runs the previous module
            // generation. Say that instead of showing a raw transport error.
            const text = String((failure && failure.message) || failure || '')
            if (/404/.test(text)) {
              const error = new Error(text)
              error.code = 'HOST_NOT_LOADED'
              throw error
            }
            throw failure
          },
        )
      }
      return {
        snapshot: function () {
          return call('snapshot', {})
        },
        kill: function (jobId) {
          return call('kill', { jobId: jobId })
        },
      }
    }

    function formatBytes(bytes) {
      const n = Math.max(0, Number(bytes) || 0)
      if (n < 1024) return Math.round(n) + ' B'
      const units = ['KB', 'MB', 'GB', 'TB']
      let value = n / 1024
      let unit = 0
      while (value >= 1024 && unit < units.length - 1) {
        value /= 1024
        unit += 1
      }
      return (value >= 100 ? Math.round(value) : value.toFixed(1)) + ' ' + units[unit]
    }

    function formatDuration(ms) {
      const total = Math.max(0, Math.round((Number(ms) || 0) / 1000))
      const hours = Math.floor(total / 3600)
      const minutes = Math.floor((total % 3600) / 60)
      const seconds = total % 60
      const pad = function (n) { return String(n).padStart(2, '0') }
      return hours > 0 ? hours + ':' + pad(minutes) + ':' + pad(seconds) : pad(minutes) + ':' + pad(seconds)
    }

    function formatIdle(ms) {
      const seconds = Math.max(0, Math.round((Number(ms) || 0) / 1000))
      if (seconds < 60) return seconds + 's'
      const minutes = Math.floor(seconds / 60)
      const rest = seconds % 60
      if (minutes < 60) return rest > 0 ? minutes + 'm ' + rest + 's' : minutes + 'm'
      return Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm'
    }

    function Spark(props) {
      const series = Array.isArray(props.series) ? props.series : []
      const width = 74
      const height = 16
      if (series.length < 2) return h('span', { className: 'jw_meta' }, '—')
      const max = Math.max(Number(props.peak) || 0, 1)
      const step = width / (series.length - 1)
      const points = series
        .map(function (value, index) {
          return (index * step).toFixed(1) + ',' + (height - (value / max) * height).toFixed(1)
        })
        .join(' ')
      return h(
        'svg',
        { width: width, height: height, viewBox: '0 0 ' + width + ' ' + height, className: 'jw_spark' + (props.stalled ? ' stalled' : ''), 'aria-hidden': 'true' },
        h('polyline', { points: points, fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinejoin: 'round' }),
      )
    }

    function Panel(props) {
      const api = props.api
      const t = props.t
      const [data, setData] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [paused, setPaused] = React.useState(false)
      const [killing, setKilling] = React.useState(null)
      const [updatedAt, setUpdatedAt] = React.useState(0)

      const load = React.useCallback(function () {
        return api
          .snapshot()
          .then(function (value) {
            setData(value)
            setError(null)
            setUpdatedAt(Date.now())
            return value
          })
          .catch(function (failure) {
            setError({ code: failure && failure.code, message: (failure && failure.message) || String(failure) })
            return null
          })
      }, [api])

      // The panel polls at 1 Hz regardless of the host's sampling interval: the
      // host derives the rate from its own ticks, so a faster client would only
      // re-read the same snapshot.
      React.useEffect(function () {
        if (paused) return undefined
        let alive = true
        let timer = null
        const tick = function () {
          if (!alive) return
          load().then(function () {
            if (alive) timer = setTimeout(tick, 1000)
          })
        }
        tick()
        return function () {
          alive = false
          if (timer) clearTimeout(timer)
        }
      }, [paused, load])

      const kill = function (job) {
        if (!window.confirm(t('killConfirm'))) return
        setKilling(job.id)
        api
          .kill(job.id)
          .then(function () {
            return load()
          })
          .catch(function () {})
          .then(function () {
            setKilling(null)
          })
      }

      const jobs = (data && data.jobs) || []
      const statusLabel = function (job) {
        if (job.stalled) return t('stalled')
        return t(job.status, job.status)
      }

      return h(
        'div',
        { className: 'jw_view' },
        h('div', { className: 'jw_head' }, h('h2', null, t('title')), h('p', null, t('subtitle'))),
        h(
          'div',
          { className: 'jw_bar' },
          h(
            'button',
            { className: 'jw_btn', type: 'button', onClick: function () { setPaused(function (value) { return !value }) } },
            paused ? t('paused') : t('live'),
          ),
          h('button', { className: 'jw_btn', type: 'button', onClick: function () { load() } }, t('refresh')),
          h('span', { className: 'jw_meta' }, data ? jobs.length + ' ' + t('jobs') + ' · ' + t('updated') + ' ' + new Date(updatedAt).toLocaleTimeString() : ''),
        ),
        error
          ? h(
              'div',
              { className: 'jw_err' },
              error.code === 'HOST_NOT_LOADED' ? t('hostPending') : t('error') + ': ' + error.message,
            )
          : null,
        data && !data.available ? h('div', { className: 'jw_empty' }, t('unavailable'), data.reason ? h('small', null, data.reason) : null) : null,
        data && data.available && jobs.length === 0 ? h('div', { className: 'jw_empty' }, t('empty'), h('small', null, t('emptyHint'))) : null,
        data && jobs.length > 0
          ? h(
              'table',
              { className: 'jw_table' },
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  h('th', null, t('colJob')),
                  h('th', null, t('colState')),
                  h('th', null, t('colElapsed')),
                  h('th', null, t('colOutput')),
                  h('th', null, t('colRate')),
                  h('th', null, t('colIdle')),
                  h('th', null, t('colActions')),
                ),
              ),
              h(
                'tbody',
                null,
                jobs.map(function (job) {
                  return h(
                    'tr',
                    { key: job.id, className: 'jw_row' + (job.stalled ? ' stalled' : '') },
                    h(
                      'td',
                      null,
                      h('div', { className: 'jw_name' }, job.label, job.kind ? h('span', { className: 'jw_kind' }, job.kind) : null),
                      job.progress ? h('div', { className: 'jw_prog' }, job.progress) : null,
                    ),
                    h(
                      'td',
                      null,
                      h(
                        'span',
                        { className: 'jw_state', title: job.stalled ? t('stallHint') : '' },
                        h('span', { className: 'jw_dot ' + (job.stalled ? 'stalled' : job.status) }),
                        job.stalled ? h('span', { className: 'jw_badge' }, statusLabel(job)) : h('span', null, statusLabel(job)),
                      ),
                    ),
                    h('td', { className: 'jw_num' }, formatDuration(job.elapsedMs)),
                    h('td', { className: 'jw_num' }, formatBytes(job.bytes)),
                    h(
                      'td',
                      null,
                      h(
                        'div',
                        { className: 'jw_rate' },
                        h('span', { className: 'jw_num' }, job.rateBps > 0 ? formatBytes(job.rateBps) + '/s' : '0 B/s'),
                        h(Spark, { series: job.series, peak: job.peakBps, stalled: job.stalled }),
                      ),
                    ),
                    h('td', null, h('span', { className: 'jw_idle' + (job.stalled ? ' bad' : '') }, formatIdle(job.idleMs))),
                    h(
                      'td',
                      null,
                      job.running
                        ? h(
                            'button',
                            { className: 'jw_btn danger', type: 'button', disabled: killing === job.id, onClick: function () { kill(job) } },
                            killing === job.id ? t('killBusy') : t('kill'),
                          )
                        : null,
                    ),
                  )
                }),
              ),
            )
          : null,
        h('p', { className: 'jw_note' }, t('rateNote')),
      )
    }

    return {
      inject: ['slots', 'connection', 'locale'],
      apply(ctx) {
        const style = document.createElement('style')
        style.dataset.plugin = 'dsh-job-watch'
        style.textContent = CSS
        document.head.appendChild(style)
        ctx.effect(function () {
          return function () {
            style.remove()
          }
        })

        const t = makeT(ctx)
        const api = makeApi(ctx)

        ctx.slots.inject('conversation.view', function () {
          return ctx.slots.register(
            {
              name: 'conversation.view',
              id: 'job-watch',
              order: 60,
              label: function () {
                return t('label', 'Jobs')
              },
              inject: function () {
                return { api: api, t: t }
              },
            },
            Panel,
          )
        })
      },
    }
  },
})
