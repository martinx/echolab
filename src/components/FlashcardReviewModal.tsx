import { useMemo, useState } from 'react'
import { BookOpen, Eye, RotateCcw, Volume2, X } from 'lucide-react'
import type { AppSettings, WordbookEntry } from '../types'
import type { ReviewRating } from '../utils/storage'
import { playNaturalSpeech } from '../utils/ttsPlayer'

interface Props {
  open: boolean
  entries: WordbookEntry[]
  settings: AppSettings
  masteredGroupId: string
  onClose: () => void
  onRate: (entryId: string, rating: ReviewRating) => void
  onPlayContext: (videoId: string, segId: string) => void
}

function formatFlashcardBody(raw: string): string {
  return (raw || '').replace(/\[\[([^\]\n]+)\]\]/g, '$1').replace(/\*\*/g, '').trim()
}

function maskTermInSentence(sentence: string, term: string): { text: string; masked: boolean } {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const rx = new RegExp(`\\b${escaped}\\b`, 'gi')
  if (rx.test(sentence)) {
    return { text: sentence.replace(rx, '________'), masked: true }
  }
  return { text: sentence, masked: false }
}

export function FlashcardReviewModal({
  open,
  entries,
  settings,
  masteredGroupId,
  onClose,
  onRate,
  onPlayContext,
}: Props) {
  const [revealed, setRevealed] = useState(false)
  const [showHint, setShowHint] = useState(false)
  const [reviewedCount, setReviewedCount] = useState(0)

  const queue = useMemo(() => {
    const now = Date.now()
    const due = entries.filter((e) => e.group !== masteredGroupId && e.nextReviewAt <= now)
    const pool = due.length > 0 ? due : entries.filter((e) => e.group !== masteredGroupId)
    return [...pool].sort((a, b) => a.nextReviewAt - b.nextReviewAt)
  }, [entries, masteredGroupId])

  if (!open) return null

  const card = queue[0] ?? null
  const primaryCtx = card?.contexts[0] ?? null

  function handleRate(rating: ReviewRating) {
    if (!card) return
    onRate(card.id, rating)
    setRevealed(false)
    setShowHint(false)
    setReviewedCount((c) => c + 1)
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-shell modal-md" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title-row">
            <BookOpen size={18} className="brand-icon" />
            <strong>语境闪卡复习 · Context Flashcards</strong>
            <span className="kbd-hint">待学 {queue.length} 词 · 本次已复盘 {reviewedCount} 词</span>
          </div>
          <button className="icon-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          {!card ? (
            <div className="review-done-box">
              <h3>词本里暂无待复习词条</h3>
              <p className="muted">
                在看视频时，**双击字幕里的任意英文单词**（或点击高亮习语），一键加入词本，这里就会自动生成带原句和原声的语境闪卡。
              </p>
              <button className="btn btn-primary" onClick={onClose}>
                回到精听界面
              </button>
            </div>
          ) : (
            <div className="flashcard">
              <div className="fc-step-hint">
                第 1 步：听原句原声 + 看挖空上下文，先用耳朵和画面回想这个词怎么念、什么意思
              </div>

              {primaryCtx ? (
                <div className="fc-context-box">
                  {(() => {
                    const masked = maskTermInSentence(primaryCtx.text, card.term)
                    return (
                      <>
                        {!revealed && !masked.masked && (
                          <div className="fc-prompt-pill">回想要点：{card.term}</div>
                        )}
                        <div className="fc-sentence">
                          {revealed ? primaryCtx.text : masked.text}
                        </div>
                      </>
                    )
                  })()}
                  <div className="fc-audio-row">
                    <button
                      className="btn btn-ghost"
                      onClick={() => onPlayContext(primaryCtx.videoId, primaryCtx.segId)}
                    >
                      <Volume2 size={14} /> 播放原视频这句 ({primaryCtx.ts})
                    </button>
                    {!revealed && (
                      <button className="btn btn-ghost" onClick={() => setShowHint((v) => !v)}>
                        <RotateCcw size={13} /> {showHint ? '隐藏中文提示' : '看中文提示'}
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="fc-context-box">
                  <div className="fc-sentence">{card.term}</div>
                </div>
              )}

              {!revealed && showHint && <div className="fc-hint-line">提示：{card.zh || card.en}</div>}

              {!revealed ? (
                <div className="fc-reveal-wrap">
                  <button className="btn btn-primary btn-lg" onClick={() => setRevealed(true)}>
                    <Eye size={16} /> 翻开答案与读音
                  </button>
                </div>
              ) : (
                <div className="fc-answer">
                  <div className="fc-term-row">
                    <span className="fc-term">{card.term}</span>
                    {card.phonetic && <span className="fc-phonetic">{card.phonetic}</span>}
                    <button
                      className="btn btn-ghost"
                      onClick={() =>
                        void playNaturalSpeech({
                          text: card.term,
                          settings,
                          dictionaryAudioUrl: card.audioUrl,
                        })
                      }
                    >
                      <Volume2 size={14} /> 拟真发音
                    </button>
                  </div>
                  {card.zh && (
                    <div className="fc-zh" style={{ whiteSpace: 'pre-line' }}>
                      {formatFlashcardBody(card.zh)}
                    </div>
                  )}
                  {card.en && (
                    <div className="fc-en" style={{ whiteSpace: 'pre-line' }}>
                      {formatFlashcardBody(card.en)}
                    </div>
                  )}

                  <div className="fc-rating-label">掌握程度（决定下次复习间隔）：</div>
                  <div className="fc-rating-grid">
                    <button className="btn btn-danger btn-grid" onClick={() => handleRate('again')}>
                      忘了 · 1分钟后再测
                    </button>
                    <button className="btn btn-stop btn-grid" onClick={() => handleRate('hard')}>
                      有点糊 · 明天复习
                    </button>
                    <button className="btn btn-primary btn-grid" onClick={() => handleRate('good')}>
                      记住了 · 3天后复习
                    </button>
                    <button className="btn btn-done btn-grid" onClick={() => handleRate('mastered')}>
                      彻底掌握 ✓
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
