import type { RefObject } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  photoLabelSizeFactor,
  type PhotoLabel,
  type PhotoTextLayout,
} from '../../utils/photoEditor.js'
import { PhotoRange } from './PhotoRange.js'
import styles from './PhotoEditor.module.css'

const colors = [
  '#ffffff',
  '#101010',
  '#ff574c',
  '#ff9d44',
  '#ffd05c',
  '#54de9a',
  '#67aaff',
  '#ae93f9',
]
const options = [
  ['bold', 'photoTextBold', 'B'],
  ['italic', 'photoTextItalic', 'I'],
  ['outline', 'photoTextOutline', 'A'],
] as const
const layouts = [
  ['left', 'photoTextLeft'],
  ['center', 'photoTextCenter'],
  ['right', 'photoTextRight'],
  ['top', 'photoTextTop'],
  ['middle', 'photoTextMiddle'],
  ['bottom', 'photoTextBottom'],
] as const satisfies readonly (readonly [PhotoTextLayout, string])[]

export const PhotoTextPanel = ({
  label,
  input,
  onChange,
  onCancel,
  onConfirm,
}: {
  label: PhotoLabel
  input: RefObject<HTMLTextAreaElement>
  onChange: (label: PhotoLabel) => void
  onCancel: () => void
  onConfirm: () => void
}) => {
  const t = useTranslate()
  const opacity = Math.round(label.opacity * 100)
  return (
    <section className={styles.textPanel} aria-label={t('photoTextEdit')}>
      <div className={styles.textEntry}>
        <button type="button" onClick={onCancel}>
          {t('cancel')}
        </button>
        <textarea
          ref={input}
          rows={label.text.includes('\n') ? 2 : 1}
          maxLength={100}
          aria-label={t('photoTextPlaceholder')}
          placeholder={t('photoTextPlaceholder')}
          value={label.text}
          onChange={(event) => onChange({ ...label, text: event.target.value })}
        />
        <button
          type="button"
          className={styles.primary}
          data-ds-button="primary"
          onClick={onConfirm}
          disabled={!label.text.trim()}
        >
          {t('confirm')}
        </button>
      </div>
      <div className={styles.textStyleControls}>
        <div className={styles.textColors} role="group" aria-label={t('photoColor')}>
          {colors.map((color) => (
            <button
              key={color}
              type="button"
              aria-label={`${t('photoColor')} ${color}`}
              aria-pressed={label.color === color}
              onClick={() => onChange({ ...label, color })}
            >
              <span style={{ background: color }} />
            </button>
          ))}
          <input
            type="color"
            value={label.color}
            aria-label={t('photoColor')}
            onChange={(event) => onChange({ ...label, color: event.target.value })}
          />
        </div>
        <div className={styles.textStyleRow} role="group" aria-label={t('photoTextStyle')}>
          {options.map(([key, title, symbol]) => (
            <button
              key={key}
              type="button"
              data-text-style={key}
              aria-label={t(title)}
              title={t(title)}
              aria-pressed={label[key]}
              onClick={() => onChange({ ...label, [key]: !label[key] })}
            >
              {symbol}
            </button>
          ))}
        </div>
        <div className={styles.textAlignment} role="group" aria-label={t('photoTextAlignment')}>
          {layouts.map(([layout, title]) => (
            <button
              key={layout}
              type="button"
              aria-label={t(title)}
              title={t(title)}
              aria-pressed={label.layout === layout}
              onClick={() => onChange({ ...label, layout })}
            >
              <span className={styles.alignmentIcon} data-layout={layout} aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
            </button>
          ))}
        </div>
        <PhotoRange
          label={t('photoTextOpacity')}
          min={0}
          max={100}
          value={opacity}
          readout={`${opacity}%`}
          onChange={(value) => onChange({ ...label, opacity: value / 100 })}
          disabled={false}
        />
        <PhotoRange
          label={t('photoTextSize')}
          min={0}
          max={100}
          value={label.sizeSetting}
          onChange={(value) =>
            onChange({
              ...label,
              sizeSetting: value,
              size:
                (label.size * photoLabelSizeFactor(value)) /
                photoLabelSizeFactor(label.sizeSetting),
            })
          }
          disabled={false}
        />
      </div>
    </section>
  )
}
