import type { ILLUSTRATED_SKINS, SkinId } from '../services/settings.js'

const illustrations: Partial<Record<SkinId, string>> = {
  orbit: new URL('../assets/skins/orbit.webp', import.meta.url).href,
  tide: new URL('../assets/skins/tide.webp', import.meta.url).href,
  sunset: new URL('../assets/skins/sunset.webp', import.meta.url).href,
  ink: new URL('../assets/skins/ink.webp', import.meta.url).href,
} satisfies Record<(typeof ILLUSTRATED_SKINS)[number], string>

/** 新对话、会话底图和皮肤预览共用本地插画，经典皮肤不加载图片。 */
export const SkinArt = ({ skin }: { skin: SkinId }) => {
  const src = illustrations[skin]
  return src ? (
    <img data-skin-art={skin} src={src} width={900} height={450} alt="" draggable={false} />
  ) : null
}
