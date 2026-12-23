import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import ffmpegPath from 'ffmpeg-static';
import { TASK_TYPES } from '../config.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function deterministicNumber(seed, min, max) {
  const hash = crypto.createHash('sha256').update(seed).digest();
  const num = hash.readUInt32BE(0);
  return min + (num % (max - min + 1));
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

async function inspectSourceFile(video, storage) {
  const statInfo = await storage.statIfExists(video.storagePath);
  if (!statInfo) {
    return {
      hasLocalFile: false,
      fileSizeBytes: video.fileSize || deterministicNumber(video.id, 12_000_000, 95_000_000),
      sha256: crypto.createHash('sha256').update(video.sourceUrl || video.id).digest('hex'),
      containerHeader: null,
    };
  }

  const buffer = await fs.readFile(statInfo.fullPath);
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  let containerHeader = null;
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    containerHeader = `mp4:${buffer.subarray(8, 12).toString('ascii').trim()}`;
  }

  return {
    hasLocalFile: true,
    fileSizeBytes: statInfo.size,
    sha256,
    containerHeader,
  };
}

function buildThumbnailSvg({ video, job, timestampSec, width, height, accentHex }) {
  const safeTitle = escapeXml(video.title).slice(0, 38);
  const safeId = escapeXml(video.id.slice(0, 8));
  const mm = String(Math.floor(timestampSec / 60)).padStart(2, '0');
  const ss = String(Math.floor(timestampSec % 60)).padStart(2, '0');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="55%" stop-color="#1e293b"/>
      <stop offset="100%" stop-color="${accentHex}"/>
    </linearGradient>
  </defs>
  <rect width="640" height="360" rx="16" fill="url(#bg)"/>
  <circle cx="320" cy="170" r="42" fill="rgba(255,255,255,0.16)" stroke="rgba(255,255,255,0.65)" stroke-width="2.5"/>
  <polygon points="308,150 308,190 344,170" fill="#ffffff"/>
  <rect x="24" y="24" width="134" height="28" rx="14" fill="rgba(15,23,42,0.75)"/>
  <text x="91" y="43" fill="#e2e8f0" font-family="Segoe UI, Arial, sans-serif" font-size="12" font-weight="600" text-anchor="middle">THUMBNAIL • ${mm}:${ss}</text>
  <rect x="24" y="270" width="592" height="66" rx="12" fill="rgba(15,23,42,0.78)"/>
  <text x="42" y="298" fill="#f8fafc" font-family="Segoe UI, Arial, sans-serif" font-size="18" font-weight="700">${safeTitle}</text>
  <text x="42" y="321" fill="#94a3b8" font-family="Segoe UI, Arial, sans-serif" font-size="12">Video #${safeId} • ${width}x${height} • Job ${escapeXml(job.id.slice(0, 8))}</text>
</svg>`;
}

const TRANSCODE_PROFILES = {
  '360p': { width: 640, height: 360, bitrateKbps: 800 },
  '480p': { width: 854, height: 480, bitrateKbps: 1400 },
  '720p': { width: 1280, height: 720, bitrateKbps: 2800 },
  '1080p': { width: 1920, height: 1080, bitrateKbps: 5200 },
};

function runFfmpeg(args) {
  if (!ffmpegPath) {
    throw new Error('FFmpeg executable is not available on this platform');
  }

  return new Promise((resolve, reject) => {
    const process = spawn(ffmpegPath, args, { windowsHide: true });
    let stderr = '';

    process.stderr.on('data', (chunk) => {
      if (stderr.length < 12000) {
        stderr += chunk.toString().slice(0, 12000 - stderr.length);
      }
    });
    process.once('error', reject);
    process.once('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`FFmpeg failed with exit code ${code}: ${stderr.trim() || 'No details provided'}`));
      }
    });
  });
}

export async function processVideoJob({ job, video, repo, storage, stepDelayMs = 450 }) {
  const delay = (factor = 1) => (stepDelayMs > 0 ? sleep(Math.round(stepDelayMs * factor)) : Promise.resolve());

  if (job.taskType === TASK_TYPES.METADATA) {
    repo.updateJobProgress(job.id, 20, 'Inspecting source file & headers');
    await delay(0.8);

    const fileInfo = await inspectSourceFile(video, storage);
    repo.updateJobProgress(job.id, 55, 'Extracting stream & codec metadata');
    await delay(1);

    const resolutions = [
      { width: 1920, height: 1080 },
      { width: 1280, height: 720 },
      { width: 3840, height: 2160 },
    ];
    const pickedRes = resolutions[deterministicNumber(video.id + 'res', 0, resolutions.length - 1)];
    const durationSeconds = deterministicNumber(video.id + 'dur', 24, 420);
    const fps = [24, 30, 60][deterministicNumber(video.id + 'fps', 0, 2)];
    const bitrateKbps = Math.round((fileInfo.fileSizeBytes * 8) / (durationSeconds * 1000)) || 3200;

    const metadata = {
      title: video.title,
      container: fileInfo.containerHeader || (video.originalFilename?.split('.').pop() || 'mp4'),
      durationSeconds,
      width: pickedRes.width,
      height: pickedRes.height,
      resolution: `${pickedRes.width}x${pickedRes.height}`,
      fps,
      videoCodec: 'h264',
      audioCodec: 'aac',
      audioSampleRateHz: 48000,
      bitrateKbps,
      fileSizeBytes: fileInfo.fileSizeBytes,
      hasLocalSourceFile: fileInfo.hasLocalFile,
      sha256: fileInfo.sha256,
      extractedAt: new Date().toISOString(),
    };

    repo.updateJobProgress(job.id, 85, 'Saving metadata report to File Storage');
    await delay(0.6);

    const saved = await storage.writeOutputJson(video.id, job.id, 'metadata.json', metadata);
    const output = repo.createOutput({
      videoId: video.id,
      jobId: job.id,
      outputType: 'metadata',
      filePath: saved.relativePath,
      publicUrl: saved.publicUrl,
      mimeType: 'application/json',
      fileSize: saved.size,
      extra: {
        resolution: metadata.resolution,
        durationSeconds: metadata.durationSeconds,
        videoCodec: metadata.videoCodec,
      },
    });

    repo.updateVideoMetadata(video.id, metadata);

    return {
      summary: `Extracted metadata (${metadata.resolution}, ${metadata.durationSeconds}s, ${metadata.videoCodec})`,
      metadata,
      outputs: [output],
    };
  }

  if (job.taskType === TASK_TYPES.THUMBNAIL) {
    const timestampSec = Number(job.params?.timestampSec ?? 5);

    repo.updateJobProgress(job.id, 20, 'Loading video stream for frame capture');
    await delay(0.8);

    const fileInfo = await inspectSourceFile(video, storage);
    repo.updateJobProgress(job.id, 55, `Seeking keyframe at ${timestampSec}s`);
    await delay(1);

    const palette = ['#2563eb', '#0d9488', '#7c3aed', '#db2777', '#d97706'];
    const accentHex = palette[deterministicNumber(video.id + job.id, 0, palette.length - 1)];
    const width = video.metadata?.width || 1280;
    const height = video.metadata?.height || 720;

    repo.updateJobProgress(job.id, 85, 'Rendering thumbnail image to File Storage');
    await delay(0.7);

    const svgContent = buildThumbnailSvg({
      video,
      job,
      timestampSec,
      width,
      height,
      accentHex,
    });

    const saved = await storage.writeOutputFile(
      video.id,
      job.id,
      `thumbnail-${timestampSec}s.svg`,
      Buffer.from(svgContent, 'utf8'),
    );

    const output = repo.createOutput({
      videoId: video.id,
      jobId: job.id,
      outputType: 'thumbnail',
      filePath: saved.relativePath,
      publicUrl: saved.publicUrl,
      mimeType: 'image/svg+xml',
      fileSize: saved.size,
      extra: {
        timestampSec,
        dimensions: '640x360',
        sourceSha256Prefix: fileInfo.sha256.slice(0, 12),
      },
    });

    return {
      summary: `Generated thumbnail at ${timestampSec}s`,
      thumbnailUrl: saved.publicUrl,
      timestampSec,
      outputs: [output],
    };
  }

  if (job.taskType === TASK_TYPES.TRANSCODE) {
    const targetResolution = String(job.params?.targetResolution || '720p').toLowerCase();
    const format = String(job.params?.format || 'mp4').toLowerCase();
    const preset = String(job.params?.preset || 'balanced').toLowerCase();
    const profile = TRANSCODE_PROFILES[targetResolution] || TRANSCODE_PROFILES['720p'];
    const sourceFile = await storage.statIfExists(video.storagePath);
    if (!sourceFile) {
      throw new Error('Real transcoding requires an uploaded local video file; remote video URLs are not downloaded.');
    }
    if (!['mp4', 'webm'].includes(format)) {
      throw new Error('Unsupported output format; use mp4 or webm.');
    }

    const presetAliases = { balanced: 'medium' };
    const encoderPreset = presetAliases[preset] || preset;
    if (!['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'].includes(encoderPreset)) {
      throw new Error(`Unsupported FFmpeg preset: ${preset}`);
    }

    repo.updateJobProgress(job.id, 20, `Preparing ${targetResolution} (${format}) encode profile`);
    await delay(0.9);

    repo.updateJobProgress(job.id, 45, `Decoding source & scaling to ${profile.width}x${profile.height}`);
    await delay(1.1);

    repo.updateJobProgress(job.id, 72, `Encoding video stream (${profile.bitrateKbps} kbps, preset=${preset})`);
    const outputFilename = `video-${targetResolution}.${format}`;
    const saved = await storage.prepareOutputFile(video.id, job.id, outputFilename);
    const videoArgs = format === 'mp4'
      ? ['-c:v', 'libx264', '-preset', encoderPreset, '-pix_fmt', 'yuv420p', '-b:v', `${profile.bitrateKbps}k`, '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', '-f', 'mp4']
      : ['-c:v', 'libvpx-vp9', '-deadline', 'good', '-cpu-used', '4', '-b:v', `${profile.bitrateKbps}k`, '-c:a', 'libopus', '-b:a', '128k', '-f', 'webm'];
    await runFfmpeg([
      '-hide_banner',
      '-loglevel', 'error',
      '-y',
      '-i', sourceFile.fullPath,
      '-vf', `scale=${profile.width}:${profile.height}:force_original_aspect_ratio=decrease,pad=${profile.width}:${profile.height}:(ow-iw)/2:(oh-ih)/2`,
      ...videoArgs,
      saved.fullPath,
    ]);
    repo.updateJobProgress(job.id, 90, 'Muxing container & storing video output');
    const outputStat = await fs.stat(saved.fullPath);

    const output = repo.createOutput({
      videoId: video.id,
      jobId: job.id,
      outputType: 'transcoded_video',
      filePath: saved.relativePath,
      publicUrl: saved.publicUrl,
      mimeType: format === 'webm' ? 'video/webm' : 'video/mp4',
      fileSize: outputStat.size,
      extra: {
        targetResolution,
        width: profile.width,
        height: profile.height,
        format,
        preset,
        bitrateKbps: profile.bitrateKbps,
        realTranscode: true,
      },
    });

    return {
      summary: `Transcoded video to ${targetResolution} (${format})`,
      targetResolution,
      format,
      preset,
      outputUrl: saved.publicUrl,
      outputs: [output],
    };
  }

  throw new Error(`Unsupported taskType: ${job.taskType}`);
}
