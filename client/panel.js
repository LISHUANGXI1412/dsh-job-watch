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
      killFailed: 'Stop failed: ',
      empty: 'No background jobs right now.',
      emptyHint: 'Long commands started with run_in_background appear here while they run.',
      emptyFiltered: 'No jobs with a quantifiable progress label right now.',
      emptyFilteredHint: 'Only jobs whose progress label parses into a fraction (12/900, 45%, 3/8 pages) are listed; other background jobs are hidden.',
      hidden: 'hidden (no quantifiable progress): ',
      unavailable: 'The jobs service is not available in this profile.',
      error: 'Error',
      jobServiceError: 'Job service call failed: ',
      hostPending: 'The Host half is not loaded yet. Restart DSH once after installing this plugin; this page already has the panel, but the RPC service behind it is not registered.',
      jobs: 'jobs',
      peak: 'peak',
      spill: 'spilled to',
      // Alerts + thresholds
      settingsLabel: 'Job watch',
      thresholds: 'Alert thresholds',
      thresholdStall: 'stall',
      thresholdRate: 'low rate',
      thresholdEta: 'slow ETA',
      thresholdSustain: 'sustained for',
      autoKillOn: 'auto-stop ON',
      autoKillOff: 'auto-stop OFF',
      notifyOn: 'notify AI ON',
      notifyOff: 'notify AI OFF',
      alertsTitle: 'Recent alerts',
      alertsEmpty: 'No alerts yet.',
      alertRuleStalled: 'stalled',
      alertRuleLowRate: 'low rate',
      alertRuleSlowEta: 'slow ETA',
      alertIdle: 'no output for',
      alertRate: 'average',
      alertPeak: 'peak',
      fullCommand: 'Full command',
      expandCommand: 'Show the full command',
      collapseCommand: 'Collapse the command',
      alertBelow: 'below',
      alertEta: 'estimated',
      alertAbove: 'above',
      alertFraction: 'progress',
      alertAutoKilled: 'stopped automatically',
      alertNotKilled: 'not stopped, notice only',
      alertAt: 'at',
      // Settings section
      settingsIntro: 'These thresholds decide when a background job counts as stalled, too slow, or too far from finishing. A rule only fires when its condition holds continuously, so a moment of network jitter cannot stop a healthy job.',
      settingsDefaults: 'Defaults',
      settingsRanges: 'Allowed range',
      settingsFile: 'Saved to',
      settingsSave: 'Save',
      settingsSaving: 'Saving…',
      settingsSaved: 'Saved',
      settingsSaveFailed: 'Save failed',
      settingsFileError: 'The settings file could not be read or saved. The values below may not be the saved ones (defaults when reading failed).',
      settingsReset: 'Reset to defaults',
      settingsClamped: 'Out-of-range values are clamped to the allowed range and the panel shows what was stored.',
      settingsAutoKill: 'Auto-stop jobs when an alert fires',
      settingsAutoKillHint: 'Off by default. Output bytes are not download bytes, so a silent but healthy transfer looks exactly like a dead one; a wrong auto-stop throws away work.',
      settingsNotify: 'Tell the AI on its next step',
      settingsNotifyHint: 'Injects one short message per alert into the next agent step. It is delivered once per session and never when no alert is pending.',
      settingsRelative: 'Only alert on a drop relative to the job\'s own peak',
      settingsRelativeHint: 'On by default. A job that was always slow (one short line per second) is healthy, so the low-rate rule needs the job to have reached 4 × the rate floor before it counts a collapse. Turn this off for the old absolute threshold.',
      settingsStall: 'Stalled after (ms of silence)',
      settingsStallHint: 'A running job that printed nothing and changed no progress label for this long counts as stalled.',
      settingsMinRate: 'Minimum output rate (bytes/s)',
      settingsMinRateHint: 'Average output rate below this value counts as too slow. 0 disables the rule.',
      settingsLowRate: 'Sustain window (ms)',
      settingsLowRateHint: 'How long the low rate, or the too-long estimate, must hold before a rule fires.',
      settingsMaxEta: 'Maximum estimated remaining time (ms)',
      settingsMaxEtaHint: 'Needs a parseable progress label such as 12/900, 45% or 3/8 pages.',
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
      killFailed: '终止失败：',
      empty: '当前没有后台任务。',
      emptyHint: '用 run_in_background 启动的长命令，在运行期间会出现在这里。',
      emptyFiltered: '当前没有能量化进度的任务。',
      emptyFilteredHint: '只列出进度标签能解析出比例的后台任务（如 12/900、45%、3/8 pages）；其余后台任务已隐藏。',
      hidden: '已隐藏（无法量化进度）：',
      unavailable: '当前 profile 没有可用的 jobs 服务。',
      error: '出错',
      jobServiceError: '任务服务调用失败：',
      hostPending: '宿主侧尚未加载。安装本插件后需要重启一次 DSH：这个页面已经有面板了，但它背后的 RPC 服务还没注册。',
      jobs: '个任务',
      peak: '峰值',
      spill: '溢出到',
      // 警报与阈值
      settingsLabel: '任务监视',
      thresholds: '警报阈值',
      thresholdStall: '卡死',
      thresholdRate: '低速',
      thresholdEta: '预估过久',
      thresholdSustain: '持续',
      autoKillOn: '自动中止：开',
      autoKillOff: '自动中止：关',
      notifyOn: '告知 AI：开',
      notifyOff: '告知 AI：关',
      alertsTitle: '近期警报',
      alertsEmpty: '暂时没有警报。',
      alertRuleStalled: '卡死',
      alertRuleLowRate: '低速',
      alertRuleSlowEta: '预估过久',
      alertIdle: '无输出',
      alertRate: '平均速率',
      alertPeak: '峰值',
      fullCommand: '完整命令',
      expandCommand: '展开完整命令',
      collapseCommand: '收起命令',
      alertBelow: '低于',
      alertEta: '预估剩余',
      alertAbove: '超过',
      alertFraction: '进度',
      alertAutoKilled: '已自动终止',
      alertNotKilled: '仅告知，未终止',
      alertAt: '于',
      // 设置页
      settingsIntro: '这些阈值决定后台任务什么时候算「卡死」「太慢」或「离完成还很远」。规则必须持续满足才触发，所以一时的网络抖动不会终止正常的任务。',
      settingsDefaults: '默认值',
      settingsRanges: '允许范围',
      settingsFile: '保存位置',
      settingsSave: '保存',
      settingsSaving: '保存中…',
      settingsSaved: '已保存',
      settingsSaveFailed: '保存失败',
      settingsFileError: '设置文件读取/保存失败，下面显示的值可能并非已保存的值（读取失败时为默认值）。',
      settingsReset: '恢复默认值',
      settingsClamped: '超出范围的数值会被收进允许范围，面板显示的是实际存下来的值。',
      settingsAutoKill: '警报触发时自动中止任务',
      settingsAutoKillHint: '默认关闭。输出字节不等于下载字节：一个安静但正常的传输看起来和死掉的一模一样，误杀会白扔掉已经完成的工作。',
      settingsNotify: '在下一步告知 AI',
      settingsNotifyHint: '把每条警报作为一条短消息注入下一步的上下文。每个会话只投递一次，没有警报时不动任何消息。',
      settingsRelative: '只按「相对该任务自身峰值」的下滑报警',
      settingsRelativeHint: '默认开启。本来就慢的任务（每秒只打印一行）是正常的，所以低速规则要求该任务曾达到速率门槛的 4 倍，才把随后的下滑当作异常。关闭后退回旧的绝对阈值判定。',
      settingsStall: '静默多久算卡死（毫秒）',
      settingsStallHint: '运行中的任务连续这么久没有新输出、进度标签也没变化，就算卡死。',
      settingsMinRate: '最低输出速率（字节/秒）',
      settingsMinRateHint: '平均输出速率低于这个值算太慢；填 0 表示关闭这条规则。',
      settingsLowRate: '持续窗口（毫秒）',
      settingsLowRateHint: '低速或预估过久要持续满足这么久才会触发。',
      settingsMaxEta: '预估剩余时间的上限（毫秒）',
      settingsMaxEtaHint: '需要能解析出比例的进度标签，例如 12/900、45%、3/8 pages。',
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
      '.jw_name.clickable { cursor: pointer; }',
      '.jw_name.clickable:hover { text-decoration: underline; text-decoration-style: dotted; }',
      '.jw_fullcmd { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 180px; overflow: auto; margin-top: 5px; padding: 6px 8px; border-radius: 6px; background: rgba(127,127,127,.12); font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 11px; line-height: 1.5; }',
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
      '.jw_killerr { color: #ef4444; font-size: 11px; line-height: 1.5; margin-top: 3px; overflow-wrap: anywhere; }',
      '.jw_svcerr { padding: 8px 10px; border-radius: 8px; border: 1px solid rgba(234,179,8,.45); background: rgba(234,179,8,.10); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }',
      '.jw_setterr { display: flex; flex-direction: column; gap: 5px; padding: 10px 12px; border-radius: 8px; border: 1px solid rgba(239,68,68,.45); background: rgba(239,68,68,.10); font-size: 12px; line-height: 1.5; }',
      '.jw_setterr strong { font-weight: 600; color: #ef4444; }',
      '.jw_setterr code { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 11px; opacity: .85; white-space: pre-wrap; overflow-wrap: anywhere; }',
      '.jw_note { font-size: 11.5px; opacity: .55; line-height: 1.5; }',
      '.jw_thresholds { display: flex; gap: 14px; flex-wrap: wrap; font-size: 11.5px; opacity: .75; align-items: center; }',
      '.jw_thresholds b { font-weight: 600; }',
      '.jw_switch { display: inline-flex; align-items: center; gap: 4px; }',
      '.jw_alerts { border: 1px solid rgba(249,115,22,.45); background: rgba(249,115,22,.08); border-radius: 10px; padding: 10px 12px; display: flex; flex-direction: column; gap: 7px; }',
      '.jw_alerts h3 { margin: 0; font-size: 12.5px; font-weight: 600; color: #f97316; }',
      '.jw_alerts.empty { border-color: rgba(127,127,127,.25); background: transparent; }',
      '.jw_alerts.empty h3 { color: inherit; opacity: .6; }',
      '.jw_alert { font-size: 12px; line-height: 1.5; display: flex; gap: 8px; flex-wrap: wrap; align-items: baseline; }',
      '.jw_alert .rule { font-size: 10.5px; padding: 0 6px; border-radius: 999px; border: 1px solid currentColor; opacity: .85; }',
      '.jw_alert .rule.stalled { color: #f97316; }',
      '.jw_alert .rule.lowRate { color: #eab308; }',
      '.jw_alert .rule.slowEta { color: #a855f7; }',
      '.jw_alert .job { font-weight: 500; }',
      '.jw_alert .nums { opacity: .75; font-variant-numeric: tabular-nums; }',
      '.jw_alert .killed { color: #ef4444; font-weight: 600; }',
      '.jw_alert .kept { opacity: .55; }',
      '.jw_settings { display: flex; flex-direction: column; gap: 14px; padding: 18px 22px 40px; max-width: 760px; box-sizing: border-box; color: inherit; }',
      '.jw_settings h2 { margin: 0; font-size: 16px; font-weight: 600; }',
      '.jw_settings p.intro { margin: 0; opacity: .7; font-size: 12px; line-height: 1.6; }',
      '.jw_field { display: flex; flex-direction: column; gap: 3px; }',
      '.jw_field label { font-size: 12.5px; font-weight: 500; }',
      '.jw_field input[type="number"] { font: inherit; font-size: 12.5px; width: 200px; padding: 4px 8px; border-radius: 6px; border: 1px solid rgba(127,127,127,.35); background: transparent; color: inherit; }',
      '.jw_field .hint { font-size: 11.5px; opacity: .6; line-height: 1.5; max-width: 620px; }',
      '.jw_field .meta { font-size: 11px; opacity: .55; font-variant-numeric: tabular-nums; }',
      '.jw_field.toggle { flex-direction: row; align-items: flex-start; gap: 8px; }',
      '.jw_field.toggle input { margin-top: 3px; }',
      '.jw_actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }',
      '.jw_ok { color: #22c55e; font-size: 12px; }',
      '.jw_bad { color: #ef4444; font-size: 12px; }',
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
        getSettings: function () {
          return call('getSettings', {})
        },
        setSettings: function (patch) {
          return call('setSettings', { patch: patch })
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

    function formatBytesRate(bytes) {
      return formatBytes(bytes) + '/s'
    }

    function percent(fraction) {
      const value = Math.max(0, Math.min(1, Number(fraction) || 0)) * 100
      return (value >= 10 ? Math.round(value) : value.toFixed(1)) + '%'
    }

    function ruleLabel(t, rule) {
      if (rule === 'lowRate') return t('alertRuleLowRate', 'low rate')
      if (rule === 'slowEta') return t('alertRuleSlowEta', 'slow ETA')
      return t('alertRuleStalled', 'stalled')
    }

    function alertDetail(t, alert) {
      const evidence = alert.evidence || {}
      if (alert.rule === 'lowRate') {
        return t('alertRate') + ' ' + formatBytesRate(evidence.avgBps) + ' · ' + t('alertPeak') + ' ' + formatBytesRate(evidence.peakBps) + ' · ' + t('alertBelow') + ' ' + formatBytesRate(evidence.thresholdBps) + ' · ' + formatIdle(evidence.windowMs)
      }
      if (alert.rule === 'slowEta') {
        return t('alertEta') + ' ' + formatIdle(evidence.etaMs) + ' ' + t('alertAbove') + ' ' + formatIdle(evidence.thresholdMs) + ' · ' + t('alertFraction') + ' ' + percent(evidence.fraction)
      }
      return t('alertIdle') + ' ' + formatIdle(evidence.idleMs) + ' ≥ ' + formatIdle(evidence.thresholdMs)
    }

    function AlertFeed(props) {
      const t = props.t
      const alerts = Array.isArray(props.alerts) ? props.alerts : []
      if (alerts.length === 0) {
        return h('div', { className: 'jw_alerts empty' }, h('h3', null, t('alertsTitle', 'Recent alerts')), h('span', { className: 'jw_meta' }, t('alertsEmpty', 'No alerts yet.')))
      }
      return h(
        'div',
        { className: 'jw_alerts' },
        h('h3', null, t('alertsTitle', 'Recent alerts') + ' (' + alerts.length + ')'),
        alerts.map(function (alert) {
          return h(
            'div',
            { key: alert.id, className: 'jw_alert' },
            h('span', { className: 'rule ' + alert.rule }, ruleLabel(t, alert.rule)),
            h('span', { className: 'job', title: alert.jobLabelFull || alert.jobLabel || '' }, alert.jobLabel || alert.jobId),
            h('span', { className: 'nums' }, alertDetail(t, alert)),
            h('span', { className: alert.autoKilled ? 'killed' : 'kept' }, alert.autoKilled ? t('alertAutoKilled', 'stopped automatically') : t('alertNotKilled', 'not stopped, notice only')),
            h('span', { className: 'meta' }, t('alertAt', 'at') + ' ' + new Date(alert.at).toLocaleTimeString()),
          )
        }),
      )
    }

    function Thresholds(props) {
      const t = props.t
      const settings = props.settings || {}
      return h(
        'div',
        { className: 'jw_thresholds' },
        h('span', null, t('thresholds', 'Alert thresholds') + ':'),
        h('span', null, t('thresholdStall', 'stall') + ' ', h('b', null, formatIdle(settings.stallAutoKillMs))),
        h('span', null, t('thresholdRate', 'low rate') + ' ', h('b', null, formatBytesRate(settings.minRateBps))),
        h('span', null, t('thresholdSustain', 'sustained for') + ' ', h('b', null, formatIdle(settings.lowRateMs))),
        h('span', null, t('thresholdEta', 'slow ETA') + ' ', h('b', null, formatIdle(settings.maxEtaMs))),
        h('span', { className: 'jw_switch' }, settings.autoKillEnabled ? t('autoKillOn', 'auto-stop ON') : t('autoKillOff', 'auto-stop OFF')),
        h('span', { className: 'jw_switch' }, settings.notifyEnabled ? t('notifyOn', 'notify AI ON') : t('notifyOff', 'notify AI OFF')),
      )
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
      // Last failed stop, keyed by job id: shown inline under that job until the
      // next successful poll clears it. A stop that resolves `{ ok: false }` is a
      // refusal, not a success, and used to be indistinguishable in the UI.
      const [killError, setKillError] = React.useState(null)
      const [expanded, setExpanded] = React.useState(null)
      const [updatedAt, setUpdatedAt] = React.useState(0)

      const load = React.useCallback(function () {
        return api
          .snapshot()
          .then(function (value) {
            setData(value)
            setError(null)
            // A stop failure stays visible long enough to be read: the 1 Hz
            // poll would otherwise clear it within a second.
            setKillError(function (current) {
              if (current && Date.now() - (current.at || 0) < 5000) return current
              return null
            })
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
          .then(function (result) {
            // kill() resolves for both outcomes: `{ ok: true }` when the registry
            // accepted the stop, `{ ok: false, reason }` when it refused or the
            // jobs service was unavailable. Only a transport failure rejects.
            if (result && result.ok === false) {
              setKillError({ id: job.id, at: Date.now(), message: String(result.reason || result.outcome || 'unknown') })
              return null
            }
            setKillError(null)
            return load()
          })
          .catch(function (failure) {
            setKillError({ id: job.id, at: Date.now(), message: (failure && failure.message) || String(failure) })
            return null
          })
          .then(function () {
            setKilling(null)
          })
      }

      const jobs = (data && data.jobs) || []
      const expandedMap = expanded || {}
      const toggleCommand = function (id) {
        setExpanded(function (previous) {
          const next = Object.assign({}, previous)
          if (next[id]) delete next[id]
          else next[id] = true
          return next
        })
      }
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
          h('span', { className: 'jw_meta' }, data ? jobs.length + ' ' + t('jobs') + (data.hiddenCount > 0 ? ' · ' + t('hidden') + data.hiddenCount : '') + ' · ' + t('updated') + ' ' + new Date(updatedAt).toLocaleTimeString() : ''),
        ),
        error
          ? h(
              'div',
              { className: 'jw_err' },
              error.code === 'HOST_NOT_LOADED' ? t('hostPending') : t('error') + ': ' + error.message,
            )
          : null,
        data ? h(Thresholds, { t: t, settings: data.settings || {} }) : null,
        data ? h(AlertFeed, { t: t, alerts: data.alerts || [] }) : null,
        // The Host reports a failed jobs-service call here instead of pretending
        // the list is simply empty; `lastError` is null/absent in the happy path.
        data && data.lastError
          ? h('div', { className: 'jw_svcerr', role: 'status' }, t('jobServiceError', 'Job service call failed: ') + String(data.lastError))
          : null,
        data && !data.available ? h('div', { className: 'jw_empty' }, t('unavailable'), data.reason ? h('small', null, data.reason) : null) : null,
        data && data.available && jobs.length === 0
          ? data.hiddenCount > 0
            ? h('div', { className: 'jw_empty' }, t('emptyFiltered'), h('small', null, t('emptyFilteredHint')))
            : h('div', { className: 'jw_empty' }, t('empty'), h('small', null, t('emptyHint')))
          : null,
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
                      h(
                        'div',
                        {
                          className: 'jw_name clickable',
                          title: (job.label || job.shortLabel || '') + '\n' + t('expandCommand'),
                          role: 'button',
                          tabIndex: 0,
                          onClick: function () { toggleCommand(job.id) },
                          onKeyDown: function (event) {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault()
                              toggleCommand(job.id)
                            }
                          },
                        },
                        job.shortLabel || job.label,
                        job.kind ? h('span', { className: 'jw_kind' }, job.kind) : null,
                      ),
                      expandedMap[job.id] ? h('div', { className: 'jw_fullcmd' }, job.label) : null,
                      job.progress ? h('div', { className: 'jw_prog' }, job.progress) : null,
                      killError && killError.id === job.id
                        ? h('div', { className: 'jw_killerr', role: 'status' }, t('killFailed', 'Stop failed: ') + killError.message)
                        : null,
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

    // Settings → Job watch. Values are milliseconds/bytes per second exactly as
    // the engine uses them; the host clamps whatever is saved and returns the
    // stored value, which is what the form shows after a save.
    const NUMERIC_FIELDS = [
      { key: 'stallAutoKillMs', label: 'settingsStall', hint: 'settingsStallHint', step: 60000 },
      { key: 'minRateBps', label: 'settingsMinRate', hint: 'settingsMinRateHint', step: 1024 },
      { key: 'lowRateMs', label: 'settingsLowRate', hint: 'settingsLowRateHint', step: 30000 },
      { key: 'maxEtaMs', label: 'settingsMaxEta', hint: 'settingsMaxEtaHint', step: 60000 },
    ]

    const TOGGLE_FIELDS = [
      { key: 'relativeOnly', label: 'settingsRelative', hint: 'settingsRelativeHint' },
      { key: 'autoKillEnabled', label: 'settingsAutoKill', hint: 'settingsAutoKillHint' },
      { key: 'notifyEnabled', label: 'settingsNotify', hint: 'settingsNotifyHint' },
    ]

    function SettingsSection(props) {
      const api = props.api
      const t = props.t
      const [state, setState] = React.useState(null)
      const [draft, setDraft] = React.useState(null)
      const [status, setStatus] = React.useState(null)

      const load = React.useCallback(function () {
        return api
          .getSettings()
          .then(function (value) {
            setState(value)
            setDraft(value.settings)
            setStatus(null)
          })
          .catch(function (failure) {
            setStatus({ kind: 'error', message: (failure && failure.message) || String(failure) })
          })
      }, [api])

      React.useEffect(function () {
        load()
      }, [load])

      const setField = function (key, value) {
        setDraft(function (previous) {
          const next = Object.assign({}, previous)
          next[key] = value
          return next
        })
        setStatus(null)
      }

      const save = function () {
        if (!draft) return
        const payload = {}
        for (const field of NUMERIC_FIELDS) payload[field.key] = draft[field.key]
        for (const field of TOGGLE_FIELDS) payload[field.key] = !!draft[field.key]
        setStatus({ kind: 'saving' })
        api
          .setSettings(payload)
          .then(function (result) {
            setState(function (previous) {
              return Object.assign({}, previous, { settings: result.settings, error: result.error })
            })
            setDraft(result.settings)
            setStatus(result.saved ? { kind: 'saved' } : { kind: 'error', message: result.error })
          })
          .catch(function (failure) {
            setStatus({ kind: 'error', message: (failure && failure.message) || String(failure) })
          })
      }

      if (!state || !draft) {
        return h(
          'div',
          { className: 'jw_settings' },
          h('h2', null, t('settingsLabel', 'Job watch')),
          h('p', { className: 'intro' }, status && status.kind === 'error' ? t('error') + ': ' + status.message : '…'),
        )
      }

      const ranges = state.ranges || {}
      const defaults = state.defaults || {}
      const nodes = []
      for (const field of NUMERIC_FIELDS) {
        const range = ranges[field.key] || [0, 0]
        nodes.push(
          h(
            'div',
            { className: 'jw_field', key: field.key },
            h('label', null, t(field.label, field.key)),
            h('input', {
              type: 'number',
              min: range[0],
              max: range[1],
              step: field.step,
              value: draft[field.key] === undefined || draft[field.key] === null ? '' : String(draft[field.key]),
              onChange: function (event) {
                setField(field.key, event.target.value)
              },
            }),
            h('span', { className: 'meta' }, t('settingsRanges', 'Allowed range') + ': ' + range[0] + '–' + range[1] + ' · ' + t('settingsDefaults', 'Defaults') + ': ' + defaults[field.key]),
            h('span', { className: 'hint' }, t(field.hint, field.key)),
          ),
        )
      }
      for (const field of TOGGLE_FIELDS) {
        nodes.push(
          h(
            'div',
            { className: 'jw_field toggle', key: field.key },
            h('input', {
              type: 'checkbox',
              checked: !!draft[field.key],
              onChange: function (event) {
                setField(field.key, event.target.checked)
              },
            }),
            h(
              'div',
              null,
              h('label', null, t(field.label, field.key)),
              h('span', { className: 'hint' }, t(field.hint, field.key)),
            ),
          ),
        )
      }

      return h(
        'div',
        { className: 'jw_settings' },
        h('h2', null, t('settingsLabel', 'Job watch')),
        // A corrupt or unwritable settings file used to be invisible here: the
        // Host returned defaults and the page looked like a normal, saved state.
        state.error
          ? h(
              'div',
              { className: 'jw_setterr', role: 'status' },
              h('strong', null, t('settingsFileError', 'The settings file could not be read or saved. The values below may not be the saved ones.')),
              h('code', null, String(state.error)),
            )
          : null,
        h('p', { className: 'intro' }, t('settingsIntro', '')),
        nodes,
        h(
          'div',
          { className: 'jw_actions' },
          h('button', { className: 'jw_btn', type: 'button', disabled: status && status.kind === 'saving', onClick: save }, status && status.kind === 'saving' ? t('settingsSaving', 'Saving…') : t('settingsSave', 'Save')),
          h(
            'button',
            { className: 'jw_btn', type: 'button', onClick: function () { setDraft(Object.assign({}, defaults)); setStatus(null) } },
            t('settingsReset', 'Reset to defaults'),
          ),
          status && status.kind === 'saved' ? h('span', { className: 'jw_ok' }, t('settingsSaved', 'Saved')) : null,
          status && status.kind === 'error' ? h('span', { className: 'jw_bad' }, t('settingsSaveFailed', 'Save failed') + ': ' + status.message) : null,
        ),
        h('p', { className: 'jw_note' }, t('settingsClamped', '')),
        h('p', { className: 'jw_note' }, t('settingsFile', 'Saved to') + ': ' + (state.path || '')),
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

        ctx.slots.inject('settings.section', function () {
          return ctx.slots.register(
            {
              name: 'settings.section',
              id: 'job-watch-settings',
              order: 55,
              label: function () {
                return t('settingsLabel', 'Job watch')
              },
              inject: function () {
                return { api: api, t: t }
              },
            },
            SettingsSection,
          )
        })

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
