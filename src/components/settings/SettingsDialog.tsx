import { isAndroid, saveAndroidFile } from '../../services/privateDevice.js'
import clsx from 'clsx'
import { cityLocation, type CityPermission } from '../../services/chat/deviceContext.js'
import { setContextPreference } from '../../services/settings.js'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  IconCheckOutline16,
  IconDarkOutline16,
  IconDataOutline16,
  IconDownloadOutline16,
  IconFollowsystemOutline16,
  IconLightOutline16,
  IconSettingsOutline16,
  IconUploadOutline14,
} from '../base/icons.js'
import {
  BackupError,
  clearHistory,
  exportHistory,
  importHistory,
} from '../../services/chat/backup.js'
import { useIsMobile } from '../../app/viewport.js'
import { usePresence } from '../../app/usePresence.js'
import { useChatStore } from '../../services/chat/store.js'
import { regionCodes, getRegionName, provinces } from '../../services/location.js'
import {
  isChineseBrowser,
  setLiquidGlass,
  setLocale,
  setLocation,
  setSkin,
  setThemePreference,
  setTtsVoice,
  CLASSIC_SKINS,
  ILLUSTRATED_SKINS,
  useSettings,
  type SkinId,
  type ThemePreference,
} from '../../services/settings.js'
import { useTranslate, type TranslationKey, type TranslationMessage } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { SkinArt } from '../SkinArt.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import { ApiKeyConfirm, ApiKeyField, useApiKeyEditor } from './ApiKeyField.js'
import { closeSettings, useSettingsDialog, type SettingsSection } from './settingsDialogState.js'
import styles from './Settings.module.css'

/**
 * 设置弹窗：分「通用设置」（主题、皮肤、语言、朗读音色、位置、版本号）与「数据管理」（API Key、导入、导出、删除）。
 * 桌面端为居中弹窗、左侧导航；移动端为底部弹层、导航横排在内容上方
 */
export const SettingsDialog = () => {
  const open = useSettingsDialog((state) => state.open)
  const { mounted, closing } = usePresence(open, 240)
  return mounted ? <SettingsContent closing={closing} /> : null
}

const sections: { value: SettingsSection; label: TranslationKey; icon: ReactNode }[] = [
  {
    value: 'general',
    label: 'settingDialogAsideGeneralOptionLabel',
    icon: <IconSettingsOutline16 />,
  },
  { value: 'data', label: 'settingDialogAsideDataOptionLabel', icon: <IconDataOutline16 /> },
]

// 构建时由 Rspack 从 package.json 写入。
const appVersion = document.querySelector<HTMLMetaElement>('meta[name="application-version"]')?.content

const SettingsContent = ({ closing }: { closing: boolean }) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  // 打开时按调用方指定的分组选中，之后在弹窗内切换
  const [section, setSection] = useState(() => useSettingsDialog.getState().section)
  // 切换分组不丢失正在输入的 API Key 与导入状态
  const apiKeyEditor = useApiKeyEditor()
  const historyImport = useHistoryImport()
  const historyDelete = useHistoryDelete()
  const replacingHistory = useChatStore((state) => state.importingHistory)
  const historyBusy = historyImport.busy || historyDelete.busy || replacingHistory
  return (
    <>
      <Modal
        title={t('appName') + ' · ' + t('settings')}
        closable
        className={styles.dialog}
        overlayClassName={styles.overlay}
        mainClassName={styles.dialogMain}
        closing={closing}
        onClose={() => {
          if (!historyDelete.busy && !historyImport.busy) {
            closeSettings()
          }
        }}
      >
        <div role="tablist" className={styles.navigation}>
          {sections.map((item) => (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={section === item.value}
              className={clsx(styles.navItem, section === item.value && styles.navItemActive)}
              onClick={() => setSection(item.value)}
            >
              {item.icon}
              {t(item.label)}
            </button>
          ))}
        </div>
        <div role="tabpanel" className={styles.content}>
          {section === 'general' ? (
            <>
              <ThemeSetting />
              <GlassSetting />
              <SkinSetting />
              <div className={styles.group}>
                <LocaleSetting />
                <TtsVoiceSetting />
                {!isAndroid && <LocationSetting />}
              </div>
              <div className={styles.group}>
                <ContextSettings />
              </div>
              {appVersion && (
                <SettingCell
                  label={t('appVersion')}
                  status={null}
                  action={<span>{appVersion}</span>}
                />
              )}
            </>
          ) : (
            <>
              <ApiKeyField editor={apiKeyEditor} />
              <div className={styles.group}>
                <ImportHistory historyImport={historyImport} disabled={historyBusy} />
                <ExportHistory disabled={historyBusy} />
              </div>
              <SettingCell
                label={t('deleteAllSessions')}
                status={null}
                action={
                  <Button
                    variant="dangerOutlined"
                    size="m"
                    className={styles.cellButton}
                    disabled={historyBusy}
                    onClick={historyDelete.open}
                  >
                    {t('delete')}
                  </Button>
                }
              />
              {isMobile ? <ApiKeyConfirm editor={apiKeyEditor} /> : null}
            </>
          )}
        </div>
      </Modal>
      {historyImport.file ? <ImportConfirm historyImport={historyImport} /> : null}
      {historyDelete.opened ? <DeleteAllConfirm historyDelete={historyDelete} /> : null}
    </>
  )
}

