// FrameCut Premium Design System
// Dark, minimal, futuristic creative workspace

export const DESIGN = {
  // Colors — premium dark palette
  colors: {
    background: '#05050a',
    surface: '#0a0a12',
    surfaceElevated: '#0f0f1a',
    border: 'rgba(255, 255, 255, 0.06)',
    borderFocus: 'rgba(124, 58, 237, 0.4)',
    text: '#f4f4f6',
    textMuted: '#94a3b8',
    textDim: '#64748b',
    accent: '#7c3aed',
    accentGlow: 'rgba(124, 58, 237, 0.3)',
    accentSecondary: '#22d3ee',
    success: '#22c55e',
    warning: '#f59e0b',
    error: '#ef4444',
  },

  // Typography
  typography: {
    heading: 'font-display, system-ui, sans-serif',
    body: 'system-ui, sans-serif',
    mono: 'ui-monospace, SFMono-Regular, monospace',
  },

  // Spacing
  spacing: {
    xs: '4px',
    sm: '8px',
    md: '16px',
    lg: '24px',
    xl: '32px',
    xxl: '48px',
  },

  // Border radius
  radius: {
    sm: '8px',
    md: '12px',
    lg: '16px',
    xl: '24px',
    full: '9999px',
  },

  // Transitions
  transition: {
    fast: '150ms cubic-bezier(0.4, 0, 0.2, 1)',
    normal: '300ms cubic-bezier(0.4, 0, 0.2, 1)',
    slow: '500ms cubic-bezier(0.4, 0, 0.2, 1)',
    spring: '400ms cubic-bezier(0.34, 1.56, 0.64, 1)',
  },

  // Shadows
  shadows: {
    sm: '0 1px 2px 0 rgba(0, 0, 0, 0.3)',
    md: '0 4px 6px -1px rgba(0, 0, 0, 0.4), 0 2px 4px -1px rgba(0, 0, 0, 0.2)',
    lg: '0 10px 15px -3px rgba(0, 0, 0, 0.5), 0 4px 6px -2px rgba(0, 0, 0, 0.3)',
    glow: '0 0 40px rgba(124, 58, 237, 0.15)',
  },
} as const

// CSS custom properties injection
export function applyDesignSystem() {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.style.setProperty('--fc-bg', DESIGN.colors.background)
  root.style.setProperty('--fc-surface', DESIGN.colors.surface)
  root.style.setProperty('--fc-surface-elevated', DESIGN.colors.surfaceElevated)
  root.style.setProperty('--fc-border', DESIGN.colors.border)
  root.style.setProperty('--fc-border-focus', DESIGN.colors.borderFocus)
  root.style.setProperty('--fc-text', DESIGN.colors.text)
  root.style.setProperty('--fc-text-muted', DESIGN.colors.textMuted)
  root.style.setProperty('--fc-text-dim', DESIGN.colors.textDim)
  root.style.setProperty('--fc-accent', DESIGN.colors.accent)
  root.style.setProperty('--fc-accent-glow', DESIGN.colors.accentGlow)
  root.style.setProperty('--fc-accent-secondary', DESIGN.colors.accentSecondary)
  root.style.setProperty('--fc-success', DESIGN.colors.success)
  root.style.setProperty('--fc-warning', DESIGN.colors.warning)
  root.style.setProperty('--fc-error', DESIGN.colors.error)
  root.style.setProperty('--fc-radius-md', DESIGN.radius.md)
  root.style.setProperty('--fc-radius-lg', DESIGN.radius.lg)
  root.style.setProperty('--fc-radius-xl', DESIGN.radius.xl)
  root.style.setProperty('--fc-transition-fast', DESIGN.transition.fast)
  root.style.setProperty('--fc-transition-normal', DESIGN.transition.normal)
  root.style.setProperty('--fc-transition-slow', DESIGN.transition.slow)
  root.style.setProperty('--fc-shadow-glow', DESIGN.shadows.glow)
}
