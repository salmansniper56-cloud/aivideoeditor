import type { EditState } from './types'

export interface AudioGraph {
  context: AudioContext
  highpass: BiquadFilterNode
  compressor: DynamicsCompressorNode
  gain: GainNode
  monitor: GainNode
  stream: MediaStreamAudioDestinationNode
}

/** Routes the preview video's sound through cleanup, level and monitor stages; `stream` feeds exports. */
export function createAudioGraph(media: HTMLMediaElement): AudioGraph {
  const context = new AudioContext()
  const source = context.createMediaElementSource(media)
  const highpass = context.createBiquadFilter()
  highpass.type = 'highpass'
  highpass.frequency.value = 10
  const compressor = context.createDynamicsCompressor()
  const gain = context.createGain()
  const monitor = context.createGain()
  const stream = context.createMediaStreamDestination()
  source.connect(highpass).connect(compressor).connect(gain)
  gain.connect(monitor).connect(context.destination)
  gain.connect(stream)
  return { context, highpass, compressor, gain, monitor, stream }
}

export function applyAudioSettings(graph: AudioGraph, audio: EditState['audio'], normalizeGain: number, monitorOn: boolean) {
  const now = graph.context.currentTime
  graph.highpass.frequency.setTargetAtTime(audio.enhance ? 90 : 10, now, 0.02)
  graph.compressor.threshold.setTargetAtTime(audio.enhance ? -26 : 0, now, 0.02)
  graph.compressor.knee.setTargetAtTime(audio.enhance ? 10 : 0, now, 0.02)
  graph.compressor.ratio.setTargetAtTime(audio.enhance ? 3.5 : 1, now, 0.02)
  graph.compressor.attack.setTargetAtTime(0.004, now, 0.02)
  graph.compressor.release.setTargetAtTime(0.22, now, 0.02)
  const level = audio.muted ? 0 : audio.volume * (audio.normalize ? normalizeGain : 1)
  graph.gain.gain.setTargetAtTime(level, now, 0.02)
  graph.monitor.gain.setTargetAtTime(monitorOn ? 1 : 0, now, 0.02)
}