/** 删除确认保留在设置之上；失败可重试，成功只关闭确认弹窗。 */
const DeleteAllConfirm = ({
  historyDelete,
}: {
  historyDelete: ReturnType<typeof useHistoryDelete>
}) => {
  const t = useTranslate()
  return (
    <Modal
      title={t('deleteAllSessionsModalTitle')}
      className={styles.deleteConfirm}
      onClose={historyDelete.cancel}
      footer={
        <div className={styles.deleteActions} aria-busy={historyDelete.busy}>
          <Button
            variant="outlined"
            autoFocus
            disabled={historyDelete.busy}
            onClick={historyDelete.cancel}
          >
            {t('cancel')}
          </Button>
          <Button
            variant="danger"
            disabled={historyDelete.busy}
            onClick={() => void historyDelete.confirm()}
          >
            {t(historyDelete.busy ? 'historyDeleting' : 'deleteAllSessions')}
          </Button>
        </div>
      }
    >
      {t('deleteAllSessionsModalDescription')}
    </Modal>
  )
}

const useHistoryDelete = () => {
  const [opened, setOpened] = useState(false)
  const [busy, setBusy] = useState(false)
  const deleting = useRef(false)

  const confirm = async () => {
    if (deleting.current) {
      return
    }
    deleting.current = true
    setBusy(true)
    try {
      await clearHistory()
      setOpened(false)
      showToast({ key: 'historyDeleted' })
    } catch {
      showToast({ key: 'historyDeleteFailed', type: 'error' })
    } finally {
      deleting.current = false
      setBusy(false)
    }
  }

  return {
    opened,
    busy,
    open: () => setOpened(true),
    cancel: () => {
      if (!deleting.current) {
        setOpened(false)
      }
    },
    confirm,
  }
}

