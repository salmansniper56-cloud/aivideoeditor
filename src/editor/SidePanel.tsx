import { useEffect, useRef, type ReactNode } from 'react'
import { Icon, type IconName } from '../components/Icon'
import { hookFromWords } from '../lib/agent'
import type { CaptionGroup } from '../lib/captions'
import { buildGrade, LOOKS, neutralAdjustments } from '../lib/looks'
import { languageName, LANGUAGES } from '../lib/planner'
import { drawFrame } from '../lib/renderer'
import { complement, formatBytes, formatDuration, formatSeconds, formatTimecode, totalDuration } from '../lib/time'
import type { Analysis, AspectId, CaptionStyle, EditorTab, EditState, LookId, MediaInfo, Transcript } from '../lib/types'

type Update = (fn: (draft: EditState) => void, coalesce?: string) => void

export interface SidePanelProps {
  tab: EditorTab
  media: MediaInfo
  edit: EditState
  analysis: Analysis | null
  transcript: Transcript | null
  groups: CaptionGroup[]
  update: Update
  working: boolean
  language: string
  normalizeGain: number
  previewImage: HTMLImageElement | null
  onLanguage: (code: string) => void
  onPrompt: (text: string) => void
  onEditCaption: (group: CaptionGroup, text: string) => void
  onSeekSource: (time: number) => void
}

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="panel-section">
      <header>
        <h3>{title}</h3>
        {action}
      </header>
      {children}
    </section>
  )
}

