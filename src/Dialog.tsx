import { useState, useEffect, useRef, type ReactNode } from 'react'

// ===== Dialog Types =====
export type DialogConfig =
  | { kind: 'confirm'; title: string; message: string; confirmText?: string; cancelText?: string; danger?: boolean; onConfirm: () => void }
  | { kind: 'prompt'; title: string; message?: string; placeholder?: string; defaultValue?: string; multiline?: boolean; confirmText?: string; cancelText?: string; onConfirm: (value: string) => void }
  | { kind: 'select'; title: string; message?: string; options: { value: string; label: string }[]; defaultValue?: string; confirmText?: string; cancelText?: string; onConfirm: (value: string) => void }
  | { kind: 'form'; title: string; fields: { key: string; label: string; type?: 'text' | 'textarea' | 'select'; placeholder?: string; defaultValue?: string; options?: { value: string; label: string }[] }[]; confirmText?: string; cancelText?: string; onConfirm: (values: Record<string, string>) => void }

// ===== Dialog Manager (hook) =====
export function useDialog() {
  const [dialog, setDialog] = useState<DialogConfig | null>(null)

  const close = () => setDialog(null)

  const confirm = (config: Omit<Extract<DialogConfig, { kind: 'confirm' }>, 'kind'>) =>
    new Promise<boolean>((resolve) => {
      setDialog({ ...config, kind: 'confirm', onConfirm: () => { close(); resolve(true) } })
      // can't easily hook cancel from here, so we resolve(false) via Dialog component calling close
    })

  const showDialog = (config: DialogConfig) => setDialog(config)

  return { dialog, setDialog, close, showDialog, confirm }
}

// ===== Dialog Component =====
export function Dialog({
  config,
  onClose,
}: {
  config: DialogConfig
  onClose: () => void
}) {
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(null)
  const [promptValue, setPromptValue] = useState(
    config.kind === 'prompt' ? (config.defaultValue || '') : ''
  )
  const [selectValue, setSelectValue] = useState(
    config.kind === 'select' ? (config.defaultValue || config.options[0]?.value || '') : ''
  )
  const [formValues, setFormValues] = useState<Record<string, string>>(() => {
    if (config.kind === 'form') {
      const vals: Record<string, string> = {}
      config.fields.forEach(f => { vals[f.key] = f.defaultValue || '' })
      return vals
    }
    return {}
  })

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [onClose])

  useEffect(() => {
    // Focus the first input/select after mount
    setTimeout(() => {
      if (config.kind === 'prompt' && inputRef.current) {
        inputRef.current.focus()
        if (inputRef.current instanceof HTMLInputElement) inputRef.current.select()
      } else if (config.kind === 'select' && inputRef.current) {
        inputRef.current.focus()
      } else if (config.kind === 'form') {
        const first = document.querySelector<HTMLElement>('.dialog-field-input')
        first?.focus()
      }
    }, 50)
  }, [config.kind])

  const handleConfirm = () => {
    switch (config.kind) {
      case 'confirm':
        config.onConfirm()
        break
      case 'prompt':
        config.onConfirm(promptValue)
        break
      case 'select':
        config.onConfirm(selectValue)
        break
      case 'form':
        config.onConfirm(formValues)
        break
    }
    onClose()
  }

  const confirmText = 'confirmText' in config ? (config.confirmText || '确定') : '确定'
  const cancelText = 'cancelText' in config ? (config.cancelText || '取消') : '取消'
  const isDanger = config.kind === 'confirm' && config.danger

  return (
    <div className="dialog-overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="dialog-box" style={{ width: config.kind === 'form' ? 520 : 440 }}>
        <div className="dialog-header">
          <div className="dialog-title-text">{config.title}</div>
          <button className="dialog-close-btn" onClick={onClose}>✕</button>
        </div>
        <div className="dialog-body">
          {/* Confirm */}
          {config.kind === 'confirm' && (
            <div className="dialog-message">{config.message}</div>
          )}

          {/* Prompt */}
          {config.kind === 'prompt' && (
            <>
              {config.message && <div className="dialog-message" style={{ marginBottom: '10px' }}>{config.message}</div>}
              {config.multiline ? (
                <textarea
                  ref={inputRef as React.RefObject<HTMLTextAreaElement>}
                  className="dialog-input"
                  value={promptValue}
                  onChange={e => setPromptValue(e.target.value)}
                  placeholder={config.placeholder}
                  rows={3}
                  style={{ resize: 'vertical' }}
                  onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) handleConfirm() }}
                />
              ) : (
                <input
                  ref={inputRef as React.RefObject<HTMLInputElement>}
                  className="dialog-input"
                  type="text"
                  value={promptValue}
                  onChange={e => setPromptValue(e.target.value)}
                  placeholder={config.placeholder}
                  onKeyDown={e => { if (e.key === 'Enter') handleConfirm() }}
                />
              )}
            </>
          )}

          {/* Select */}
          {config.kind === 'select' && (
            <>
              {config.message && <div className="dialog-message" style={{ marginBottom: '10px' }}>{config.message}</div>}
              <select ref={inputRef as React.RefObject<HTMLSelectElement>} className="dialog-input" value={selectValue} onChange={e => setSelectValue(e.target.value)}>
                {config.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </>
          )}

          {/* Form */}
          {config.kind === 'form' && (
            <div className="dialog-form">
              {config.fields.map(f => (
                <div key={f.key} className="dialog-field">
                  <label className="dialog-field-label">{f.label}</label>
                  {f.type === 'textarea' ? (
                    <textarea
                      className="dialog-field-input"
                      value={formValues[f.key] || ''}
                      onChange={e => setFormValues(v => ({ ...v, [f.key]: e.target.value }))}
                      placeholder={f.placeholder}
                      rows={2}
                      style={{ resize: 'vertical' }}
                    />
                  ) : f.type === 'select' ? (
                    <select
                      className="dialog-field-input"
                      value={formValues[f.key] || ''}
                      onChange={e => setFormValues(v => ({ ...v, [f.key]: e.target.value }))}
                    >
                      <option value="">{f.placeholder || '请选择...'}</option>
                      {f.options?.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  ) : (
                    <input
                      className="dialog-field-input"
                      type="text"
                      value={formValues[f.key] || ''}
                      onChange={e => setFormValues(v => ({ ...v, [f.key]: e.target.value }))}
                      placeholder={f.placeholder}
                      onKeyDown={e => { if (e.key === 'Enter') handleConfirm() }}
                    />
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="dialog-actions">
          <button className="btn btn-ghost" onClick={onClose}>{cancelText}</button>
          <button
            className={isDanger ? 'btn btn-danger' : 'btn btn-primary'}
            onClick={handleConfirm}
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  )
}