const ContextSettings = () => {
  const t = useTranslate()
  const city = useSettings((s) => s.autoCity)
  const [permission, setPermission] = useState<CityPermission>('prompt')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!isAndroid) {
      return
    }
    const refresh = () => {
      void cityLocation
        .checkPermissions()
        .then((p) => setPermission(p.city))
        .catch(() => setPermission('denied'))
    }
    refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])
  const active = city && permission === 'granted'
  const changeCity = async () => {
    setBusy(true)
    try {
      if (active) {
        setContextPreference('autoCity', false)
        await cityLocation.forget()
      } else {
        const p = await cityLocation.requestPermissions({ permissions: ['city'] })
        setPermission(p.city)
        setContextPreference('autoCity', p.city === 'granted')
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <SettingCell
        label={t('contextTime')}
        description={t('contextCost')}
        status={null}
        action={null}
      />
      {isAndroid && (
        <SettingCell
          label={t('contextCity')}
          description={t(
            permission === 'granted'
              ? 'cityGranted'
              : permission === 'prompt'
                ? 'cityPrompt'
                : 'cityDenied'
          )}
          status={null}
          action={
            <input
              type="checkbox"
              aria-label={t('contextCity')}
              disabled={busy}
              checked={active}
              onChange={() => void changeCity().catch(() => setPermission('denied'))}
            />
          }
        />
      )}
    </>
  )
}

const LocationSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const location = useSettings((state) => state.location)
  const province =
    location?.region === 'CN'
      ? provinces.find((item) => item.code === location.province)
      : undefined

  return (
    <SettingCell
      label={t('settingsLocation')}
      status={null}
      className={styles.locationCell}
      action={
        <div className={styles.locationSelectors}>
          {isChineseBrowser() ? (
            <>
              <Select
                ariaLabel={t('settingsLocationProvince')}
                className={styles.provinceSelect}
                value={province?.code ?? ''}
                placeholder={t('settingsLocationProvince')}
                options={provinces.map((item) => ({ value: item.code, label: item.name }))}
                onChange={(value) => {
                  if (value !== province?.code) {
                    setLocation({ region: 'CN', province: value })
                  }
                }}
              />
              <Select
                ariaLabel={t('settingsLocationCity')}
                className={styles.citySelect}
                value={province ? (location?.city ?? '') : ''}
                disabled={!province?.cities.length}
                placeholder={t('settingsLocationCity')}
                options={
                  province?.cities.map((item) => ({ value: item.code, label: item.name })) ?? []
                }
                onChange={(value) => {
                  if (province) {
                    setLocation({ region: 'CN', province: province.code, city: value })
                  }
                }}
              />
            </>
          ) : (
            <Select
              ariaLabel={t('settingsLocationRegion')}
              className={styles.regionSelect}
              value={location?.region ?? ''}
              placeholder={t('settingsLocationRegion')}
              options={regionCodes
                .map((code) => ({ value: code, label: getRegionName(code, locale) }))
                .sort((a, b) => a.label.localeCompare(b.label, locale))}
              onChange={(value) => setLocation({ region: value })}
            />
          )}
        </div>
      }
    />
  )
}

const LocaleSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  return (
    <SettingCell
      label={t('settingsLocalePreference')}
      status={null}
      action={
        <Select
          ariaLabel={t('settingsLocalePreference')}
          value={locale}
          options={[
            { value: 'zh-CN', label: t('settingsLocaleZhCN'), lang: 'zh-CN' },
            { value: 'en-US', label: t('settingsLocaleEnUS'), lang: 'en' },
          ]}
          onChange={setLocale}
        />
      }
    />
  )
}

/** 朗读音色：stella（海星，女声）/ tide（暗潮，男声） */
const TtsVoiceSetting = () => {
  const t = useTranslate()
  const ttsVoice = useSettings((state) => state.ttsVoice)
  return (
    <SettingCell
      label={t('settingsTtsVoice')}
      status={null}
      action={
        <Select
          ariaLabel={t('settingsTtsVoice')}
          value={ttsVoice}
          options={[
            { value: 'stella', label: t('settingsTtsVoiceStella') },
            { value: 'tide', label: t('settingsTtsVoiceTide') },
          ]}
          onChange={setTtsVoice}
        />
      }
    />
  )
}

/** 覆盖导入的二次确认，叠在设置弹窗上 */
const ImportConfirm = ({
  historyImport,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
}) => {
  const t = useTranslate()
  const busy = historyImport.busy
  return (
    <Modal
      title={t(busy ? 'historyImportingTitle' : 'historyImportConfirmTitle')}
      className={styles.importConfirm}
      onClose={() => {
        if (!busy) {
          historyImport.cancel()
        }
      }}
      footer={
        busy ? undefined : (
          <>
            <Button variant="outlined" size="m" autoFocus onClick={historyImport.cancel}>
              {t('cancel')}
            </Button>
            <Button variant="dangerOutlined" size="m" onClick={() => void historyImport.confirm()}>
              {t('historyImportConfirm')}
            </Button>
          </>
        )
      }
    >
      {busy ? (
        <div className={styles.importProgress}>
          <div className={styles.importProgressText}>
            {t('historyImportProgress', { progress: historyImport.progress })}
          </div>
          <div
            className={styles.importProgressTrack}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={historyImport.progress}
          >
            <div
              className={styles.importProgressFill}
              style={{ width: `${historyImport.progress}%` }}
            />
          </div>
        </div>
      ) : (
        <div className={styles.importConfirmText}>{t('historyImportConfirmDescription')}</div>
      )}
    </Modal>
  )
}

