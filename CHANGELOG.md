# Changelog

## 1.4.0

- Add four illustrated skins (Orbit, Tide, Sunset and Ink Wash) alongside the five classic skins. The illustrations fade into the background during a conversation.
- Enable Liquid Glass in Settings → General to add translucent controls to the composer, sidebar, menus, settings and photo editor. It is off by default and respects reduced transparency and forced colors.

## 1.2.0

- **Privacy change on Android** — With an API key configured, the app now uploads missing images from the current branch of chats updated in the last seven days to the DeepSeek Files API, newest chat first. This runs by default while the app is online and in the foreground, including after an import, even if you never open a chat or send a message. Older chats are prepared when opened. This uses network data and remote storage. There is no settings toggle. Preparation sends no chat text or documents and makes no model request.
- Speed up large ZIP imports by batching writes and switching to the new image store after validation. Reuse image checksums for export and stream ZIP bytes directly to supported Android WebViews.
- Prioritize the active conversation and reuse in-flight uploads when sending. Keep the full conversation context and original images in backups.
- Fix long-photo cropping and reuse recent city data when location is enabled.

## 1.1.0

- Open the photo editor automatically after taking a picture or use the edit button on any editable draft photo. Aspect-ratio presets immediately select the largest crop that fits. Drag the corners to resize or drag inside to move the selection. Long photos support a whole-photo view and a position control.
- Rotate, straighten, flip, and adjust brightness, contrast, and saturation. Add mosaic, drawing, or movable text with font styles and horizontal or vertical alignment. Undo edits from the editor toolbar.
- Zoom and pan photos in the chat image viewer. Chat requests use the API's default content review level.
- Export chat backups as `chat-demo-history-*.zip`. Compatible ZIPs from earlier builds still import.

## 1.0.0

- First release series for Chat Demo Android. The independent app uses the display name Chat Demo and a generic chat icon.
- Enables HIGH DeepSeek content safety review for chat requests.
- Includes DeepSeek chat, deep thinking, web search, minute-precision device time, optional city-level location, and local conversations.
- Supports user-selected image and document uploads, chat archive import and export, Markdown, KaTeX, Mermaid, and speech.
