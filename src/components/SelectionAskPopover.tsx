import { useEffect, useRef, useState } from 'react'
import { Sparkles, StickyNote, Volume2, Waves } from 'lucide-react'
import type { AppSettings, TutorSourceKind } from '../types'
import { getAiAssistantLabel } from '../utils/storage'
import { playNaturalSpeech } from '../utils/ttsPlayer'

interface SelectionTarget {
  text: string
  sourceKind: TutorSourceKind
  segId?: string
  top: number
  left: number
}

interface Props {
  settings: AppSettings
  disabled?: boolean
  onAskSelection: (params: {
    quote: string
    sourceKind: TutorSourceKind
    segId?: string
    prompt?: string
    autoSend?: boolean
  }) => void
  onSaveSelectionAsNote: (params: {
    quote: string
    sourceKind: TutorSourceKind
    segId?: string
  }) => void
}

function detectSelectionMetadata(node: Node | null): {
  sourceKind: TutorSourceKind
  segId?: string
  blocked: boolean
} {
  let el: HTMLElement | null =
    node instanceof HTMLElement ? node : node?.parentElement ?? null
  let sourceKind: TutorSourceKind = 'general'
  let segId: string | undefined

  while (el && el !== document.body) {
    const tag = el.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable) {
      return { sourceKind: 'general', blocked: true }
    }
    if (el.dataset.tutorIgnore === 'true') {
      return { sourceKind: 'general', blocked: true }
    }
    if (!segId && el.dataset.segId) {
      segId = el.dataset.segId
    }
    if (sourceKind === 'general' && el.dataset.tutorSource) {
      sourceKind = el.dataset.tutorSource as TutorSourceKind
    }
    el = el.parentElement
  }
  return { sourceKind, segId, blocked: false }
}

export function SelectionAskPopover({
  settings,
  disabled = false,
  onAskSelection,
  onSaveSelectionAsNote,
}: Props) {
  const [sel, setSel] = useState<SelectionTarget | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)
  const selAnchorRef = useRef<Node | null>(null)
  const shownAtRef = useRef<number>(0)
  const aiLabel = getAiAssistantLabel(settings)

  useEffect(() => {
    if (disabled) {
      setSel(null)
      return
    }

    let timer: number | null = null

    const inspectSelection = () => {
      const s = window.getSelection()
      if (!s || s.isCollapsed || s.rangeCount === 0) {
        setSel(null)
        return
      }
      const raw = s.toString().replace(/\s+/g, ' ').trim()
      if (raw.length < 2 || raw.length > 360) {
        setSel(null)
        return
      }
      const anchorEl = s.anchorNode instanceof HTMLElement ? s.anchorNode : s.anchorNode?.parentElement
      if (popRef.current && anchorEl && popRef.current.contains(anchorEl)) {
        return
      }
      const meta = detectSelectionMetadata(s.anchorNode)
      if (meta.blocked) {
        setSel(null)
        return
      }

      const range = s.getRangeAt(0)
      const rect = range.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) {
        setSel(null)
        return
      }

      const approxWidth = 310
      const left = Math.max(
        12,
        Math.min(window.innerWidth - approxWidth - 12, rect.left + rect.width / 2 - approxWidth / 2)
      )
      const top = rect.top > 56 ? rect.top - 46 : rect.bottom + 8

      selAnchorRef.current = s.anchorNode
      shownAtRef.current = Date.now()
      setSel({
        text: raw,
        sourceKind: meta.sourceKind,
        segId: meta.segId,
        top,
        left,
      })
    }

    const onMouseUp = (ev: MouseEvent) => {
      if (popRef.current && ev.target instanceof Node && popRef.current.contains(ev.target)) {
        return
      }
      if (timer) window.clearTimeout(timer)
      timer = window.setTimeout(inspectSelection, 30)
    }

    const onKeyUp = () => {
      if (timer) window.clearTimeout(timer)
      timer = window.setTimeout(inspectSelection, 50)
    }

    const onMouseDown = (ev: MouseEvent) => {
      if (popRef.current && ev.target instanceof Node && popRef.current.contains(ev.target)) {
        return
      }
      setSel(null)
    }

    const onScroll = (ev: Event) => {
      if (Date.now() - shownAtRef.current < 220) return
      const t = ev.target
      if (
        t === document ||
        t === window ||
        (t instanceof Node && selAnchorRef.current && t.contains(selAnchorRef.current))
      ) {
        setSel(null)
      }
    }

    document.addEventListener('mouseup', onMouseUp)
    document.addEventListener('keyup', onKeyUp)
    document.addEventListener('mousedown', onMouseDown)
    window.addEventListener('scroll', onScroll, true)

    return () => {
      if (timer) window.clearTimeout(timer)
      document.removeEventListener('mouseup', onMouseUp)
      document.removeEventListener('keyup', onKeyUp)
      document.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [disabled])

  if (!sel) return null

  const hasEnglish = /[A-Za-z]{2,}/.test(sel.text)

  const clearSelection = () => {
    setSel(null)
    try {
      window.getSelection()?.removeAllRanges()
    } catch {
      // ignore
    }
  }

  return (
    <div
      ref={popRef}
      className="selection-ask-popover"
      data-tutor-ignore="true"
      style={{ top: sel.top, left: sel.left }}
    >
      <button
        type="button"
        className="sel-pop-btn primary"
        title={`把选中内容作为引用发给 ${aiLabel} 深入追问`}
        onClick={() => {
          const payload = sel
          clearSelection()
          onAskSelection({
            quote: payload.text,
            sourceKind: payload.sourceKind,
            segId: payload.segId,
            autoSend: false,
          })
        }}
      >
        <Sparkles size={12} /> 追问 {aiLabel}
      </button>

      {hasEnglish && (
        <button
          type="button"
          className="sel-pop-btn"
          title="一键让 AI 拆解这段英文的连读、吞音、弱读与重音"
          onClick={() => {
            const payload = sel
            clearSelection()
            onAskSelection({
              quote: payload.text,
              sourceKind: 'pronunciation',
              segId: payload.segId,
              prompt: `请详细拆解「${payload.text}」在真实美式/母语快语速口语里的连读、失去爆破、弱读和重音节奏，并把可跟读短语标出来。`,
              autoSend: true,
            })
          }}
        >
          <Waves size={12} /> 问连读
        </button>
      )}

      {hasEnglish && (
        <button
          type="button"
          className="sel-pop-btn"
          title={`按 ${settings.slowSpeechRate ?? 0.75}x 慢速朗读选中片段（可在「设置 → 播放与发音」调整慢读倍速）`}
          onClick={() => {
            const textToSpeak = sel.text
            clearSelection()
            void playNaturalSpeech({
              text: textToSpeak,
              settings,
              playbackRate: settings.slowSpeechRate ?? 0.75,
            })
          }}
        >
          <Volume2 size={12} /> 慢读
        </button>
      )}

      <button
        type="button"
        className="sel-pop-btn"
        title="直接把这段划选内容存入本机学习笔记"
        onClick={() => {
          const payload = sel
          clearSelection()
          onSaveSelectionAsNote({
            quote: payload.text,
            sourceKind: payload.sourceKind,
            segId: payload.segId,
          })
        }}
      >
        <StickyNote size={12} /> 存笔记
      </button>
    </div>
  )
}