const themeOptions: { value: ThemePreference; label: TranslationKey; icon: ReactNode }[] = [
  {
    value: 'light',
    label: 'avatarMenuSettingsDialogThemeSelectLightOption',
    icon: <IconLightOutline16 />,
  },
  {
    value: 'dark',
    label: 'avatarMenuSettingsDialogThemeSelectDarkOption',
    icon: <IconDarkOutline16 />,
  },
  {
    value: 'system',
    label: 'avatarMenuSettingsDialogThemeSelectSystemOption',
    icon: <IconFollowsystemOutline16 />,
  },
]

/**
 * 主题项：标题下方浅色 / 深色 / 跟随系统三个选块。
 * 与下方语言选项连续排列。
 */
const ThemeSetting = () => {
  const t = useTranslate()
  const themePreference = useSettings((state) => state.themePreference)
  const label = t('avatarMenuSettingsDialogThemeItemLabel')
  return (
    <div className={styles.theme}>
      {label}
      <div role="radiogroup" aria-label={label} className={styles.themeOptions}>
        {themeOptions.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={themePreference === option.value}
            className={clsx(
              styles.themeOption,
              themePreference === option.value && styles.themeOptionSelected
            )}
            onClick={() => setThemePreference(option.value)}
          >
            {option.icon}
            {t(option.label)}
          </button>
        ))}
      </div>
    </div>
  )
}

const GlassSetting = () => {
  const t = useTranslate()
  const enabled = useSettings((state) => state.liquidGlass)
  return (
    <label className={styles.glassSetting}>
      {t('settingsLiquidGlass')}
      <input
        type="checkbox"
        role="switch"
        checked={enabled}
        onChange={(event) => setLiquidGlass(event.currentTarget.checked)}
      />
    </label>
  )
}

const skinLabels: Record<SkinId, TranslationKey> = {
  classic: 'skinClassic',
  'black-gold': 'skinBlackGold',
  rose: 'skinRose',
  amber: 'skinAmber',
  jade: 'skinJade',
  orbit: 'skinOrbit',
  tide: 'skinTide',
  sunset: 'skinSunset',
  ink: 'skinInk',
}

/** 两组共享一项偏好，方向键可以连续切换所有皮肤。 */
const SkinSetting = () => {
  const t = useTranslate()
  const skin = useSettings((state) => state.skin)
  const renderOption = (id: SkinId) => (
    <label
      key={id}
      data-preview={id}
      className={clsx(styles.skinOption, skin === id && styles.skinOptionSelected)}
    >
      <input
        type="radio"
        name="skin"
        value={id}
        checked={skin === id}
        onChange={() => setSkin(id)}
      />
      <span className={styles.skinSwatch} aria-hidden="true">
        <SkinArt skin={id} />
      </span>
      {t(skinLabels[id])}
      {skin === id && (
        <span className={styles.skinCheck} aria-hidden="true">
          <IconCheckOutline16 />
        </span>
      )}
    </label>
  )
  return (
    <div role="radiogroup" aria-label={t('settingsSkin')} className={styles.theme}>
      {t('classicSkins')}
      <div role="group" aria-label={t('classicSkins')} className={styles.classicSkins}>
        {CLASSIC_SKINS.map(renderOption)}
      </div>
      {t('illustratedSkins')}
      <div role="group" aria-label={t('illustratedSkins')} className={styles.illustratedSkins}>
        {ILLUSTRATED_SKINS.map(renderOption)}
      </div>
    </div>
  )
}

