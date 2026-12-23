import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import ffmpegPath from 'ffmpeg-static';
import { LocalQueueBroker } from '../src/queue/localBroker.js';
import { startApiServer } from '../src/api/server.js';
import { startWorker } from '../src/worker/worker.js';

let sessionCookie = null;

async function apiFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (sessionCookie) headers.set('Cookie', sessionCookie);
  return fetch(url, { ...options, headers });
}

async function waitForJobCompletion(baseUrl, jobId, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await apiFetch(`${baseUrl}/jobs/${jobId}`);
    assert.equal(res.status, 200);
    const job = await res.json();
    if (job.status === 'COMPLETED' || job.status === 'FAILED') {
      return job;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for job ${jobId}`);
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg failed with exit code ${code}: ${stderr}`));
    });
  });
}

describe('Async Video Processing System (API + Queue + Worker + Storage + DB)', () => {
  let tempDir;
  let broker;
  let api;
  let worker;
  let baseUrl;

  before(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'async-video-test-'));
    const dataDir = path.join(tempDir, 'data');
    const storageDir = path.join(dataDir, 'storage');
    const dbPath = path.join(dataDir, 'test.db');

    broker = new LocalQueueBroker({ concurrency: 2 });
    await broker.connect();

    api = await startApiServer({
      port: 0,
      host: '127.0.0.1',
      dataDir,
      storageDir,
      dbPath,
      queueDriver: 'local',
      workerStepDelayMs: 15,
      broker,
    });

    worker = await startWorker({
      dataDir,
      storageDir,
      dbPath,
      queueDriver: 'local',
      workerStepDelayMs: 15,
      db: api.db,
      broker,
    });

    baseUrl = `http://127.0.0.1:${api.port}`;
    const authRes = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'suite-user',
        email: 'suite-user@example.test',
        displayName: 'Suite User',
        password: 'SuitePass123!',
      }),
    });
    assert.equal(authRes.status, 201);
    sessionCookie = authRes.headers.get('set-cookie')?.split(';')[0] || null;
    assert.ok(sessionCookie);
  });

  after(async () => {
    await worker?.shutdown();
    await api?.shutdown();
    await broker?.close();
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('registers a video via JSON and processes metadata and thumbnail jobs asynchronously', async () => {
    // 1. Register video
    const createRes = await apiFetch(`${baseUrl}/videos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Bai giang He thong Phan tan',
        sourceUrl: 'https://cdn.example.com/lectures/distributed-systems.mp4',
        fileSize: 42_000_000,
      }),
    });
    assert.equal(createRes.status, 201);
    const video = await createRes.json();
    assert.ok(video.id);
    assert.equal(video.status, 'REGISTERED');

    // 2. Enqueue metadata job
    const metaJobRes = await apiFetch(`${baseUrl}/videos/${video.id}/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskType: 'metadata' }),
    });
    assert.equal(metaJobRes.status, 202);
    const metaJobQueued = await metaJobRes.json();
    assert.equal(metaJobQueued.status, 'QUEUED');

    const metaJobDone = await waitForJobCompletion(baseUrl, metaJobQueued.id);
    assert.equal(metaJobDone.status, 'COMPLETED');
    assert.equal(metaJobDone.progress, 100);
    assert.ok(metaJobDone.result.metadata.resolution);
    assert.equal(metaJobDone.outputs.length, 1);

    // 3. Enqueue thumbnail job
    const thumbJobRes = await apiFetch(`${baseUrl}/videos/${video.id}/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskType: 'thumbnail', params: { timestampSec: 12 } }),
    });
    assert.equal(thumbJobRes.status, 202);
    const thumbJobDone = await waitForJobCompletion(baseUrl, (await thumbJobRes.json()).id);
    assert.equal(thumbJobDone.status, 'COMPLETED');
    assert.ok(thumbJobDone.result.thumbnailUrl.startsWith('/storage/outputs/'));

    // Verify thumbnail file is downloadable from File Storage via Media API
    const thumbFileRes = await apiFetch(`${baseUrl}${thumbJobDone.result.thumbnailUrl}`);
    assert.equal(thumbFileRes.status, 200);
    const thumbSvg = await thumbFileRes.text();
    assert.match(thumbSvg, /<svg/);
    assert.match(thumbSvg, /Bai giang He thong Phan tan/);

    // Transcoding requires an uploaded local file; URL sources are not downloaded.
    const transcodeJobRes = await apiFetch(`${baseUrl}/videos/${video.id}/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskType: 'transcode',
        params: { targetResolution: '720p', format: 'mp4' },
      }),
    });
    assert.equal(transcodeJobRes.status, 202);
    const transcodeJobDone = await waitForJobCompletion(baseUrl, (await transcodeJobRes.json()).id);
    assert.equal(transcodeJobDone.status, 'FAILED');
    assert.match(transcodeJobDone.errorMessage, /requires an uploaded local video file/);

    // 5. Query video detail & processed list
    const detailRes = await apiFetch(`${baseUrl}/videos/${video.id}`);
    assert.equal(detailRes.status, 200);
    const detail = await detailRes.json();
    assert.equal(detail.status, 'PROCESSED');
    assert.equal(detail.jobs.length, 3);
    assert.equal(detail.outputs.length, 2);
    assert.ok(detail.metadata?.durationSeconds);

    const processedRes = await apiFetch(`${baseUrl}/videos?processed=true`);
    assert.equal(processedRes.status, 200);
    const processedList = await processedRes.json();
    assert.ok(processedList.items.some((v) => v.id === video.id));
  });

  it('uploads a multipart video file and computes real file size and sha256 metadata', async () => {
    const fakeMp4 = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]),
      Buffer.from('ftypisom', 'ascii'),
      Buffer.from('demo-video-payload-bytes', 'utf8'),
    ]);

    const form = new FormData();
    form.append('title', 'Uploaded Sample Clip');
    form.append('video', new Blob([fakeMp4], { type: 'video/mp4' }), 'sample-clip.mp4');

    const uploadRes = await apiFetch(`${baseUrl}/videos`, {
      method: 'POST',
      body: form,
    });
    assert.equal(uploadRes.status, 201);
    const uploadedVideo = await uploadRes.json();
    assert.equal(uploadedVideo.sourceType, 'upload');
    assert.equal(uploadedVideo.fileSize, fakeMp4.length);

    const originalRes = await apiFetch(`${baseUrl}/storage/${uploadedVideo.storagePath}`);
    assert.equal(originalRes.status, 200);
    assert.deepEqual(Buffer.from(await originalRes.arrayBuffer()), fakeMp4);

    const jobRes = await apiFetch(`${baseUrl}/videos/${uploadedVideo.id}/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskType: 'metadata' }),
    });
    assert.equal(jobRes.status, 202);
    const jobDone = await waitForJobCompletion(baseUrl, (await jobRes.json()).id);
    assert.equal(jobDone.status, 'COMPLETED');
    assert.equal(jobDone.result.metadata.hasLocalSourceFile, true);
    assert.equal(jobDone.result.metadata.fileSizeBytes, fakeMp4.length);
    assert.equal(jobDone.result.metadata.container, 'mp4:isom');
  });

  it('transcodes an uploaded video to a playable file that can be downloaded', async () => {
    const sourcePath = path.join(tempDir, 'transcode-source.mp4');
    await runFfmpeg([
      '-hide_banner',
      '-loglevel', 'error',
      '-y',
      '-f', 'lavfi',
      '-i', 'color=c=blue:s=320x240:r=12:d=1',
      '-an',
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-pix_fmt', 'yuv420p',
      sourcePath,
    ]);

    const form = new FormData();
    form.append('title', 'Transcode Test Clip');
    form.append('video', new Blob([await fs.readFile(sourcePath)], { type: 'video/mp4' }), 'transcode-test.mp4');
    const uploadRes = await apiFetch(`${baseUrl}/videos`, { method: 'POST', body: form });
    assert.equal(uploadRes.status, 201);
    const video = await uploadRes.json();

    const jobRes = await apiFetch(`${baseUrl}/videos/${video.id}/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskType: 'transcode',
        params: { targetResolution: '360p', format: 'mp4', preset: 'ultrafast' },
      }),
    });
    assert.equal(jobRes.status, 202);
    const job = await waitForJobCompletion(baseUrl, (await jobRes.json()).id, 15000);
    assert.equal(job.status, 'COMPLETED', job.errorMessage || '');
    assert.equal(job.outputs.length, 1);
    assert.equal(job.outputs[0].extra.realTranscode, true);

    const outputRes = await apiFetch(`${baseUrl}${job.outputs[0].publicUrl}`);
    assert.equal(outputRes.status, 200);
    assert.match(outputRes.headers.get('content-type'), /video\/mp4/);
    const downloadedPath = path.join(tempDir, 'downloaded-transcode.mp4');
    await fs.writeFile(downloadedPath, Buffer.from(await outputRes.arrayBuffer()));
    const downloadedFile = await fs.readFile(downloadedPath);
    assert.equal(downloadedFile.subarray(4, 8).toString('ascii'), 'ftyp');

    await runFfmpeg([
      '-hide_banner',
      '-loglevel', 'error',
      '-i', downloadedPath,
      '-f', 'null',
      '-',
    ]);

  });

  it('blocks video, job, and file access without authentication', async () => {
    const [videosRes, jobsRes, fileRes, createRes] = await Promise.all([
      fetch(`${baseUrl}/videos`),
      fetch(`${baseUrl}/jobs`),
      fetch(`${baseUrl}/storage/uploads/private.mp4`),
      fetch(`${baseUrl}/videos`, { method: 'POST' }),
    ]);
    assert.equal(videosRes.status, 401);
    assert.equal(jobsRes.status, 401);
    assert.equal(fileRes.status, 401);
    assert.equal(createRes.status, 401);
  });

  it('returns 400 for invalid taskType and 404 for unknown video or job', async () => {
    const notFoundVideo = await apiFetch(`${baseUrl}/videos/non-existent-id`);
    assert.equal(notFoundVideo.status, 404);

    const notFoundJob = await apiFetch(`${baseUrl}/jobs/non-existent-job`);
    assert.equal(notFoundJob.status, 404);

    const regRes = await apiFetch(`${baseUrl}/videos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Validation Check', originalFilename: 'v.mp4' }),
    });
    const video = await regRes.json();

    const badJobRes = await apiFetch(`${baseUrl}/videos/${video.id}/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskType: 'unknown_task' }),
    });
    assert.equal(badJobRes.status, 400);
  });

  it('registers, authenticates, and logs out a user', async () => {
    const registerRes = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'testuser',
        email: 'testuser@example.com',
        displayName: 'Test User',
        password: 'secret123',
      }),
    });
    assert.equal(registerRes.status, 201);
    const cookie = registerRes.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie?.startsWith('media_session='));

    const meRes = await fetch(`${baseUrl}/auth/me`, {
      headers: { Cookie: cookie },
    });
    assert.equal(meRes.status, 200);
    const me = await meRes.json();
    assert.equal(me.user.username, 'testuser');

    const logoutRes = await fetch(`${baseUrl}/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    assert.equal(logoutRes.status, 200);

    const loginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        login: 'testuser',
        password: 'secret123',
      }),
    });
    assert.equal(loginRes.status, 200);
  });

});
