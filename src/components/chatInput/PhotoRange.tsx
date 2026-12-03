import { useRef, type CSSProperties, type PointerEvent } from 'react'
import { useTranslate } from '../../i18n/index.js'
import styles from './PhotoEditor.module.css'

type PhotoRangeProps = {
  label: string
  value: number
  min: number
  max: number
  readout?: string | number
  disabled: boolean
  onChange: (value: number) => void
}

// Keep the native range for keyboard and accessibility, but handle touch directly. The chat's
// page-scroll guard cancels touchmove, so relying on the browser's default range drag is unreliable.
export const PhotoRange = ({
  label,
  value,
  min,
  max,
  readout = value,
  disabled,
  onChange,
}: PhotoRangeProps) => {
  const t = useTranslate()
  const grabOffset = useRef(0)
  const thumbRadius = 9
  const dragTo = (event: PointerEvent<HTMLInputElement>) => {
    const { left, width } = event.currentTarget.getBoundingClientRect()
    const fraction =
      (event.clientX - grabOffset.current - left - thumbRadius) /
      Math.max(1, width - thumbRadius * 2)
    onChange(Math.min(max, Math.max(min, Math.round(min + fraction * (max - min)))))
  }

  return (
    <div className={styles.slider}>
      <span>{label}</span>
      <button
        type="button"
        aria-label={t('photoStepDown', { label })}
        disabled={disabled || value <= min}
        onClick={() => onChange(value - 1)}
      >
        −
      </button>
      <input
        type="range"
        min={min}
        max={max}
        step={1}
        value={value}
        style={
          {
            '--photo-range-progress': `${max > min ? ((value - min) / (max - min)) * 100 : 0}%`,
          } as CSSProperties
        }
        aria-label={label}
        aria-valuetext={String(readout)}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
        onPointerDown={(event) => {
          if (disabled || !event.isPrimary || event.button !== 0) {
            return
          }
          event.preventDefault()
          event.currentTarget.focus({ preventScroll: true })
          event.currentTarget.setPointerCapture(event.pointerId)
          const { left, width } = event.currentTarget.getBoundingClientRect()
          const center =
            left +
            thumbRadius +
            (width - thumbRadius * 2) * ((value - min) / Math.max(1, max - min))
          const offset = event.clientX - center
          grabOffset.current = Math.abs(offset) <= thumbRadius ? offset : 0
          if (!grabOffset.current) {
            dragTo(event)
          }
        }}
        onPointerMove={(event) => {
          if (!disabled && event.currentTarget.hasPointerCapture(event.pointerId)) {
            dragTo(event)
          }
        }}
      />
      <button
        type="button"
        aria-label={t('photoStepUp', { label })}
        disabled={disabled || value >= max}
        onClick={() => onChange(value + 1)}
      >
        +
      </button>
      <output>{readout}</output>
    </div>
  )
}
