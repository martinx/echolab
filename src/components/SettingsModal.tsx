import { useEffect, useMemo, useState } from 'react'
import {
  Activity,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Database,
  Download,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  ShieldCheck,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react'
import type { AppSettings, CustomWordGroup, WordbookEntry } from '../types'
import { fetchAvailableAiModels, type AiModelInfo } from '../utils/aiClient'
import {
  deleteUserLexiconEntry,
  fetchLexiconStatus,
  triggerReindexDatasets,
  type LexiconStatusPayload,
} from '../utils/lexicon'
import {
  DEFAULT_SETTINGS,
  estimateStorageUsageKB,
  GROUP_COLORS,
  sanitizeSettingsForBackup,
  validateBackupPayload,
} from '../utils/storage'
import { YOUTUBE_SPEED_OPTIONS } from '../utils/playbackRate'
import { EDGE_NEURAL_VOICES, playNaturalSpeech, TTS_RATE_OPTIONS } from '../utils/ttsPlayer'

interface Props {
  open: boolean
  settings: AppSettings
  wordGroups: CustomWordGroup[]
  wordbook: WordbookEntry[]
  completedSlices: Record<string, boolean>
  onClose: () => void
  onChangeSettings: (next: AppSettings) => void
  onAddGroup: (label: string, color: string) => void
  onRenameGroup: (id: string, label: string) => void
  onDeleteGroup: (id: string) => void
  onRestoreBackup: (payload: {
    settings?: Partial<AppSettings>
    wordGroups?: CustomWordGroup[]
    wordbook?: WordbookEntry[]
    completedSlices?: Record<string, boolean>
  }) => void
  onLexiconReindexed?: () => void
}

interface HealthCheckData {
  ok: boolean
  platform: string
  storage?: {
    engine: string
    dbPath: string
    videoCount: number
  }
  capabilities: {
    coreWorkspace: boolean
    python: boolean
    youtubeImporter: boolean
    neuralTts: boolean
    ollama: boolean
    ollamaModels: string[]
  }
}

type SettingsTab = 'playback' | 'ai' | 'groups' | 'import' | 'backup'

export function SettingsModal({
  open,
  settings,
  wordGroups,
  wordbook,
  completedSlices,
  onClose,
  onChangeSettings,
  onAddGroup,
  onRenameGroup,
  onDeleteGroup,
  onRestoreBackup,
  onLexiconReindexed,
}: Props) {
  const [tab, setTab] = useState<SettingsTab>('playback')
  const [newGroupName, setNewGroupName] = useState('')
  const [newGroupColor, setNewGroupColor] = useState(GROUP_COLORS[4])
  const [backupMsg, setBackupMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [aiModels, setAiModels] = useState<AiModelInfo[]>([])
  const [customModelMode, setCustomModelMode] = useState(false)
  const [aiCheckBusy, setAiCheckBusy] = useState(false)
  const [aiCheckMsg, setAiCheckMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [lexiconState, setLexiconState] = useState<LexiconStatusPayload | null>(null)
  const [lexiconListOpen, setLexiconListOpen] = useState(false)
  const [lexiconSearch, setLexiconSearch] = useState('')
  const [lexiconVisibleLimit, setLexiconVisibleLimit] = useState(20)
  const [reindexBusy, setReindexBusy] = useState(false)
  const [lexiconMsg, setLexiconMsg] = useState<string | null>(null)
  const [ttsSampleBusy, setTtsSampleBusy] = useState(false)
  const [health, setHealth] = useState<HealthCheckData | null>(null)
  const [healthLoading, setHealthLoading] = useState(false)

  function refreshHealth() {
    setHealthLoading(true)
    fetch('/api/health')
      .then((r) => (r.ok ? (r.json() as Promise<HealthCheckData>) : null))
      .then((data) => {
        if (data?.ok && data.capabilities) setHealth(data)
      })
      .catch(() => {})
      .finally(() => setHealthLoading(false))
  }

  useEffect(() => {
    if (open) {
      refreshHealth()
    }
    if (open && tab === 'ai') {
      fetchLexiconStatus().then(setLexiconState)
    }
  }, [open, tab])

  // Auto-discover available models silently when AI tab opens or provider/URL changes
  useEffect(() => {
    if (!open || tab !== 'ai') return
    if (settings.aiProvider === 'openai-compat' && !settings.aiApiKey.trim()) return
    let cancelled = false
    setAiCheckBusy(true)
    fetchAvailableAiModels({ baseUrl: settings.aiBaseUrl, apiKey: settings.aiApiKey })
      .then((res) => {
        if (cancelled) return
        if (res.ok && res.models) {
          setAiModels(res.models)
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setAiCheckBusy(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, tab, settings.aiProvider, settings.aiBaseUrl])

  const presetModels = useMemo(() => {
    const list =
      settings.aiProvider === 'ollama'
        ? [
            { id: 'qwen3.5:9b', label: 'qwen3.5:9b（本机 24GB 主力推荐）' },
            { id: 'qwen3.5:4b', label: 'qwen3.5:4b（轻量极速追问）' },
            { id: 'qwen3:8b', label: 'qwen3:8b（轻量快速）' },
            { id: 'qwen3:14b', label: 'qwen3:14b（深度理解）' },
            { id: 'gemma3:12b', label: 'gemma3:12b（纯英直觉推荐）' },
            { id: 'llama3.1:8b', label: 'llama3.1:8b（英文均衡）' },
          ]
        : [
            { id: 'deepseek-chat', label: 'deepseek-chat' },
            { id: 'deepseek-reasoner', label: 'deepseek-reasoner' },
            { id: 'gpt-4.1-mini', label: 'gpt-4.1-mini' },
            { id: 'gpt-4o-mini', label: 'gpt-4o-mini' },
            { id: 'gemini-2.5-flash', label: 'gemini-2.5-flash' },
          ]
    const detectedSet = new Set(aiModels.map((m) => m.id))
    return list.filter((p) => !detectedSet.has(p.id))
  }, [settings.aiProvider, aiModels])

  const filteredUserLexicon = useMemo(() => {
    const all = lexiconState?.userEntries ?? []
    const q = lexiconSearch.trim().toLowerCase()
    if (!q) return all
    return all.filter(
      (e) =>
        e.term.toLowerCase().includes(q) ||
        (e.zh || '').toLowerCase().includes(q) ||
        (e.en || '').toLowerCase().includes(q)
    )
  }, [lexiconState, lexiconSearch])

  if (!open) return null

  function handleExportUserLexicon() {
    if (!lexiconState) return
    const payload = {
      id: 'community-custom-pack',
      name: 'My EchoLab AI-Discovered Idioms',
      description: 'Exported from EchoLab local AI lexicon',
      license: 'MIT',
      entries: lexiconState.userEntries.map(({ term, category, zh, en }) => ({
        term,
        category,
        zh,
        en,
      })),
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `echolab-lexicon-pack-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  async function handleReindexVideos() {
    setReindexBusy(true)
    setLexiconMsg(null)
    const res = await triggerReindexDatasets()
    setReindexBusy(false)
    if (res.ok) {
      setLexiconMsg(res.summary || '已完成全量视频习语重扫！')
      onLexiconReindexed?.()
    } else {
      setLexiconMsg(res.error || '重扫失败')
    }
  }

  function update<K extends keyof AppSettings>(key: K, val: AppSettings[K]) {
    onChangeSettings({ ...settings, [key]: val })
  }

  async function handleDetectAiModels(baseUrlOverride?: string, apiKeyOverride?: string) {
    setAiCheckBusy(true)
    setAiCheckMsg(null)
    const baseUrl = baseUrlOverride ?? settings.aiBaseUrl
    const apiKey = apiKeyOverride ?? settings.aiApiKey
    const res = await fetchAvailableAiModels({ baseUrl, apiKey })
    setAiCheckBusy(false)
    if (!res.ok) {
      setAiCheckMsg({ ok: false, text: res.error || '连接失败' })
      return
    }
    const list = res.models || []
    setAiModels(list)
    const chatModels = list.filter((m) => !m.isEmbedding)
    if (chatModels.length > 0 && !chatModels.some((m) => m.id === settings.aiModel)) {
      onChangeSettings({
        ...settings,
        aiBaseUrl: baseUrl,
        aiModel: chatModels[0].id,
      })
    }
    setAiCheckMsg({
      ok: true,
      text:
        chatModels.length > 0
          ? `连接成功！检测到 ${chatModels.length} 个对话模型（当前可用：${chatModels
              .map((m) => m.id)
              .slice(0, 4)
              .join('、')}）`
          : `连接成功，但暂未发现对话模型（仅检测到 ${list.length} 个向量模型）。可运行 ollama pull qwen2.5:7b`,
    })
  }

  function handleExportAll() {
    // P0-02: Export sanitized allowlisted settings only — NEVER export API keys, cookie paths, or proxy credentials
    const payload = {
      exportedAt: new Date().toISOString(),
      version: 2,
      settings: sanitizeSettingsForBackup(settings),
      wordGroups,
      wordbook,
      completedSlices,
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `echolab-backup-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
    setBackupMsg({
      ok: true,
      text: '已导出脱敏学习备份 JSON（含词本、自定义分类、进度与非敏感设置；API Key、Cookie 路径与代理已自动剔除）。',
    })
  }

  function handleImportBackup(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'))
        const validated = validateBackupPayload(parsed)
        if (!validated.ok || !validated.data) {
          setBackupMsg({ ok: false, text: validated.error || '备份文件校验未通过。' })
          return
        }
        onRestoreBackup(validated.data)
        setBackupMsg({
          ok: true,
          text: '已通过 Schema 校验并恢复备份！本地凭据（API Key / Cookie 路径）已保留或可按需重新配置。',
        })
      } catch {
        setBackupMsg({ ok: false, text: '备份文件不是合法的 JSON，请选择 EchoLab 导出的备份文件。' })
      }
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-shell modal-md" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title-row">
            <Settings size={18} className="brand-icon" />
            <strong>系统设置 · Settings</strong>
          </div>
          <button className="icon-btn" onClick={onClose} title="关闭 (Esc)">
            <X size={18} />
          </button>
        </div>

        <div className="settings-tabs">
          <button className={tab === 'playback' ? 'tab active' : 'tab'} onClick={() => setTab('playback')}>
            播放与跟读
          </button>
          <button className={tab === 'ai' ? 'tab active' : 'tab'} onClick={() => setTab('ai')}>
            AI 模型
          </button>
          <button className={tab === 'groups' ? 'tab active' : 'tab'} onClick={() => setTab('groups')}>
            词本分类 ({wordGroups.length})
          </button>
          <button className={tab === 'import' ? 'tab active' : 'tab'} onClick={() => setTab('import')}>
            视频导入
          </button>
          <button className={tab === 'backup' ? 'tab active' : 'tab'} onClick={() => setTab('backup')}>
            备份恢复
          </button>
        </div>

        <div className="modal-body">
          {tab === 'playback' && (
            <div className="settings-stack">
              <div className="setting-row">
                <div>
                  <div className="setting-name">精听切分时长（分钟）</div>
                  <div className="setting-desc">
                    立即对当前视频重新切分，并作为导入新视频的默认切分时长（支持 0.5–30 分钟）
                  </div>
                </div>
                <div className="slice-duration-ctrl">
                  <select
                    className="mini-select"
                    value={
                      [60, 90, 120, 180, 300, 600].includes(settings.targetSliceSeconds)
                        ? settings.targetSliceSeconds
                        : 'custom'
                    }
                    onChange={(e) => {
                      if (e.target.value !== 'custom') {
                        update('targetSliceSeconds', Number(e.target.value))
                      }
                    }}
                  >
                    <option value={60}>1 分钟</option>
                    <option value={90}>1.5 分钟</option>
                    <option value={120}>2 分钟（推荐）</option>
                    <option value={180}>3 分钟</option>
                    <option value={300}>5 分钟</option>
                    <option value={600}>10 分钟</option>
                    {![60, 90, 120, 180, 300, 600].includes(settings.targetSliceSeconds) && (
                      <option value="custom">自定义</option>
                    )}
                  </select>
                  <label className="slice-min-input-wrap" title="直接输入分钟数">
                    <input
                      type="number"
                      min={0.5}
                      max={30}
                      step={0.5}
                      className="slice-min-input"
                      value={Number((settings.targetSliceSeconds / 60).toFixed(1))}
                      onChange={(e) => {
                        const mins = parseFloat(e.target.value)
                        if (!Number.isNaN(mins) && mins >= 0.5 && mins <= 30) {
                          update('targetSliceSeconds', Math.round(mins * 60))
                        }
                      }}
                    />
                    <span>分钟</span>
                  </label>
                </div>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-name">默认播放倍速</div>
                  <div className="setting-desc">默认 1x 原速，跟读困难时可临时切 0.75x</div>
                </div>
                <select
                  className="mini-select"
                  value={settings.defaultPlaybackRate}
                  onChange={(e) => update('defaultPlaybackRate', Number(e.target.value))}
                >
                  {YOUTUBE_SPEED_OPTIONS.map((sp) => (
                    <option key={sp} value={sp}>
                      {sp}x
                    </option>
                  ))}
                </select>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-name">慢读听辨倍速（AI 追问 / 划词 / 笔记）</div>
                  <div className="setting-desc">
                    点英文短语本身为 1x 原速；点慢速标签或划词「慢读」时按此倍速细听连读与重音
                  </div>
                </div>
                <select
                  className="mini-select"
                  value={settings.slowSpeechRate ?? 0.75}
                  onChange={(e) => update('slowSpeechRate', Number(e.target.value))}
                >
                  <option value={0.6}>0.6x（极慢逐音）</option>
                  <option value={0.7}>0.7x（偏慢）</option>
                  <option value={0.75}>0.75x（推荐）</option>
                  <option value={0.8}>0.8x（清晰跟读）</option>
                  <option value={0.85}>0.85x（自然稍慢）</option>
                </select>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-name">默认开启单句循环 (L)</div>
                  <div className="setting-desc">点击任意一句后自动反复循环该句</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.defaultLoopSentence}
                  onChange={(e) => update('defaultLoopSentence', e.target.checked)}
                />
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-name">默认开启盲听遮罩 (M)</div>
                  <div className="setting-desc">进入切片时默认模糊字幕，先练裸耳听力</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.defaultBlindMode}
                  onChange={(e) => update('defaultBlindMode', e.target.checked)}
                />
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-name">点词直接加入词本</div>
                  <div className="setting-desc">开启后，单击当前句里的任意单词 chip 会同时查词并自动存入当前分类</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.quickClickAddsToWordbook}
                  onChange={(e) => update('quickClickAddsToWordbook', e.target.checked)}
                />
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-name">语音识别口音模型</div>
                  <div className="setting-desc">用于跟读清晰度 Diff 检测</div>
                </div>
                <select
                  className="mini-select"
                  value={settings.speechLang}
                  onChange={(e) => update('speechLang', e.target.value as AppSettings['speechLang'])}
                >
                  <option value="en-US">美式英语 (en-US)</option>
                  <option value="en-GB">英式英语 (en-GB)</option>
                  <option value="en-IN">印式英语 (en-IN)</option>
                </select>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-name">AB 对比原声与自录停顿间隔</div>
                  <div className="setting-desc">原声播完后停顿多久再播放你的录音</div>
                </div>
                <select
                  className="mini-select"
                  value={settings.abPauseMs}
                  onChange={(e) => update('abPauseMs', Number(e.target.value))}
                >
                  <option value={250}>250 ms（紧凑）</option>
                  <option value={450}>450 ms（推荐）</option>
                  <option value={800}>800 ms（舒缓）</option>
                </select>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-name">自动联网查询音标与英英释义</div>
                  <div className="setting-desc">
                    点词或划词时自动调用 dictionaryapi.dev 拉取 IPA 音标（开启严格本地模式时自动关闭）
                  </div>
                </div>
                <input
                  type="checkbox"
                  disabled={settings.strictLocalMode}
                  checked={settings.autoDictionaryLookup && !settings.strictLocalMode}
                  onChange={(e) => update('autoDictionaryLookup', e.target.checked)}
                />
              </div>

              {/* P0-04: Strict Local Privacy Mode + Explicit Data Flow Disclosure */}
              <div className="lexicon-panel">
                <div className="lexicon-panel-head">
                  <strong>
                    <ShieldCheck size={13} className="inline-icon" /> 严格本地模式与数据流说明
                  </strong>
                  <label className="strict-toggle-label">
                    <input
                      type="checkbox"
                      checked={settings.strictLocalMode}
                      onChange={(e) => update('strictLocalMode', e.target.checked)}
                    />
                    <span>{settings.strictLocalMode ? '已开启严格本地模式' : '开启严格本地模式'}</span>
                  </label>
                </div>
                <div className="muted-sm">
                  开启后将集中禁用在线词典查询与 Microsoft Edge 在线神经语音（TTS 自动切回浏览器本地或你自建的本机 Kokoro）；播放非 Demo 的 YouTube 视频本身仍需访问 YouTube。
                </div>
                <table className="privacy-table">
                  <thead>
                    <tr>
                      <th>功能模块</th>
                      <th>数据处理位置</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>词本、切分进度、设置</td>
                      <td>100% 本地浏览器（备份自动脱敏密钥）</td>
                    </tr>
                    <tr>
                      <td>Ollama / 本机 Kokoro</td>
                      <td>你本机或自建模型服务器</td>
                    </tr>
                    <tr>
                      <td>Edge Neural 语音（可选）</td>
                      <td>Microsoft Edge 在线语音合成服务</td>
                    </tr>
                    <tr>
                      <td>在线词典（可选）</td>
                      <td>第三方词典 API (dictionaryapi.dev)</td>
                    </tr>
                    <tr>
                      <td>YouTube 播放器</td>
                      <td>YouTube 官方 IFrame（内置 Demo 无需网络）</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="lexicon-panel">
                <div className="lexicon-panel-head">
                  <strong>
                    <Volume2 size={13} className="inline-icon" /> 神经拟真朗读引擎 (Neural TTS)
                  </strong>
                  <button
                    type="button"
                    className="tiny-action-btn"
                    disabled={ttsSampleBusy}
                    onClick={async () => {
                      setTtsSampleBusy(true)
                      try {
                        await playNaturalSpeech({
                          text: 'We put more of the harness into user land so it scales cleanly under the hood.',
                          settings,
                        })
                      } finally {
                        setTtsSampleBusy(false)
                      }
                    }}
                  >
                    {ttsSampleBusy ? <Loader2 size={11} className="spin" /> : <Volume2 size={11} />}
                    试听当前音色
                  </button>
                </div>

                <div className="setting-row">
                  <div>
                    <div className="setting-name">发音引擎</div>
                    <div className="setting-desc">
                      Edge Neural 免费接近真人（支持美/英/印口音，本地缓存秒播）；也可切本地 Kokoro / OpenAI TTS
                    </div>
                  </div>
                  <select
                    className="mini-select"
                    value={settings.ttsEngine}
                    onChange={(e) =>
                      update('ttsEngine', e.target.value as AppSettings['ttsEngine'])
                    }
                  >
                    <option value="edge-neural">Edge Neural 拟真语音（推荐免费）</option>
                    <option value="openai-compat">OpenAI 兼容 TTS（本地 Kokoro / 云端）</option>
                    <option value="browser">浏览器系统内置</option>
                  </select>
                </div>

                {settings.ttsEngine === 'edge-neural' && (
                  <div className="form-grid-2">
                    <label className="field">
                      <span>朗读声线与口音</span>
                      <select
                        value={settings.ttsVoice}
                        onChange={(e) => update('ttsVoice', e.target.value)}
                      >
                        {EDGE_NEURAL_VOICES.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>朗读语速</span>
                      <select
                        value={settings.ttsRate}
                        onChange={(e) => update('ttsRate', e.target.value)}
                      >
                        {TTS_RATE_OPTIONS.map((r) => (
                          <option key={r.value} value={r.value}>
                            {r.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                )}

                {settings.ttsEngine === 'openai-compat' && (
                  <div className="form-grid-2">
                    <label className="field">
                      <span>TTS Base URL（如本地 Kokoro 或 OpenAI）</span>
                      <input
                        placeholder="http://127.0.0.1:8880/v1"
                        value={settings.ttsOpenAiBaseUrl}
                        onChange={(e) => update('ttsOpenAiBaseUrl', e.target.value)}
                      />
                    </label>
                    <label className="field">
                      <span>模型名（kokoro / gpt-4o-mini-tts）</span>
                      <input
                        value={settings.ttsOpenAiModel}
                        onChange={(e) => update('ttsOpenAiModel', e.target.value)}
                      />
                    </label>
                    <label className="field">
                      <span>音色名（af_heart / alloy / nova）</span>
                      <input
                        value={settings.ttsOpenAiVoice}
                        onChange={(e) => update('ttsOpenAiVoice', e.target.value)}
                      />
                    </label>
                    <label className="field">
                      <span>API Key（本地 Kokoro 留空）</span>
                      <input
                        type="password"
                        placeholder="可选"
                        value={settings.ttsOpenAiApiKey}
                        onChange={(e) => update('ttsOpenAiApiKey', e.target.value)}
                      />
                    </label>
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'ai' && (
            <div className="settings-stack">
              <div className="setting-row">
                <div>
                  <div className="setting-name">启用本地 / 云端 AI 语境助教</div>
                  <div className="setting-desc">
                    提供原句语义精讲、隐蔽习语挖掘与自由复述口语润色（结果自动本地缓存）
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.aiEnabled}
                  onChange={(e) => update('aiEnabled', e.target.checked)}
                />
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-name">导入/打开视频时后台自动异步生成 AI 解析</div>
                  <div className="setting-desc">
                    默认开启：在你看视频/盲听时后台静默按当前模型与切分时长预生成隐藏习语和精讲并存入 SQLite（不同模型结果互不覆盖；关闭后恢复纯手工点击）
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.aiAutoPreload}
                  disabled={!settings.aiEnabled}
                  onChange={(e) => update('aiAutoPreload', e.target.checked)}
                />
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-name">后台异步预热范围（滑动窗口）</div>
                  <div className="setting-desc">
                    优先预热当前及后续若干切片，跟随学习进度自动向后滚动；也可在主界面一键「预热全片」或「暂停」
                  </div>
                </div>
                <select
                  className="mini-select"
                  disabled={!settings.aiEnabled || !settings.aiAutoPreload}
                  value={settings.aiPreloadWindowSlices}
                  onChange={(e) => update('aiPreloadWindowSlices', Number(e.target.value))}
                >
                  <option value={3}>当前 + 后续 2 个切片（共 3 段）</option>
                  <option value={5}>当前 + 后续 4 个切片（共 5 段，推荐）</option>
                  <option value={10}>当前 + 后续 9 个切片（共 10 段）</option>
                  <option value={0}>全片自动后台预热（适合短视频）</option>
                </select>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-name">进入空白/稀疏切分自动 AI 预热本段习语</div>
                  <div className="setting-desc">
                    当切分内静态命中不足 2 个习语时，自动由本机模型挖掘本段隐藏习语并缓存
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.aiAutoMineSlice}
                  disabled={!settings.aiEnabled}
                  onChange={(e) => update('aiAutoMineSlice', e.target.checked)}
                />
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-name">AI 讲解语言模式</div>
                  <div className="setting-desc">
                    「中英双语」配 qwen3.5:9b 理解最快；「纯英文直觉」配 gemma3:12b 彻底摆脱中译英延迟
                  </div>
                </div>
                <select
                  className="mini-select"
                  value={settings.aiLanguageMode}
                  onChange={(e) =>
                    update('aiLanguageMode', e.target.value as AppSettings['aiLanguageMode'])
                  }
                >
                  <option value="bilingual">中英双语（推荐入门）</option>
                  <option value="english">纯英文直觉（English Only）</option>
                </select>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-name">模型服务模式</div>
                  <div className="setting-desc">
                    默认直连本机 Ollama（零费用、隐私完全本地），也可切换任意 OpenAI 兼容云端 API
                  </div>
                </div>
                <select
                  className="mini-select"
                  value={settings.aiProvider}
                  onChange={(e) => {
                    const nextProvider = e.target.value as AppSettings['aiProvider']
                    if (nextProvider === 'ollama') {
                      onChangeSettings({
                        ...settings,
                        aiProvider: 'ollama',
                        aiBaseUrl: 'http://127.0.0.1:11434/v1',
                        aiModel: settings.aiModel || 'qwen2.5:7b',
                      })
                    } else {
                      onChangeSettings({
                        ...settings,
                        aiProvider: 'openai-compat',
                        aiBaseUrl:
                          settings.aiBaseUrl === 'http://127.0.0.1:11434/v1'
                            ? 'https://api.deepseek.com/v1'
                            : settings.aiBaseUrl,
                      })
                    }
                  }}
                >
                  <option value="ollama">本机 Ollama（默认推荐）</option>
                  <option value="openai-compat">OpenAI 兼容云端 API</option>
                </select>
              </div>

              <div className="field">
                <span>接口地址 Base URL</span>
                <input
                  placeholder="http://127.0.0.1:11434/v1"
                  value={settings.aiBaseUrl}
                  onChange={(e) => update('aiBaseUrl', e.target.value)}
                />
              </div>

              {settings.aiProvider === 'openai-compat' && (
                <div className="field">
                  <span>API Key（仅保存在当前浏览器本地 localStorage，不进代码仓库）</span>
                  <input
                    type="password"
                    placeholder="sk-..."
                    value={settings.aiApiKey}
                    onChange={(e) => update('aiApiKey', e.target.value)}
                  />
                </div>
              )}

              <div className="field">
                <div className="field-label-row">
                  <span>对话模型名称</span>
                  <button
                    type="button"
                    className="btn-upload"
                    disabled={aiCheckBusy}
                    onClick={() => handleDetectAiModels()}
                  >
                    {aiCheckBusy ? (
                      <Loader2 size={12} className="spin" />
                    ) : (
                      <RefreshCw size={12} />
                    )}
                    刷新模型并测连通
                  </button>
                </div>

                {(() => {
                  const allKnownIds = new Set([
                    ...aiModels.map((m) => m.id),
                    ...presetModels.map((p) => p.id),
                  ])
                  const isKnown = allKnownIds.has(settings.aiModel)
                  const selectVal = customModelMode ? '__custom__' : settings.aiModel || ''
                  return (
                    <>
                      <select
                        value={selectVal}
                        onChange={(e) => {
                          if (e.target.value === '__custom__') {
                            setCustomModelMode(true)
                          } else {
                            setCustomModelMode(false)
                            update('aiModel', e.target.value)
                          }
                        }}
                      >
                        {aiModels.length > 0 && (
                          <optgroup label={`已检测到可用模型 (${aiModels.filter((m) => !m.isEmbedding).length})`}>
                            {aiModels.map((m) => (
                              <option key={m.id} value={m.id} disabled={m.isEmbedding}>
                                {m.id}
                                {m.isEmbedding ? '（向量模型，不用于对话）' : ' ✓ 已安装'}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        {!isKnown && settings.aiModel && (
                          <optgroup label="当前配置">
                            <option value={settings.aiModel}>{settings.aiModel}（当前）</option>
                          </optgroup>
                        )}
                        {presetModels.length > 0 && (
                          <optgroup label="常用推荐模型">
                            {presetModels.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.label}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        <option value="__custom__">✏️ 手动输入自定义模型名…</option>
                      </select>

                      {customModelMode && (
                        <input
                          style={{ marginTop: 6 }}
                          placeholder="输入自定义模型名称（如：qwen3:4b 或第三方模型 ID）"
                          value={settings.aiModel}
                          onChange={(e) => update('aiModel', e.target.value)}
                        />
                      )}
                    </>
                  )
                })()}
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-name">AI 助教昵称</div>
                  <div className="setting-desc">
                    主界面展示的友好名称（默认「小回声」），鼠标悬停随时可查看底层模型（如 {settings.aiModel || 'qwen3.5:9b'}）
                  </div>
                </div>
                <input
                  type="text"
                  className="setting-input"
                  style={{ width: 160 }}
                  maxLength={16}
                  placeholder="小回声"
                  value={settings.aiAssistantName ?? '小回声'}
                  onChange={(e) => update('aiAssistantName', e.target.value)}
                />
              </div>

              {aiCheckMsg && (
                <div className={aiCheckMsg.ok ? 'toast-ok' : 'error-banner'}>
                  <Bot size={13} className="inline-icon" /> {aiCheckMsg.text}
                </div>
              )}

              <div className="muted-sm">
                提示：M3 24GB 甜点首选 <strong>qwen3.5:9b</strong>（约 6GB，速度比 14B 快 30–50%，已内置关闭多余思考耗时）；在终端运行{' '}
                <code>ollama pull qwen3.5:9b</code> 后点上方「检测本机模型」即可一键切换。
              </div>

              {/* Layered Extensible Lexicon Status & Reindex */}
              <div className="lexicon-panel">
                <div className="lexicon-panel-head">
                  <strong>
                    <Database size={13} className="inline-icon" /> 可扩展习语词库（分层隔离 · 零 Git 冲突）
                  </strong>
                  <span className="muted-sm">
                    基础包 {lexiconState?.builtinCount ?? '—'} 条 · 本地 AI 成长 {lexiconState?.userCount ?? 0} 条
                  </span>
                </div>

                <div className="muted-sm">
                  基础包（<code>lexicon/packs/*.json</code>）随主仓库定期更新；本地 LLM 挖出的新习语自动沉淀到{' '}
                  <code>lexicon/user-discovered.json</code>（默认不进 Git），更新主库时永不覆盖你的积累。
                </div>

                <div className="rec-actions-grid">
                  <button
                    type="button"
                    className="btn btn-primary btn-grid"
                    disabled={reindexBusy}
                    onClick={() => void handleReindexVideos()}
                  >
                    {reindexBusy ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
                    用最新词库重扫已导入视频
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-grid"
                    disabled={!lexiconState || lexiconState.userCount === 0}
                    onClick={handleExportUserLexicon}
                  >
                    <Download size={13} /> 导出成长词库 Pack JSON
                  </button>
                </div>

                {lexiconMsg && <div className="toast-ok">{lexiconMsg}</div>}

                {lexiconState && lexiconState.userEntries.length > 0 && (
                  <div className="user-lex-collapsible">
                    <button
                      type="button"
                      className="user-lex-toggle-btn"
                      onClick={() => {
                        setLexiconListOpen((v) => !v)
                        setLexiconVisibleLimit(20)
                      }}
                    >
                      <span>
                        管理本地 AI 成长词条（共 {lexiconState.userEntries.length} 条，默认折叠不占渲染资源）
                      </span>
                      {lexiconListOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    </button>

                    {lexiconListOpen && (
                      <div className="user-lex-drawer">
                        <div className="search-box">
                          <Search size={13} />
                          <input
                            placeholder={`在 ${lexiconState.userEntries.length} 条成长词库中搜索短语或中文释义…`}
                            value={lexiconSearch}
                            onChange={(e) => {
                              setLexiconSearch(e.target.value)
                              setLexiconVisibleLimit(20)
                            }}
                          />
                        </div>

                        <div className="user-lex-list">
                          {filteredUserLexicon.length === 0 ? (
                            <div className="muted-sm" style={{ padding: '6px 4px' }}>
                              未找到匹配词条
                            </div>
                          ) : (
                            filteredUserLexicon.slice(0, lexiconVisibleLimit).map((entry) => (
                              <div key={entry.term} className="user-lex-row">
                                <div className="user-lex-info">
                                  <strong>{entry.term}</strong>
                                  <span className="muted-sm">
                                    {entry.zh} · {entry.model || 'AI'} · ×{entry.seenCount || 1}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  className="icon-btn"
                                  title="从本地成长词库移除"
                                  onClick={async () => {
                                    const ok = await deleteUserLexiconEntry(entry.term)
                                    if (ok) fetchLexiconStatus().then(setLexiconState)
                                  }}
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                            ))
                          )}
                        </div>

                        {filteredUserLexicon.length > lexiconVisibleLimit && (
                          <button
                            type="button"
                            className="btn btn-ghost"
                            style={{ width: '100%', fontSize: 12 }}
                            onClick={() => setLexiconVisibleLimit((n) => n + 30)}
                          >
                            加载更多（已显示 {lexiconVisibleLimit} / {filteredUserLexicon.length} 条）
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'groups' && (
            <div className="settings-stack">
              <p className="muted-sm">
                分类完全自由，不限数量。你可以按场景建组（如「系统设计」「印度口音高频」「连读陷阱」「下周重点」）。
              </p>

              <div className="add-group-bar">
                <input
                  placeholder="输入新分类名称（如：系统设计高频）"
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && newGroupName.trim()) {
                      onAddGroup(newGroupName.trim(), newGroupColor)
                      setNewGroupName('')
                    }
                  }}
                />
                <div className="color-dots">
                  {GROUP_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={`color-dot ${newGroupColor === c ? 'active' : ''}`}
                      style={{ background: c }}
                      onClick={() => setNewGroupColor(c)}
                    />
                  ))}
                </div>
                <button
                  className="btn btn-primary"
                  disabled={!newGroupName.trim()}
                  onClick={() => {
                    onAddGroup(newGroupName.trim(), newGroupColor)
                    setNewGroupName('')
                  }}
                >
                  <Plus size={14} /> 添加分类
                </button>
              </div>

              <div className="group-manage-list">
                {wordGroups.map((g) => {
                  const count = wordbook.filter((w) => w.group === g.id).length
                  return (
                    <div key={g.id} className="group-manage-row">
                      <span className="group-swatch" style={{ background: g.color }} />
                      <input
                        className="group-rename-input"
                        value={g.label}
                        onChange={(e) => onRenameGroup(g.id, e.target.value)}
                      />
                      <span className="muted-sm">{count} 词</span>
                      {!g.isMastered && wordGroups.length > 2 && (
                        <button
                          className="icon-btn"
                          title="删除分类（词条将移至第一个分类）"
                          onClick={() => onDeleteGroup(g.id)}
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {tab === 'import' && (
            <div className="settings-stack">
              <div className="field">
                <span>本地代理地址（可选，YouTube 下载字幕受限时填写）</span>
                <input
                  placeholder="例如：http://127.0.0.1:7890 或 socks5://127.0.0.1:7890"
                  value={settings.importProxy}
                  onChange={(e) => update('importProxy', e.target.value)}
                />
              </div>

              <div className="field">
                <span>本地 cookies.txt 文件路径（推荐：绕过 macOS 浏览器权限限制，适合普通 YouTube 视频）</span>
                <input
                  placeholder="例如：~/.config/echolab/youtube-cookies.txt（Netscape 格式）"
                  value={settings.importCookiesFile}
                  onChange={(e) => update('importCookiesFile', e.target.value)}
                />
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-name">YouTube 登录验证自动处理</div>
                  <div className="setting-desc">
                    默认「自动」：优先匿名拉取，遇 YouTube 登录校验时自动复用本机已登录浏览器认证，无需手动导 cookies.txt
                  </div>
                </div>
                <select
                  className="mini-select"
                  value={
                    settings.importCookiesBrowser === 'none'
                      ? 'auto'
                      : settings.importCookiesBrowser
                  }
                  onChange={(e) =>
                    update(
                      'importCookiesBrowser',
                      e.target.value as AppSettings['importCookiesBrowser']
                    )
                  }
                >
                  <option value="auto">自动自愈（默认推荐）</option>
                  <option value="chrome">优先 Google Chrome</option>
                  <option value="safari">优先 Safari</option>
                  <option value="edge">优先 Microsoft Edge</option>
                  <option value="firefox">优先 Firefox</option>
                  <option value="disabled">仅匿名（不读取浏览器登录态）</option>
                </select>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-name">自动切分目标时长</div>
                  <div className="setting-desc">与「播放与跟读 → 精听切分时长」同步，即时生效</div>
                </div>
                <select
                  className="mini-select"
                  value={settings.targetSliceSeconds}
                  onChange={(e) => update('targetSliceSeconds', Number(e.target.value))}
                >
                  <option value={60}>1 分钟（60 秒）</option>
                  <option value={90}>1.5 分钟（90 秒）</option>
                  <option value={120}>2 分钟（120 秒，推荐）</option>
                  <option value={180}>3 分钟（180 秒）</option>
                  <option value={300}>5 分钟（300 秒）</option>
                  <option value={600}>10 分钟（600 秒）</option>
                  {![60, 90, 120, 180, 300, 600].includes(settings.targetSliceSeconds) && (
                    <option value={settings.targetSliceSeconds}>
                      {Number((settings.targetSliceSeconds / 60).toFixed(1))} 分钟（自定义）
                    </option>
                  )}
                </select>
              </div>
            </div>
          )}

          {tab === 'backup' && (
            <div className="settings-stack">
              {/* P1-11: Local Environment Health Check */}
              <div className="lexicon-panel">
                <div className="lexicon-panel-head">
                  <strong>
                    <Activity size={13} className="inline-icon" /> 本地环境诊断 · Environment Health
                  </strong>
                  <button
                    type="button"
                    className="tiny-action-btn"
                    disabled={healthLoading}
                    onClick={refreshHealth}
                  >
                    {healthLoading ? <Loader2 size={11} className="spin" /> : <RefreshCw size={11} />}
                    重新检测
                  </button>
                </div>
                {health?.capabilities ? (
                  <div className="health-grid">
                    {[
                      {
                        ok: health.capabilities.coreWorkspace,
                        label: '核心精听工作台 + 浏览器语音',
                        detail: '内置 MIT Demo 含离线预置 AI 解析，零依赖即可体验',
                      },
                      ...(health.storage
                        ? [
                            {
                              ok: true,
                              label: `本地数据库 (${health.storage.engine.toUpperCase()})`,
                              detail: `${health.storage.dbPath} · 已存储 ${health.storage.videoCount} 个视频（WAL 模式防膨胀）`,
                            },
                          ]
                        : []),
                      {
                        ok: health.capabilities.python,
                        label: 'Python 3 运行环境',
                        detail: health.capabilities.python
                          ? '已就绪（支持自动导入与词库重扫）'
                          : '未检测到 python3（仍可手动粘贴字幕）',
                      },
                      {
                        ok: health.capabilities.youtubeImporter,
                        label: 'YouTube 字幕抓取 (yt-dlp / uvx)',
                        detail: health.capabilities.youtubeImporter
                          ? '已就绪'
                          : '未安装（macOS: brew install yt-dlp / Linux: pip install yt-dlp）',
                      },
                      {
                        ok: health.capabilities.neuralTts,
                        label: '神经拟真语音 (edge-tts / uvx)',
                        detail: health.capabilities.neuralTts
                          ? '已就绪（使用 Microsoft Edge 在线合成）'
                          : '未安装（自动回退浏览器语音或本机 Kokoro）',
                      },
                      {
                        ok: health.capabilities.ollama,
                        label: '本机 Ollama 模型服务',
                        detail: health.capabilities.ollama
                          ? `在线 · ${health.capabilities.ollamaModels.slice(0, 3).join('、') || '已连接'}`
                          : '未启动（可选：运行 ollama serve 或使用云端 API）',
                      },
                    ].map((c) => (
                      <div key={c.label} className={`health-item ${c.ok ? 'ok' : 'opt'}`}>
                        <div className="health-item-top">
                          {c.ok ? (
                            <CheckCircle2 size={14} className="icon-done" />
                          ) : (
                            <Circle size={13} className="icon-todo" />
                          )}
                          <strong>{c.label}</strong>
                        </div>
                        <div className="muted-sm" style={{ margin: 0 }}>
                          {c.detail}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="muted-sm">
                    当前以静态模式运行或未连接本地诊断接口；核心工作台、内置 Demo 与浏览器语音依然可用。
                  </div>
                )}
              </div>

              <p className="muted">
                当前本地共保存 <strong>{wordbook.length}</strong> 条词本记录、
                <strong>{wordGroups.length}</strong> 个分类、
                <strong>{Object.values(completedSlices).filter(Boolean).length}</strong> 个已完成切片，
                localStorage 占用约 <strong>{estimateStorageUsageKB()} KB</strong>。
              </p>

              <div className="rec-actions-grid">
                <button className="btn btn-primary btn-grid" onClick={handleExportAll}>
                  <Download size={14} /> 导出脱敏备份 JSON
                </button>
                <label className="btn btn-ghost btn-grid">
                  <Upload size={14} /> 从备份 JSON 恢复
                  <input type="file" accept=".json" onChange={handleImportBackup} hidden />
                </label>
              </div>

              <button
                className="btn btn-ghost"
                onClick={() => {
                  onChangeSettings(DEFAULT_SETTINGS)
                  setBackupMsg({ ok: true, text: '已恢复默认系统设置（词本与进度保留）。' })
                }}
              >
                <RotateCcw size={14} /> 恢复默认设置
              </button>

              {backupMsg && (
                <div className={backupMsg.ok ? 'toast-ok' : 'error-banner'}>{backupMsg.text}</div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
