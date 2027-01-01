import { isAndroid } from '../../services/privateDevice.js'
import clsx from 'clsx'
import { memo, useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react'
import {
  IconCameraOutline16,
  IconFileOutline16,
  IconGlobeLanguageOutline14,
  IconPaperclipOutline16,
  IconPhotoOutline16,
  IconSendOutline16,
  IconStopFill16,
  IconThinkOutline14,
} from '../base/icons.js'
import { setSearch, setThinking, useSettings } from '../../services/settings.js'
import { useIsMobile } from '../../app/viewport.js'
import { sendMessage, stopReply, useChatStore } from '../../services/chat/store.js'
import {
  addDraftFiles,
  EMPTY_DRAFT,
  getDraft,
  prepareDraftMessage,
  removeDraftAttachment,
  replaceDraftPhoto,
  retryDraftAttachment,
  setDraftText,
  useDrafts,
  type DraftAttachment,
} from '../../services/chat/drafts.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import { IconButton } from '../base/IconButton.js'
import { Menu } from '../base/Menu.js'
import { Tooltip } from '../base/Tooltip.js'
import { ensureApiKey } from '../settings/settingsDialogState.js'
import { DragMask, useFileDrop } from './DragMask.js'
import { showToast } from '../base/toastState.js'
import { ACCEPT, resolveMimeType, useUploads } from '../../services/attachments.js'
import { canEditPhoto } from '../../utils/photoEditor.js'
import { DraftAttachments } from './DraftAttachments.js'
import { PhotoEditor } from './PhotoEditor.js'
import { useVoiceInput } from './useVoiceInput.js'
import { VoiceButton } from './VoiceButton.js'
import { Spectrum } from './Spectrum.js'
import { useTranslate } from '../../i18n/index.js'
import styles from './ChatInput.module.css'

/** 输入框：自适应高度的文本框 + 文件 + 深度思考与智能搜索开关 + 语音输入 + 发送 / 停止 */
export const ChatInput = memo(function ChatInput({ sessionId }: { sessionId: string | null }) {
  // 切换目标时释放录音、转写和 DOM 状态；文字与附件由草稿服务保留。
  return <Input key={sessionId === null ? 'new' : `session:${sessionId}`} sessionId={sessionId} />
})

const Input = ({ sessionId }: { sessionId: string | null }) => {
  const t = useTranslate()
  const draft = useDrafts((state) => state.drafts.get(sessionId) ?? EMPTY_DRAFT)
  const { text, attachments } = draft
  const setText = (value: string) => setDraftText(sessionId, value)
  const draftReady = useUploads((state) => prepareDraftMessage(draft, state.tasks) !== null)
  const streaming = useChatStore(
    (state) => sessionId !== null && Object.hasOwn(state.streaming, sessionId)
  )
  const thinking = useSettings((state) => state.thinking)
  const importingHistory = useChatStore((state) => state.importingHistory)
  const isMobile = useIsMobile()
  const search = useSettings((state) => state.search)
  const cameraInputRef = useRef<HTMLInputElement>(null)
  const albumInputRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  // 图片压缩期间禁用发送与附件入口；用计数兼容拖拽、粘贴与菜单并发触发
  const [compressing, setCompressing] = useState(false)
  const compressCountRef = useRef(0)
  const [editing, setEditing] = useState<DraftAttachment | null>(null)
  const closeEditor = useCallback(() => setEditing(null), [])
  const editFile = useCallback((item: DraftAttachment) => {
    if (
      useChatStore.getState().importingHistory ||
      !canEditPhoto(resolveMimeType(item.editSource ?? item.file))
    ) {
      return
    }
    textareaRef.current?.blur()
    setEditing(item)
  }, [])

  const acceptFiles = async (files: File[], fromCamera = false) => {
    if (files.length === 0 || useChatStore.getState().importingHistory) {
      return
    }
    compressCountRef.current += 1
    setCompressing(true)
    try {
      const error = await addDraftFiles(
        sessionId,
        files,
        () =>
          // 只在某张图片实际回退原图时提示一次，正常压缩不打扰用户
          showToast({ key: 'imageCompressFallback' }),
        fromCamera
          ? ([item]) => {
              if (item) {
                editFile(item)
              }
            }
          : undefined
      )
      if (error) {
        showToast(error)
      }
    } finally {
      compressCountRef.current -= 1
      if (compressCountRef.current === 0) {
        setCompressing(false)
      }
    }
  }
  const retryFile = useCallback(
    (id: string) => {
      if (!useChatStore.getState().importingHistory && ensureApiKey()) {
        retryDraftAttachment(sessionId, id, useSettings.getState().apiKey ?? '')
      }
    },
    [sessionId]
  )
  const removeFile = useCallback(
    (id: string) => {
      if (!useChatStore.getState().importingHistory) {
        removeDraftAttachment(sessionId, id)
      }
    },
    [sessionId]
  )
  const dragging = useFileDrop(acceptFiles)

  /** 打开隐藏的文件选择器，调用失败（如权限被拒）时提示 */
  const openPicker = (input: HTMLInputElement | null) => {
    try {
      if (!input) {
        throw new Error('File picker input is not mounted')
      }
      // Android 上拍照、相册与文件选择器都由系统组件弹出并自行申请相机/存储权限，
      // 应用自身无需声明这些权限，也不需要新增原生依赖。
      input.click()
    } catch {
      showToast({ key: 'attachPickFailed', type: 'error' })
    }
  }

  const pickFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const files = Array.from(input.files ?? [])
    // 先复制出 File 列表再清空 value，下次选同一个文件仍会触发 change
    input.value = ''
    void acceptFiles(files, input === cameraInputRef.current)
  }

  /** 转写结果插入到光标处，并把光标移到插入内容之后 */
  const voice = useVoiceInput((transcript) => {
    const textarea = textareaRef.current
    const current = getDraft(sessionId).text
    const start = textarea?.selectionStart ?? current.length
    const end = textarea?.selectionEnd ?? current.length
    setText(current.slice(0, start) + transcript + current.slice(end))
    requestAnimationFrame(() => {
      textarea?.focus({ preventScroll: true })
      textarea?.setSelectionRange(start + transcript.length, start + transcript.length)
    })
  })

  // 欢迎页导入后会话 ID 不变，不能依赖卸载取消语音；订阅开始事件也覆盖快速完成的导入。
  const cancelVoice = voice.cancel
  useEffect(
    () =>
      useChatStore.subscribe((state, previous) => {
        if (state.importingHistory && !previous.importingHistory) {
          cancelVoice()
          closeEditor()
        }
      }),
    [cancelVoice, closeEditor]
  )

  // 移动端录音时用频谱替代输入框内容
  const recording = voice.status === 'recording'

  // 草稿文件在本地通过校验即可发送，上传交给会话的附件准备阶段；压缩完成前不允许发送。
  const canSend =
    !importingHistory &&
    !streaming &&
    voice.status === 'idle' &&
    draftReady &&
    !compressing &&
    !editing

  const send = () => {
    if (
      compressing ||
      editing ||
      useChatStore.getState().importingHistory ||
      voice.status !== 'idle' ||
      !prepareDraftMessage(getDraft(sessionId), useUploads.getState().tasks)
    ) {
      return
    }
    // 文本与上传完成态由提交动作读取最新快照，不使用上一次渲染的草稿。
    if (!ensureApiKey() || !sendMessage(sessionId)) {
      return
    }
    stopReadAloud()
    if (isMobile) {
      textareaRef.current?.blur()
    } else {
      textareaRef.current?.focus()
    }
  }

  return (
    <div
      className={clsx(styles.wrapper, sessionId === null ? styles.home : styles.session)}
      data-glass="composer"
      onPointerMove={({ currentTarget, clientX }) => {
        if (!document.body.hasAttribute('data-ds-glass')) {
          return
        }
        const bounds = currentTarget.getBoundingClientRect()
        currentTarget.style.setProperty('--shine-x', `${Math.round(clientX - bounds.left)}px`)
      }}
      onPointerLeave={({ currentTarget }) => currentTarget.style.removeProperty('--shine-x')}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          textareaRef.current?.focus({ preventScroll: true })
        }
      }}
    >
      <DraftAttachments
        items={attachments}
        onRetry={retryFile}
        onRemove={removeFile}
        onEdit={editFile}
      />
      {editing && attachments.includes(editing) ? (
        <PhotoEditor
          file={editing.editSource ?? editing.file}
          onClose={closeEditor}
          onSave={(file) => {
            if (useChatStore.getState().importingHistory) {
              return false
            }
            const result = replaceDraftPhoto(sessionId, editing, file)
            if (!result.replaced && 'error' in result && result.error) {
              showToast(result.error)
            }
            return result.replaced
          }}
        />
      ) : null}
      {compressing ? (
        <div className={styles.compressStatus} role="status">
          {t('imageCompressing')}
        </div>
      ) : null}
      <div className={styles.textareaWrapper}>
        <textarea
          ref={textareaRef}
          className={clsx(styles.textarea, recording && isMobile && styles.textareaHidden)}
          placeholder={t('chatInputPlaceholderChat')}
          rows={2}
          // 移动端不自动聚焦，避免一打开就弹出键盘
          autoFocus={!isMobile}
          disabled={importingHistory}
          enterKeyHint="enter"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onMouseDown={(event) => {
            // 首次点击时手动聚焦，避免 Safari 把整个页面滚到输入框位置。
            if (isMobile && event.button === 0 && document.activeElement !== event.currentTarget) {
              event.preventDefault()
              event.currentTarget.focus({ preventScroll: true })
            }
          }}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files)
            if (files.length > 0) {
              event.preventDefault()
              void acceptFiles(files)
            }
          }}
        />
        {recording && isMobile ? <Spectrum getAnalyser={voice.getAnalyser} /> : null}
        <div className={styles.mirror} aria-hidden>
          {`${text}\n`}
        </div>
      </div>
      <div className={styles.functionRow}>
        {/* 深度思考 / 智能搜索开关：文字始终显示，窄屏换行而不是隐藏 */}
        <div className={styles.toggles}>
          <Tooltip content={t('deactivatedThinkTooltip')}>
            <button
              type="button"
              className={clsx(styles.toggle, thinking && styles.selected)}
              aria-label={t('thinkingSwitch')}
              aria-pressed={thinking}
              onClick={() => setThinking(!thinking)}
            >
              <IconThinkOutline14 />
              <span>{t('thinkingSwitch')}</span>
            </button>
          </Tooltip>
          <Tooltip content={t('deactivatedSearchTooltip')}>
            <button
              type="button"
              className={clsx(styles.toggle, search && styles.selected)}
              aria-label={t('search')}
              aria-pressed={search}
              onClick={() => setSearch(!search)}
            >
              <IconGlobeLanguageOutline14 />
              <span>{t('search')}</span>
            </button>
          </Tooltip>
        </div>
        <div className={styles.right}>
          <VoiceButton
            status={voice.status}
            disabled={!voice.available}
            seconds={voice.seconds}
            onClick={() => {
              if (
                voice.status !== 'idle' ||
                (!useChatStore.getState().importingHistory && ensureApiKey())
              ) {
                void voice.toggle()
              }
            }}
          />
          <Menu
            options={[
              {
                key: 'photo',
                label: t('attachPhoto'),
                icon: <IconCameraOutline16 />,
                onSelect: () => openPicker(cameraInputRef.current),
              },
              {
                key: 'album',
                label: t('attachAlbum'),
                icon: <IconPhotoOutline16 />,
                onSelect: () => openPicker(albumInputRef.current),
              },
              {
                key: 'file',
                label: t('attachFile'),
                icon: <IconFileOutline16 />,
                onSelect: () => openPicker(fileInputRef.current),
              },
            ]}
          >
            {({ toggle }) => (
              <IconButton
                size="m"
                tone="primary"
                icon={<IconPaperclipOutline16 />}
                tooltip={t('uploadFile')}
                disabled={importingHistory || compressing}
                onClick={toggle}
              />
            )}
          </Menu>
          {/* 三个隐藏入口：拍照走系统相机，相册可多选，文件选择器在 Android 上放开类型交给系统筛选 */}
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={pickFiles}
          />
          <input
            ref={albumInputRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={pickFiles}
          />
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            accept={isAndroid ? '*/*' : ACCEPT}
            onChange={pickFiles}
          />
          {streaming && sessionId ? (
            <button
              type="button"
              className={styles.sendButton}
              aria-label={t('chatInputStopButtonTooltip')}
              onClick={() => {
                stopReadAloud()
                stopReply(sessionId)
              }}
            >
              <IconStopFill16 />
            </button>
          ) : (
            <button
              type="button"
              className={clsx(styles.sendButton, !canSend && styles.disabled)}
              aria-label={t('send')}
              aria-disabled={!canSend}
              onClick={send}
            >
              <IconSendOutline16 />
            </button>
          )}
        </div>
      </div>
      {dragging ? <DragMask /> : null}
    </div>
  )
}
