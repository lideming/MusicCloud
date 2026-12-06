export type SpeakerChannel = "stereo" | "left" | "right";

// Explicit speaker upmix makes a mono recording available on either side.
// A splitter alone would put silence on output 1 for a mono input.
export function routeSpeakerChannel(ctx: BaseAudioContext, input: AudioNode, output: AudioNode, channel: SpeakerChannel): () => void {
  if (channel === "stereo") {
    input.connect(output);
    return () => { input.disconnect(output); };
  }
  const stereo = ctx.createGain();
  stereo.channelCount = 2;
  stereo.channelCountMode = "explicit";
  const split = ctx.createChannelSplitter(2);
  const dual = ctx.createChannelMerger(2);
  input.connect(stereo).connect(split);
  const side = channel === "left" ? 0 : 1;
  split.connect(dual, side, 0);
  split.connect(dual, side, 1);
  dual.connect(output);
  return () => { input.disconnect(stereo); stereo.disconnect(); split.disconnect(); dual.disconnect(); };
}
