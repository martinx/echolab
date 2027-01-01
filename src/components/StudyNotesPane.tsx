import { useMemo, useState } from 'react'
import {
  Download,
  Layers,
  MessageCircle,
  Play,
  Search,
  StickyNote,
  Trash2,
  Volume2,
} from 'lucide-react'
import type { AppSettings, StudyNote, StudyNoteTag } from '../types'
import {
  STUDY_NOTE_TAGS,
  exportStudyNotesToMarkdown,
  parseTutorReplySegments,
} from '../utils/tutorClient'
import { playNaturalSpeech } from '../utils/ttsPlayer'

interface Props {
  notes: StudyNote[]
  currentVideoId: string
  currentVideoTitle: string
  settings: AppSettings
  onJumpToNote: (note: StudyNote) => void
  onFollowUpNote: (note: StudyNote) => void
  onNoteToFlashcard: (note: StudyNote) => void
  onDeleteNote: (noteId: string) => void
}

export function StudyNotesPane({
  notes,
  currentVideoId,
  currentVideoTitle,
  settings,
  onJumpToNote,
  onFollowUpNote,
  onNoteToFlashcard,
  onDeleteNote,
}: Props) {
  const [search, setSearch] = useState('')
  const [tagFilter, setTagFilter] = useState<'all' | StudyNoteTag>('all')
  const [scope, setScope] = useState<'video' | 'all'>('video')

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return notes.filter((n) => {
      if (scope === 'video' && n.videoId !== currentVideoId) return false
      if (tagFilter !== 'all' && n.tag !== tagFilter) return false
      if (!q) return true
      return (
        n.content.toLowerCase().includes(q) ||
        (n.question || '').toLowerCase().includes(q) ||
        (n.quote || '').toLowerCase().includes(q) ||
        (n.term || '').toLowerCase().includes(q) ||
        n.tag.toLowerCase().includes(q)
      )
    })
  }, [notes, scope, currentVideoId, tagFilter, search])

  const videoCount = useMemo(
    () => notes.filter((n) => n.videoId === currentVideoId).length,
    [notes, currentVideoId]
  )

  function handleExportMarkdown() {
    if (filtered.length === 0) return
    const md = exportStudyNotesToMarkdown(
      filtered,
      scope === 'video' ? currentVideoTitle : '全部视频汇总'
    )
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    const slug = scope === 'video' ? currentVideoId : 'all-videos'
    a.download = `echolab-notes-${slug}-${new Date().toISOString().slice(0, 10)}.md`
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <div className="list-pane">
      <div className="notes-top-bar">
        <div className="notes-scope-group">
          <button
            type="button"
            className={`pill ${scope === 'video' ? 'active' : ''}`}
            onClick={() => setScope('video')}
          >
            本视频 ({videoCount})
          </button>
          <button
            type="button"
            className={`pill ${scope === 'all' ? 'active' : ''}`}
            onClick={() => setScope('all')}
          >
            全部 ({notes.length})
          </button>
        </div>
        <button
          type="button"
          className="tiny-action-btn"
          disabled={filtered.length === 0}
          title="将当前筛选结果导出为 Obsidian / Notion 兼容 Markdown 笔记"
          onClick={handleExportMarkdown}
        >
          <Download size={11} /> 导出 MD
        </button>
      </div>

      <div className="search-box">
        <Search size={14} />
        <input
          placeholder="搜索笔记、连读规律或原句…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      <div className="filter-pills">
        <button
          type="button"
          className={tagFilter === 'all' ? 'pill active' : 'pill'}
          onClick={() => setTagFilter('all')}
        >
          全部
        </button>
        {STUDY_NOTE_TAGS.map((t) => (
          <button
            key={t}
            type="button"
            className={tagFilter === t ? 'pill active' : 'pill'}
            onClick={() => setTagFilter(t)}
          >
            {t}
          </button>
        ))}
      </div>

      <div className="scroll-list">
        {filtered.length === 0 ? (
          <div className="empty-hint">
            <StickyNote size={18} style={{ opacity: 0.55, marginBottom: 6 }} />
            <div>
              {notes.length === 0
                ? '还没有收藏的精听笔记。划选页面任意字幕/解释向小回声追问，点「存笔记」即可沉淀到这里。'
                : '当前筛选条件下暂无笔记。'}
            </div>
          </div>
        ) : (
          filtered.map((note) => {
            const segs = parseTutorReplySegments(note.content)
            return (
              <div key={note.id} className="study-note-card">
                <div className="study-note-head">
                  <span className="note-tag-pill">#{note.tag}</span>
                  {note.segTs && (
                    <button
                      type="button"
                      className="note-ts-btn"
                      title="跳回对应原句并播放"
                      onClick={() => onJumpToNote(note)}
                    >
                      <Play size={10} /> {note.segTs}
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon-btn note-del-btn"
                    title="删除这条笔记"
                    onClick={() => onDeleteNote(note.id)}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>

                {scope === 'all' && note.videoTitle && (
                  <div className="study-note-video">{note.videoTitle}</div>
                )}

                {note.question && <div className="study-note-q">Q: {note.question}</div>}

                {note.quote && <div className="study-note-quote">“{note.quote}”</div>}

                <div className="study-note-body" data-tutor-source="ai_explanation">
                  {segs.map((seg, i) =>
                    seg.kind === 'speakable' ? (
                      <button
                        key={i}
                        type="button"
                        className="note-inline-speak"
                        title={`点击按 ${settings.slowSpeechRate ?? 0.75}x 朗读这个英文短语（可在设置中调整慢读倍速）`}
                        onClick={() =>
                          void playNaturalSpeech({
                            text: seg.text,
                            settings,
                            playbackRate: settings.slowSpeechRate ?? 0.75,
                          })
                        }
                      >
                        <Volume2 size={10} /> {seg.text}
                      </button>
                    ) : (
                      <span key={i}>{seg.text.replace(/\*\*/g, '')}</span>
                    )
                  )}
                </div>

                <div className="study-note-actions">
                  <button
                    type="button"
                    className="tutor-act-btn"
                    title="带着这条笔记的上下文继续向小回声追问"
                    onClick={() => onFollowUpNote(note)}
                  >
                    <MessageCircle size={11} /> 追问
                  </button>
                  <button
                    type="button"
                    className="tutor-act-btn"
                    title="把这条笔记生成一张 SRS 间隔复习闪卡"
                    onClick={() => onNoteToFlashcard(note)}
                  >
                    <Layers size={11} /> 转闪卡
                  </button>
                </div>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