/** `reason` 为失败原因的文案 key，展示时按当前语言翻译后填入 `message` 参数。 */
type Status = (TranslationMessage & { error?: boolean; reason?: TranslationKey }) | null

/** 导出失败附带原因：预期的错误用对应文案作原因，其他错误用错误信息。 */
const errorStatus = (key: TranslationKey, error: unknown): Status => ({
  key,
  ...(error instanceof BackupError
    ? { reason: error.key }
    : { params: { message: error instanceof Error ? error.message : String(error) } }),
  error: true,
})

const SettingCell = ({
  label,
  description,
  status,
  action,
  className,
}: {
  label: string
  description?: string
  status: Status
  action: ReactNode
  className?: string
}) => {
  const t = useTranslate()
  return (
    <div className={clsx(styles.cell, styles.row, className)}>
      <div className={styles.text}>
        <div className={styles.label}>{label}</div>
        {status || description ? (
          <div className={clsx(styles.description, status?.error && styles.error)}>
            {status
              ? t(status.key, status.reason ? { message: t(status.reason) } : status.params)
              : description}
          </div>
        ) : null}
      </div>
      {action}
    </div>
  )
}

/** 选文件后先提示覆盖；确认后显示 0~100% 估算进度，完成后收起弹窗并提示结果。 */
const useHistoryImport = () => {
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0)
  const [status, setStatus] = useState<Status>(null)
  const importing = useRef(false)

  const confirm = async () => {
    if (!file || importing.current) {
      return
    }
    importing.current = true
    setBusy(true)
    setProgress(0)
    setStatus(null)
    try {
      const count = await importHistory(file, (value) => {
        setProgress(Math.max(0, Math.min(99, Math.round(value * 100))))
      })
      // 提交完成时让进度条明确走到 100%，再收起弹窗
      setProgress(100)
      await new Promise((resolve) => window.setTimeout(resolve, 180))
      setStatus({ key: count === 1 ? 'historyImportedOne' : 'historyImported', params: { count } })
    } catch (error) {
      setStatus(errorStatus('historyImportFailed', error))
    } finally {
      importing.current = false
      setBusy(false)
      setProgress(0)
      setFile(null)
    }
  }

  return {
    file,
    busy,
    progress,
    status,
    select: setFile,
    cancel: () => {
      if (!importing.current) {
        setFile(null)
      }
    },
    confirm,
  }
}

/** 导入 = 覆盖：用选中文件替换本地全部会话与附件。 */
const ImportHistory = ({
  historyImport,
  disabled,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
  disabled: boolean
}) => {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)

  return (
    <SettingCell
      label={t('historyImport')}
      description={t('historyImportDescription')}
      status={historyImport.status}
      action={
        <>
          <Button
            variant="outlined"
            size="m"
            className={clsx(styles.cellButton, styles.uploadButton)}
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
          >
            <IconUploadOutline14 />
            {t('upload')}
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept=".zip,application/zip,application/x-zip-compressed,application/octet-stream"
            className={styles.fileInput}
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) {
                historyImport.select(file)
              }
            }}
          />
        </>
      }
    />
  )
}

/** 将全部会话及图片导出为 ZIP 文件并下载 */
const ExportHistory = ({ disabled }: { disabled: boolean }) => {
  const t = useTranslate()
  const empty = useChatStore((state) => state.sessions.length === 0)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status>(null)

  const onExport = async () => {
    setBusy(true)
    setStatus(null)
    try {
      const { name, blob } = await exportHistory()
      if (isAndroid) {
        await saveAndroidFile(name, blob)
        return
      }
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    } catch (error) {
      setStatus(errorStatus('historyExportFailed', error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingCell
      label={t('exportAllLabel')}
      description={t('historyExportDescription')}
      status={status}
      action={
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          disabled={disabled || busy || empty}
          onClick={() => void onExport()}
        >
          <IconDownloadOutline16 />
          {t('exportAllDownload')}
        </Button>
      }
    />
  )
}
