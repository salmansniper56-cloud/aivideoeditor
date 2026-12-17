import { useCallback, useRef, useState } from 'react'
import { Icon } from './Icon'

export interface PromptInterfaceProps {
  placeholder?: string
  onSend: (text: string, files: File[]) => void
  disabled?: boolean
  attachments?: File[]
  onAttachChange?: (files: File[]) => void
}

export function PromptInterface({ placeholder = 'Describe what you want to create…', onSend, disabled = false, attachments, onAttachChange }: PromptInterfaceProps) {
  const [text, setText] = useState('')
  const [localAttachments, setLocalAttachments] = useState<File[]>(attachments ?? [])
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const attachInput = useRef<HTMLInputElement>(null)

  const handleSend = useCallback(() => {
    if ((!text.trim() && localAttachments.length === 0) || disabled) return
    onSend(text.trim(), [...localAttachments])
    setText('')
    setLocalAttachments([])
  }, [text, localAttachments, disabled, onSend])

  const handleAttach = useCallback(() => {
    attachInput.current?.click()
  }, [])

  const handleFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    setLocalAttachments((prev) => [...prev, ...files])
    onAttachChange?.([...localAttachments, ...files])
    e.target.value = ''
  }, [localAttachments, onAttachChange])

  return (
    <div className="fc-prompt-interface">
      <div className="fc-prompt-card">
        <div className="fc-prompt-header">
          <Icon name="sparkles" size={16} />
          <span className="fc-prompt-title">What are we creating today?</span>
        </div>
        <div className="fc-prompt-input-wrapper">
          <textarea
            ref={inputRef}
            className="fc-prompt-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={placeholder}
            rows={3}
            disabled={disabled}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                handleSend()
              }
            }}
          />
          <div className="fc-prompt-actions">
            <button type="button" className="fc-attach-btn" title="Attach media" onClick={handleAttach}>
              <Icon name="image" size={16} />
            </button>
            <input
              ref={attachInput}
              type="file"
              accept="image/*,video/*,audio/*"
              className="hidden"
              onChange={handleFileChange}
              multiple
            />
            <button type="button" className="fc-send-btn" disabled={disabled || (!text.trim() && localAttachments.length === 0)} onClick={handleSend}>
              <Icon name="arrowRight" size={16} />
            </button>
          </div>
        </div>
        {localAttachments.length > 0 && (
          <div className="fc-attachments">
            {localAttachments.map((file, i) => (
              <div key={i} className="fc-attachment-chip">
                <Icon name={file.type.startsWith('video') ? 'video' : 'image'} size={12} />
                <span className="fc-attachment-name">{file.name}</span>
                <button type="button" className="fc-attachment-remove" onClick={() => {
                  setLocalAttachments((prev) => prev.filter((_, idx) => idx !== i))
                  onAttachChange?.(localAttachments.filter((_, idx) => idx !== i))
                }}>
                  <Icon name="x" size={10} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
