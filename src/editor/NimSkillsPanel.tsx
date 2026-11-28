import { useState } from 'react'
import { Icon } from '../components/Icon'
import { buildNimEditPrompt, NIM_EDITING_SKILLS, NIM_MODELS, type NimModelId } from '../ai/nimSkills'
import type { MediaKind } from '../lib/types'

export default function NimSkillsPanel({ kind, onClose }: { kind: MediaKind | null; onClose: () => void }) {
  const [selectedSkillId, setSelectedSkillId] = useState(NIM_EDITING_SKILLS[0].id)
  const [selectedModel, setSelectedModel] = useState<NimModelId>(NIM_EDITING_SKILLS[0].recommendedModel)
  const [instruction, setInstruction] = useState('')
  const [status, setStatus] = useState('')
  const selectedSkill = NIM_EDITING_SKILLS.find((skill) => skill.id === selectedSkillId) ?? NIM_EDITING_SKILLS[0]
  const prompt = buildNimEditPrompt(selectedSkill, instruction)

  const chooseSkill = (skillId: string) => {
    const skill = NIM_EDITING_SKILLS.find((candidate) => candidate.id === skillId)
    if (!skill) return
    setSelectedSkillId(skill.id)
    setSelectedModel(skill.recommendedModel)
  }

  const copyPrompt = async () => {
    if (!prompt) {
      setStatus('Describe the edit you want before copying its prompt.')
      return
    }
    try {
      await navigator.clipboard.writeText(prompt)
      setStatus('Prompt copied. No image was uploaded.')
    } catch (error) {
      setStatus(error instanceof Error ? `Could not copy prompt: ${error.message}` : 'Could not copy prompt.')
    }
  }

  const requestEdit = () => {
    if (kind !== 'image') {
      setStatus('Open an image project before preparing a NIM photo edit.')
      return
    }
    if (!prompt) {
      setStatus('Describe the photo edit you want first.')
      return
    }
    setStatus('The NVIDIA NIM API is not connected. No image was uploaded and no edit was generated.')
  }

  return (
    <div className="nim-skills-modal" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="nim-skills-dialog" role="dialog" aria-modal="true" aria-labelledby="nim-skills-title">
        <header className="nim-skills-header">
          <div>
            <span className="nim-kicker">FRAMECUT · IMAGE WORKFLOW</span>
            <h2 id="nim-skills-title">NVIDIA NIM photo skills</h2>
            <p>Turn a creative brief into a model-aware prompt for a professional image edit.</p>
          </div>
          <button className="nim-close" onClick={onClose} aria-label="Close NIM photo skills">
            <Icon name="x" size={18} />
          </button>
        </header>

        <div className="nim-skills-content">
          <div className="nim-skill-grid">
            {NIM_EDITING_SKILLS.map((skill) => (
              <button
                key={skill.id}
                className={`nim-skill-option${selectedSkillId === skill.id ? ' selected' : ''}`}
                onClick={() => chooseSkill(skill.id)}
                aria-pressed={selectedSkillId === skill.id}
              >
                <b>{skill.name}</b>
                <span>{skill.summary}</span>
              </button>
            ))}
          </div>

          <label className="nim-field">
            <span>NVIDIA NIM model</span>
            <select
              value={selectedModel}
              onChange={(event) => {
                const model = NIM_MODELS.find((candidate) => candidate.id === event.target.value)
                if (model) setSelectedModel(model.id)
              }}
            >
              {NIM_MODELS.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.name}
                </option>
              ))}
            </select>
            <small>{NIM_MODELS.find((model) => model.id === selectedModel)?.capability}</small>
          </label>

          <label className="nim-field">
            <span>Describe the edit</span>
            <textarea
              value={instruction}
              onChange={(event) => setInstruction(event.target.value)}
              placeholder={selectedSkill.example}
              maxLength={1000}
              rows={3}
            />
          </label>

          <div className="nim-prompt-review">
            <span>COMPOSED PROMPT</span>
            <p>{prompt || 'Describe the change you want to see. FrameCut will combine it with the selected professional editing guidance.'}</p>
          </div>

          <div className="nim-skills-actions">
            <button className="nim-copy-prompt" onClick={() => void copyPrompt()} disabled={!prompt}>
              <Icon name="copy" size={15} />
              Copy prompt
            </button>
            <button className="nim-generate" onClick={requestEdit}>
              <Icon name="sparkles" size={15} />
              Generate edit
            </button>
          </div>
          <p className="nim-api-notice">API pending: generation is not connected. This panel never uploads your image or sends a request to NVIDIA.</p>
          {status && <p className="nim-status-message" role="status">{status}</p>}
        </div>
      </section>
    </div>
  )
}
