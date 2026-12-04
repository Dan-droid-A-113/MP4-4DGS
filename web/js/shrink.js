// Re-encode a video in the browser so it fits the 50 MB upload limit.
// Plays the clip once (muted, real time) into a canvas at <=1080 px on the short side and records it.
// The pipeline works at 720 px anyway, so nothing useful is lost.
export async function shrinkVideo(file, { maxMB = 45, onProgress } = {}) {
  const url = URL.createObjectURL(file);
  const v = document.createElement("video");
  v.src = url; v.muted = true; v.playsInline = true; v.preload = "auto";
  await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = () => rej(new Error("This browser can't read that video. Try an MP4 from your phone camera.")); });
  const dur = v.duration || 30;
  const short = Math.min(v.videoWidth, v.videoHeight), k = Math.min(1, 1080 / short);
  const W = Math.round(v.videoWidth * k / 2) * 2, H = Math.round(v.videoHeight * k / 2) * 2;
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const ctx = cv.getContext("2d");
  const types = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"];
  const mime = types.find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t));
  if (!mime) throw new Error("This browser can't shrink videos. Trim the clip to under 50 MB and try again.");
  const bps = Math.max(2e6, Math.min(10e6, (maxMB * 8e6 * 0.85) / dur));
  const stream = cv.captureStream(30);
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: bps });
  const chunks = []; rec.ondataavailable = e => e.data.size && chunks.push(e.data);
  const done = new Promise(r => rec.onstop = r);
  let raf = 0;
  const draw = () => { ctx.drawImage(v, 0, 0, W, H); onProgress && onProgress(Math.min(1, v.currentTime / dur)); if (!v.ended) raf = requestAnimationFrame(draw); };
  rec.start(1000);
  await v.play();
  draw();
  await new Promise(r => v.onended = r);
  cancelAnimationFrame(raf); ctx.drawImage(v, 0, 0, W, H);
  rec.stop(); await done; URL.revokeObjectURL(url);
  const ext = mime.includes("mp4") ? "mp4" : "webm";
  const out = new File(chunks, file.name.replace(/\.[^.]+$/, "") + "_small." + ext, { type: mime.split(";")[0] });
  if (out.size > maxMB * 1.1 * 1e6) throw new Error("The video is still too large after shrinking. Trim it to about 30 seconds and try again.");
  return out;
}
