/* Instrumentation-only responses. Android media, document selection, encryption,
   IndexedDB, the React UI and the upstream response parser all run normally. */
window.probe = { uploads: 0, names: [], samples: 0, played: 0 }
const originalStart = AudioBufferSourceNode.prototype.start
AudioBufferSourceNode.prototype.start = function (...args) {
  window.probe.played = this.buffer?.length ?? 0
  return originalStart.apply(this, args)
}
window.fetch = async function (url, options) {
  const path = new URL(url).pathname
  const json = body => Response.json(body)
  if (path.endsWith('/files')) {
    const id = ++window.probe.uploads
    const file = options.body.get('file')
    window.probe.names.push(file.name)
    if (file.type.startsWith('image/')) {
      const bitmap = await createImageBitmap(file)
      window.probe.uploadedPhoto = { width: bitmap.width, height: bitmap.height }
      bitmap.close()
    }
    return json({id: 'fixture-file-' + id})
  }
  if (path.endsWith('/asr')) {
    const bytes = await options.body.get('file').arrayBuffer()
    const header = new DataView(bytes)
    if (header.getUint32(0) !== 0x52494646 || header.getUint32(24, true) !== 16000) throw Error('WAV header')
    window.probe.samples = (bytes.byteLength - 44) / 2
    return json({text: 'Device recording'})
  }
  if (path.endsWith('/tts')) {
    const samples = new Int16Array(24000)
    for (let i = 0; i < samples.length; i++) samples[i] = 512 * Math.sin(i / 16)
    return new Response(samples.buffer)
  }
  if (path.endsWith('/messages')) {
    const body=JSON.parse(options.body)
    window.probe.safetyLevel = body.safety_check?.level
    window.probe.minuteContext = body.messages.some(
      message => message.role === 'latest_reminder' && /\b\d{2}:\d{2}\b/.test(message.content)
    )
    window.probe.sent = options.body.includes('fixture-file') && options.body.includes('image') && options.body.includes('document')
    return new Response(new ReadableStream({start(controller) {
      const emit = (type, fields = {}) => controller.enqueue(new TextEncoder().encode(
        'event: ' + type + '\ndata: ' + JSON.stringify({type, ...fields}) + '\n\n'))
      emit('message_start', {message:{id:'probe',role:'assistant'}})
      emit('content_block_start', {index:0,content_block:{type:'text',text:''}})
      emit('content_block_delta', {index:0,delta:{type:'text_delta',text:'First chunk'}})
      setTimeout(() => {
        emit('content_block_delta', {index:0,delta:{type:'text_delta',text:' second chunk\n\n' + 'Additional paragraph.\n\n'.repeat(55) + '\x60\x60\x60js\nconst answer = ' + '1+'.repeat(150) + '1\n\x60\x60\x60'}})
        emit('content_block_stop', {index:0})
        emit('message_delta', {delta:{stop_reason:'end_turn',title:'Android device test'}})
        emit('message_stop')
        controller.close()
      }, 1600)
    }}), {headers:{'Content-Type':'text/event-stream'}})
  }
  throw Error('Unexpected endpoint in instrumentation test')
}
