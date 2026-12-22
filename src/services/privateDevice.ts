import { Capacitor, registerPlugin } from '@capacitor/core'

export const isAndroid = Capacitor.getPlatform() === 'android'

interface PrivateDevice {
  readKey(): Promise<{ value?: string }>
  writeKey(options: { value: string }): Promise<void>
  createDocument(options: {
    name: string
    mime: string
    preview: boolean
  }): Promise<{ opened: boolean }>
  writeChunk(options: { data: string }): Promise<void>
  closeDocument(options: { complete: boolean }): Promise<void>
  /** 告知原生层当前是否有图片预览浮层；返回键据此只关预览而不退出应用 */
  setImagePreviewOpen(options: { open: boolean }): Promise<void>
  /** 让原生窗口/系统栏底色跟随页面实际背景色（皮肤切换时同步） */
  setBackgroundColor(options: { color: string }): Promise<void>
}

export const privateDevice = registerPlugin<PrivateDevice>('PrivateDevice')

type BinaryExport = {
  postMessage(data: ArrayBuffer): void
  onmessage: ((event: MessageEvent<string>) => void) | null
}

/** AndroidX WebKit 的二进制通道。最多预读下一块，原生端确认写入后再发送。 */
const writeBinaryZip = async (channel: BinaryExport, blob: Blob) => {
  const block = 1024 * 1024
  const read = (offset: number) => blob.slice(offset, offset + block).arrayBuffer()
  let data = await read(0)
  for (let offset = 0; offset < blob.size; offset += block) {
    let timeout: ReturnType<typeof setTimeout> | undefined
    const sent = new Promise<void>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('Export timed out')), 60000)
      channel.onmessage = (event) => {
        if (event.data === 'ok') {
          resolve()
        } else {
          reject(new Error('Could not write ZIP'))
        }
      }
      channel.postMessage(data)
    })
    try {
      const [, next] = await Promise.all([
        sent,
        offset + block < blob.size ? read(offset + block) : undefined,
      ])
      if (!next) {
        break
      }
      data = next
    } finally {
      clearTimeout(timeout)
      channel.onmessage = null
    }
  }
}

/** Bound the size of each bridge message even when a history ZIP contains many images. */
export async function saveAndroidFile(name: string, blob: Blob, preview = false) {
  const result = await privateDevice.createDocument({
    name,
    preview,
    mime: blob.type || 'application/octet-stream',
  })
  if (!result.opened) {
    return
  }
  let complete = false
  const chunkSize = 192 * 1024
  try {
    const channel = (window as Window & { ChatDemoExport?: BinaryExport }).ChatDemoExport
    if (channel && !preview && blob.type === 'application/zip') {
      await writeBinaryZip(channel, blob)
      complete = true
      return
    }
    for (let offset = 0; offset < blob.size; offset += chunkSize) {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onerror = () => reject(reader.error)
        reader.onload = () => resolve(String(reader.result).split(',')[1])
        reader.readAsDataURL(blob.slice(offset, offset + chunkSize))
      })
      await privateDevice.writeChunk({ data })
    }
    complete = true
  } finally {
    await privateDevice.closeDocument({ complete })
  }
}