function Segmented<T extends string | number>({ value, options, onChange }: { value: T; options: { value: T; label: ReactNode; title?: string }[]; onChange: (value: T) => void }) {
  return (
    <div className="segmented">
      {options.map((option) => (
        <button key={String(option.value)} className={option.value === value ? 'on' : undefined} title={option.title} onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  )
}

function Toggle({ label, description, checked, onChange, disabled }: { label: string; description?: string; checked: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  return (
    <label className={`toggle-row${disabled ? ' disabled' : ''}`}>
      <span>
        <b>{label}</b>
        {description && <small>{description}</small>}
      </span>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <i className="switch" />
    </label>
  )
}

function Slider({ label, value, min, max, step = 1, format, onChange, disabled }: { label: string; value: number; min: number; max: number; step?: number; format?: (value: number) => string; onChange: (value: number) => void; disabled?: boolean }) {
  return (
    <label className={`slider-row${disabled ? ' disabled' : ''}`}>
      <span>
        <b>{label}</b>
        <small>{format ? format(value) : value}</small>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} disabled={disabled} onChange={(event) => onChange(Number(event.target.value))} />
    </label>
  )
}

function AspectGlyph({ aspect }: { aspect: AspectId }) {
  const size = { original: [16, 11], '16:9': [18, 10], '9:16': [9, 16], '1:1': [13, 13], '4:5': [12, 15] }[aspect]
  return <i className={`aspect-glyph${aspect === 'original' ? ' dashed' : ''}`} style={{ width: size[0], height: size[1] }} />
}

export function LookThumb({ source, look, active, onClick, width = 88, height = 56 }: { source: HTMLImageElement | null; look: LookId; active: boolean; onClick: () => void; width?: number; height?: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas || !source?.naturalWidth) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    drawFrame(canvas.getContext('2d')!, source, source.naturalWidth, source.naturalHeight, canvas.width, canvas.height, {
      fit: 'crop',
      focusX: 0,
      zoom: 1,
      grade: buildGrade(look, neutralAdjustments),
      caption: null,
      title: null,
    })
  }, [source, look, width, height])
  return (
    <button className={`look${active ? ' active' : ''}`} onClick={onClick} aria-pressed={active}>
      <canvas ref={ref} style={{ width, height }} />
      <span>{LOOKS.find((item) => item.id === look)?.name}</span>
    </button>
  )
}

function Stat({ icon, label, value }: { icon: IconName; label: string; value: string }) {
  return (
    <div className="stat">
      <Icon name={icon} size={14} />
      <span>{label}</span>
      <b>{value}</b>
    </div>
  )
}

function EditPanel({ media, edit, analysis, update, onPrompt, working }: SidePanelProps) {
  const isVideo = media.kind === 'video'
  const thumb = analysis?.thumbnails[Math.floor((analysis.thumbnails.length - 1) / 2)]?.url
  const reshaped = edit.aspect !== 'original' && Math.abs({ '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1, '4:5': 0.8 }[edit.aspect] - media.width / media.height) > 0.02
  const quick: [IconName, string][] = isVideo
    ? [
        ['scissors', 'Remove the pauses'],
      ['scissors', 'Remove filler words'],
        ['captions', 'Add bold captions'],
        ['eye', edit.faceTrack ? 'Stop tracking the face' : 'Track the face in vertical video'],
        ['film', 'Cut it to the best 30 seconds'],
        ['zap', 'Make it viral'],
      ]
    : [
        ['sparkles', 'Enhance the colors'],
        ['palette', 'Give it a cinematic look'],
        ['type', 'Add a title'],
      ]
  return (
    <>
      <div className="media-card">
        <span className="media-thumb" style={thumb ? { backgroundImage: `url(${thumb})` } : undefined}>
          {!thumb && <Icon name={isVideo ? 'video' : 'image'} />}
        </span>
        <div>
          <b title={media.name}>{media.name}</b>
          <small>{[isVideo ? formatDuration(media.duration) : 'Photo', `${media.width}×${media.height}`, formatBytes(media.file.size)].join(' · ')}</small>
        </div>
      </div>

      <Section title="Format">
        <Segmented<AspectId>
          value={edit.aspect}
          onChange={(aspect) => update((draft) => void (draft.aspect = aspect))}
          options={(['original', '16:9', '9:16', '1:1', '4:5'] as AspectId[]).map((aspect) => ({
            value: aspect,
            title: aspect === 'original' ? 'Original size' : aspect,
            label: (
              <>
                <AspectGlyph aspect={aspect} />
                {aspect === 'original' ? 'Orig' : aspect}
              </>
            ),
          }))}
        />
        {reshaped && (
          <>
            <Segmented
              value={edit.fit}
              onChange={(fit) => update((draft) => void (draft.fit = fit))}
              options={[
                { value: 'crop', label: 'Fill & crop' },
                { value: 'blur', label: 'Blurred background' },
              ]}
            />
            {edit.fit === 'crop' && <Slider label="Reframe" value={Math.round(edit.focusX * 100)} min={-100} max={100} format={(value) => (value === 0 ? 'Center' : value < 0 ? `Left ${-value}` : `Right ${value}`)} onChange={(value) => update((draft) => { draft.focusX = value / 100; draft.faceTrack = null }, 'focus')} />}
          </>
        )}
        {isVideo && edit.faceTrack && (
          <div className="face-track-status">
            <span>
              <Icon name="eye" size={14} />
              Face tracking · {edit.faceTrack.length} samples
            </span>
            <button className="text-button" onClick={() => update((draft) => void (draft.faceTrack = null))}>
              Stop
            </button>
          </div>
        )}
      </Section>

      {isVideo && (
        <Section title="Pacing">
          <Segmented
            value={edit.speed}
            onChange={(speed) => update((draft) => void (draft.speed = speed))}
            options={[0.75, 1, 1.25, 1.5, 2].map((speed) => ({ value: speed, label: `${speed}×` }))}
          />
          <Toggle label="Punch-in zooms" description="Alternate 1.0× and 1.15× framing on every cut" checked={edit.zoomCuts} onChange={(checked) => update((draft) => void (draft.zoomCuts = checked))} />
        </Section>
      )}

      {isVideo && (
        <Section title="Insights">
          <div className="stats">
            <Stat icon="film" label="Scenes" value={analysis ? String(analysis.scenes.length + 1) : '—'} />
            <Stat icon="scissors" label="Pauses" value={analysis ? (analysis.hasAudio ? String(analysis.silences.length) : 'n/a') : '—'} />
            <Stat icon="audioLines" label="Speech" value={analysis?.hasAudio ? `${Math.round(analysis.speechRatio * 100)}%` : '—'} />
            <Stat icon="layers" label="Clips" value={String(edit.segments.length)} />
          </div>
        </Section>
      )}

      <Section title="Ask the agent">
        <div className="quick-grid">
          {quick.map(([icon, label]) => (
            <button key={label} onClick={() => onPrompt(label)} disabled={working}>
              <Icon name={icon} size={15} />
              {label}
            </button>
          ))}
        </div>
      </Section>
    </>
  )
}

const CAPTION_STYLES: { id: CaptionStyle; name: string; sample: ReactNode }[] = [
  { id: 'bold', name: 'Bold pop', sample: <span className="cap-bold">WORD <em>BY</em> WORD</span> },
  { id: 'highlight', name: 'Highlight', sample: <span className="cap-highlight">Word <em>by</em> word</span> },
  { id: 'clean', name: 'Clean', sample: <span className="cap-clean">Word by word</span> },
]

function TitleSection({ media, edit, update, transcript }: SidePanelProps) {
  return (
    <Section title={media.kind === 'video' ? 'Hook title' : 'Title'}>
      <Toggle label="Show title" checked={edit.title.enabled} disabled={!edit.title.text.trim()} onChange={(checked) => update((draft) => void (draft.title.enabled = checked))} />
      <input
        className="text-input"
        value={edit.title.text}
        placeholder={media.kind === 'video' ? 'e.g. The one habit that changed everything' : 'Add a headline'}
        maxLength={80}
        onChange={(event) =>
          update((draft) => {
            draft.title.text = event.target.value
            draft.title.enabled = event.target.value.trim().length > 0
          }, 'title-text')
        }
      />
      {media.kind === 'video' && <Slider label="On screen" value={edit.title.duration} min={1.5} max={8} step={0.5} format={(value) => `${value}s`} onChange={(value) => update((draft) => void (draft.title.duration = value), 'title-duration')} />}
      {transcript && transcript.words.length > 0 && (
        <button
          className="ghost-button full"
          onClick={() =>
            update((draft) => {
              draft.title.text = hookFromWords(transcript.words)
              draft.title.enabled = true
            })
          }
        >
          <Icon name="wand" size={14} />
          Write from transcript
        </button>
      )}
    </Section>
  )
}

function CaptionsPanel(props: SidePanelProps) {
  const { media, edit, analysis, transcript, groups, update, working, language, onLanguage, onPrompt, onEditCaption, onSeekSource } = props
  if (media.kind === 'image') return <TitleSection {...props} />
  const stale = transcript && transcript.language !== language && transcript.task === 'transcribe'
  return (
    <>
      <Section title="Captions">
        <label className="select-row">
          <span>Spoken language</span>
          <select value={language} onChange={(event) => onLanguage(event.target.value)}>
            {LANGUAGES.map((item) => (
              <option key={item.code} value={item.code}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        {!analysis?.hasAudio ? (
          <p className="panel-note">{analysis ? 'This video has no audio track, so there is no speech to caption.' : 'Analyzing audio…'}</p>
        ) : !transcript ? (
          <div className="cta-card">
            <Icon name="captions" size={20} />
            <b>Word-timed captions</b>
            <p>Speech is transcribed on your device. The first run downloads a 77 MB speech model, then it’s cached.</p>
            <button className="primary-button" disabled={working} onClick={() => onPrompt(`Add captions in ${languageName(language)}`)}>
              <Icon name="sparkles" size={14} />
              Transcribe & add captions
            </button>
          </div>
        ) : (
          <>
            <Toggle label="Show captions" description={`${groups.length} lines · ${transcript.words.length} words`} checked={edit.captions.enabled} onChange={(checked) => update((draft) => void (draft.captions.enabled = checked))} />
            {stale && (
              <button className="ghost-button full" disabled={working} onClick={() => onPrompt(`Add captions in ${languageName(language)}`)}>
                <Icon name="rotate" size={14} />
                Re-transcribe in {languageName(language)}
              </button>
            )}
          </>
        )}
        <div className="caption-styles">
          {CAPTION_STYLES.map((style) => (
            <button key={style.id} className={edit.captions.style === style.id ? 'on' : undefined} onClick={() => update((draft) => void (draft.captions.style = style.id))}>
              <div className="caption-sample">{style.sample}</div>
              <span>{style.name}</span>
            </button>
          ))}
        </div>
        <Slider label="Position" value={Math.round(edit.captions.position * 100)} min={15} max={90} format={(value) => (value < 40 ? 'Top' : value < 65 ? 'Middle' : 'Bottom')} onChange={(value) => update((draft) => void (draft.captions.position = value / 100), 'caption-position')} />
      </Section>

      {transcript && groups.length > 0 && (
        <Section title="Transcript" action={<small className="section-meta">Click a line to jump · edit to fix</small>}>
          <ol className="transcript">
            {groups.slice(0, 400).map((group) => (
              <li key={`${group.id}-${group.start}`}>
                <button onClick={() => onSeekSource(group.start)}>{formatTimecode(group.start).slice(3, 8)}</button>
                <input defaultValue={group.words.map((word) => word.text).join(' ')} onBlur={(event) => event.target.value.trim() && event.target.value !== group.words.map((word) => word.text).join(' ') && onEditCaption(group, event.target.value)} aria-label={`Caption at ${formatSeconds(group.start)}`} />
              </li>
            ))}
          </ol>
        </Section>
      )}

      <TitleSection {...props} />
    </>
  )
}

function ColorPanel({ edit, update, previewImage }: SidePanelProps) {
  const adjust = edit.adjust
  const pct = (value: number) => (value > 0 ? `+${value}` : String(value))
  return (
    <>
      <Section title="Looks">
        <div className="look-grid">
          {LOOKS.map((look) => (
            <LookThumb key={look.id} source={previewImage} look={look.id} active={edit.look === look.id} onClick={() => update((draft) => void (draft.look = look.id))} />
          ))}
        </div>
      </Section>
      <Section
        title="Adjust"
        action={
          <button className="text-button" onClick={() => update((draft) => void (draft.adjust = { ...neutralAdjustments }))}>
            Reset
          </button>
        }
      >
        <Slider label="Brightness" value={adjust.brightness} min={-50} max={50} format={pct} onChange={(value) => update((draft) => void (draft.adjust.brightness = value), 'brightness')} />
        <Slider label="Contrast" value={adjust.contrast} min={-50} max={50} format={pct} onChange={(value) => update((draft) => void (draft.adjust.contrast = value), 'contrast')} />
        <Slider label="Saturation" value={adjust.saturation} min={-100} max={100} format={pct} onChange={(value) => update((draft) => void (draft.adjust.saturation = value), 'saturation')} />
        <Slider label="Warmth" value={adjust.warmth} min={-50} max={50} format={pct} onChange={(value) => update((draft) => void (draft.adjust.warmth = value), 'warmth')} />
      </Section>
    </>
  )
}

function AudioPanel({ edit, analysis, update, normalizeGain }: SidePanelProps) {
  if (analysis && !analysis.hasAudio) return <p className="panel-note">This video has no audio track.</p>
  const gainDb = 20 * Math.log10(normalizeGain)
  return (
    <>
      <Section title="Levels">
        <Toggle label="Mute" checked={edit.audio.muted} onChange={(checked) => update((draft) => void (draft.audio.muted = checked))} />
        <Slider label="Volume" value={Math.round(edit.audio.volume * 100)} min={0} max={200} disabled={edit.audio.muted} format={(value) => `${value}%`} onChange={(value) => update((draft) => void (draft.audio.volume = value / 100), 'volume')} />
        <Toggle label="Normalize" description={`Brings speech to a consistent level (${gainDb >= 0 ? '+' : ''}${gainDb.toFixed(1)} dB)`} checked={edit.audio.normalize} onChange={(checked) => update((draft) => void (draft.audio.normalize = checked))} />
        <Toggle label="Voice cleanup" description="High-pass filter and gentle compression; cannot restore clipped audio" checked={edit.audio.enhance} onChange={(checked) => update((draft) => void (draft.audio.enhance = checked))} />
      </Section>
      {analysis && (
        <Section title="Analysis">
          <div className="stats">
            <Stat icon="audioLines" label="Speech" value={`${Math.round(analysis.speechRatio * 100)}%`} />
            <Stat icon="scissors" label="Pauses" value={String(analysis.silences.length)} />
            <Stat icon="gauge" label="Silence" value={formatSeconds(totalDuration(analysis.silences))} />
          </div>
        </Section>
      )}
    </>
  )
}

function StructurePanel({ media, edit, analysis, update, onSeekSource }: SidePanelProps) {
  const removed = complement(edit.segments, media.duration).filter((range) => range.end - range.start >= 0.1)
  const thumbAt = (time: number) => {
    const thumbs = analysis?.thumbnails ?? []
    return thumbs.reduce((best, thumb) => (Math.abs(thumb.time - time) < Math.abs(best.time - time) ? thumb : best), thumbs[0] ?? { time: 0, url: '' }).url
  }
  return (
    <>
      <div className="structure-summary">
        <div>
          <small>Source</small>
          <b>{formatDuration(media.duration)}</b>
        </div>
        <Icon name="arrowRight" size={14} />
        <div>
          <small>Edit</small>
          <b>{formatDuration(totalDuration(edit.segments) / edit.speed)}</b>
        </div>
        <div>
          <small>Removed</small>
          <b>{formatSeconds(totalDuration(removed))}</b>
        </div>
      </div>
      <Section title={`Kept clips · ${edit.segments.length}`}>
        <ol className="range-list">
          {edit.segments.map((segment, index) => (
            <li key={`${segment.start}-${segment.end}`}>
              <button className="range-main" onClick={() => onSeekSource(segment.start)}>
                <span className="range-thumb" style={{ backgroundImage: `url(${thumbAt(segment.start)})` }} />
                <span>
                  <b>Clip {index + 1}</b>
                  <small>
                    {formatTimecode(segment.start).slice(3, 8)} – {formatTimecode(segment.end).slice(3, 8)} · {formatSeconds(segment.end - segment.start)}
                  </small>
                </span>
              </button>
              <button className="icon-button" title="Remove clip" disabled={edit.segments.length <= 1} onClick={() => update((draft) => void draft.segments.splice(index, 1))}>
                <Icon name="trash" size={14} />
              </button>
            </li>
          ))}
        </ol>
      </Section>
      {removed.length > 0 && (
        <Section
          title={`Removed · ${removed.length}`}
          action={
            <button className="text-button" onClick={() => update((draft) => void (draft.segments = [{ start: 0, end: media.duration }]))}>
              Restore all
            </button>
          }
        >
          <ol className="range-list removed">
            {removed.map((range) => (
              <li key={`${range.start}-${range.end}`}>
                <span className="range-main">
                  <span className="range-thumb" style={{ backgroundImage: `url(${thumbAt(range.start)})` }} />
                  <span>
                    <b>{formatSeconds(range.end - range.start)} removed</b>
                    <small>
                      {formatTimecode(range.start).slice(3, 8)} – {formatTimecode(range.end).slice(3, 8)}
                    </small>
                  </span>
                </span>
                <button className="text-button" onClick={() => update((draft) => void (draft.segments = [...draft.segments, range].sort((a, b) => a.start - b.start)))}>
                  Restore
                </button>
              </li>
            ))}
          </ol>
        </Section>
      )}
    </>
  )
}

export default function SidePanel(props: SidePanelProps) {
  const content = {
    edit: <EditPanel {...props} />,
    captions: <CaptionsPanel {...props} />,
    color: <ColorPanel {...props} />,
    audio: <AudioPanel {...props} />,
    structure: <StructurePanel {...props} />,
  }[props.tab]
  return <div className="side-panel">{content}</div>
}

export function LookStrip({ edit, update, previewImage }: Pick<SidePanelProps, 'edit' | 'update' | 'previewImage'>) {
  return (
    <div className="look-strip">
      <header>
        <b>Looks</b>
        <span>Tap a look to apply it — fine-tune in Color</span>
      </header>
      <div className="look-strip-row">
        {LOOKS.map((look) => (
          <LookThumb key={look.id} source={previewImage} look={look.id} active={edit.look === look.id} width={150} height={96} onClick={() => update((draft) => void (draft.look = look.id))} />
        ))}
      </div>
    </div>
  )
}
