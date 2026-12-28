// 正文和每个展开的思考块各有一个 Markdown 根节点，段落之间不设边界。
export const replyTextSelector = '[data-android-replies] .ds-markdown'

const replyOf = (node: Node) =>
  (node instanceof Element ? node : node.parentElement)?.closest(replyTextSelector)

// React 追加同一个文本节点、Prism 重建高亮节点时，浏览器会把选区端点移回开头。
// 只观察当前选区所在的块，按可见文本节点的位置恢复，不暂停流式渲染。
const watchSelection = (root: Element, selection: Selection) => {
  const range = selection.getRangeAt(0)
  const common = range.commonAncestorContainer
  const block =
    (common instanceof Element ? common : common.parentElement)?.closest('p, pre') ?? root
  const backwards =
    selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset
  const before = document.createRange()
  before.selectNodeContents(block)
  before.setEnd(range.startContainer, range.startOffset)
  const start = before.toString().length
  const text = range.toString()
  const observer = new MutationObserver(() => {
    // Range 随 DOM 变化。用户已更换或取消选区时，不恢复旧选区。
    if (
      !block.isConnected ||
      !selection.rangeCount ||
      selection.getRangeAt(0) !== range ||
      !text ||
      range.toString() === text ||
      !block.textContent?.startsWith(text, start)
    ) {
      return
    }
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
    let offset = 0
    let first: [Node, number] | undefined
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const next = offset + (node as Text).length
      if (!first && start < next) {
        first = [node, start - offset]
      }
      if (first && start + text.length <= next) {
        const last: [Node, number] = [node, start + text.length - offset]
        if (backwards) {
          selection.setBaseAndExtent(...last, ...first)
        } else {
          selection.setBaseAndExtent(...first, ...last)
        }
        return
      }
      offset = next
    }
  })
  observer.observe(block, { characterData: true, childList: true, subtree: true })
  return observer
}

/** 保留 WebView 的长按、手柄和浮动菜单，只在选区越界时调整端点。 */
export const bindReplySelection = () => {
  let active: Element | null = null
  let observer: MutationObserver | undefined

  const sync = () => {
    const selection = document.getSelection()
    if (!selection?.anchorNode || !selection.focusNode || selection.isCollapsed) {
      active = null
      return
    }
    const { anchorNode, anchorOffset, focusNode, focusOffset } = selection
    const anchor = replyOf(anchorNode)
    const focus = replyOf(focusNode)
    if (anchor && anchor === focus) {
      active = anchor
      return selection
    }

    // Android 的“全选”可把两个端点同时移到消息外，拖动起始手柄也可能移动锚点。
    const range = selection.getRangeAt(0)
    if (!active?.isConnected || !range.intersectsNode(active)) {
      active = anchor ?? null
    }
    if (!active) {
      return
    }
    const bounds = document.createRange()
    bounds.selectNodeContents(active)
    const clamp = (node: Node, offset: number): [Node, number] => {
      const side = bounds.comparePoint(node, offset)
      if (side < 0) {
        return [bounds.startContainer, bounds.startOffset]
      }
      if (side > 0) {
        return [bounds.endContainer, bounds.endOffset]
      }
      return [node, offset]
    }
    selection.setBaseAndExtent(...clamp(anchorNode, anchorOffset), ...clamp(focusNode, focusOffset))
    return selection
  }

  const onCopy = (event: ClipboardEvent) => {
    if (event.defaultPrevented || !event.clipboardData) {
      return
    }
    // 包括整条复制和代码复制在内的 textarea 兼容路径仍交由浏览器处理。
    if (
      event.target instanceof Element &&
      event.target.closest('input, textarea, [contenteditable]')
    ) {
      return
    }
    const selection = sync()
    if (!selection || selection.isCollapsed) {
      return
    }
    event.clipboardData.setData('text/plain', selection.toString())
    event.preventDefault()
  }

  const onChange = () => {
    observer?.disconnect()
    const selection = sync()
    observer =
      active && selection && !selection.isCollapsed ? watchSelection(active, selection) : undefined
  }
  document.addEventListener('selectionchange', onChange)
  document.addEventListener('copy', onCopy)
  return () => {
    observer?.disconnect()
    document.removeEventListener('selectionchange', onChange)
    document.removeEventListener('copy', onCopy)
  }
}
