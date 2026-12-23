import { randomUUID } from 'node:crypto';
import { JOB_STATUS, VIDEO_STATUS } from '../config.js';

function parseJson(value, fallback = null) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function mapVideo(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    sourceType: row.source_type,
    originalFilename: row.original_filename,
    sourceUrl: row.source_url,
    storagePath: row.storage_path,
    mimeType: row.mime_type,
    fileSize: row.file_size,
    status: row.status,
    metadata: parseJson(row.metadata_json, null),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapJob(row) {
  if (!row) return null;
  return {
    id: row.id,
    videoId: row.video_id,
    taskType: row.task_type,
    params: parseJson(row.params_json, {}),
    status: row.status,
    progress: row.progress,
    stage: row.stage,
    result: parseJson(row.result_json, null),
    errorMessage: row.error_message,
    attempts: row.attempts,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
  };
}

function mapOutput(row) {
  if (!row) return null;
  return {
    id: row.id,
    videoId: row.video_id,
    jobId: row.job_id,
    outputType: row.output_type,
    filePath: row.file_path,
    publicUrl: row.public_url,
    mimeType: row.mime_type,
    fileSize: row.file_size,
    extra: parseJson(row.extra_json, null),
    createdAt: row.created_at,
  };
}

export class MediaRepository {
  constructor(db) {
    this.db = db;
  }

  createUser({ id = randomUUID(), username, email, displayName, passwordHash }) {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO users (
        id, username, email, display_name, password_hash, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, username, email, displayName, passwordHash, now, now);
    return this.getUserById(id);
  }

  getUserById(id) {
    const row = this.db.prepare(`
      SELECT id, username, email, display_name, created_at, updated_at
      FROM users WHERE id = ?
    `).get(id);
    return row ? {
      id: row.id,
      username: row.username,
      email: row.email,
      displayName: row.display_name,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    } : null;
  }

  getUserByLogin(login) {
    const value = String(login || '').trim();
    const row = this.db.prepare(`
      SELECT * FROM users
      WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE
      LIMIT 1
    `).get(value, value);
    if (!row) return null;
    return {
      ...this.getUserById(row.id),
      passwordHash: row.password_hash,
    };
  }

  createSession({ tokenHash, userId, expiresAt }) {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO sessions (token_hash, user_id, expires_at, created_at)
      VALUES (?, ?, ?, ?)
    `).run(tokenHash, userId, expiresAt, now);
  }

  getSessionUser(tokenHash) {
    const row = this.db.prepare(`
      SELECT u.id, u.username, u.email, u.display_name, u.created_at, u.updated_at,
             s.expires_at
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
    `).get(tokenHash);
    if (!row) return null;
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }
    return {
      id: row.id,
      username: row.username,
      email: row.email,
      displayName: row.display_name,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  deleteSession(tokenHash) {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }

  createVideo({
    id = randomUUID(),
    title,
    sourceType,
    originalFilename = null,
    sourceUrl = null,
    storagePath = null,
    mimeType = null,
    fileSize = null,
    metadata = null,
  }) {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO videos (
        id, title, source_type, original_filename, source_url,
        storage_path, mime_type, file_size, status, metadata_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      id,
      title,
      sourceType,
      originalFilename,
      sourceUrl,
      storagePath,
      mimeType,
      fileSize,
      VIDEO_STATUS.REGISTERED,
      metadata ? JSON.stringify(metadata) : null,
      now,
      now,
    );

    return this.getVideoById(id);
  }

  getVideoById(id) {
    const row = this.db.prepare('SELECT * FROM videos WHERE id = ?').get(id);
    if (!row) return null;
    const video = mapVideo(row);
    video.jobs = this.listJobsByVideoId(id);
    video.outputs = this.listOutputsByVideoId(id);
    return video;
  }

  listVideos({ status = null, processedOnly = false, limit = 50, offset = 0 } = {}) {
    const conditions = [];
    const params = [];

    if (processedOnly) {
      conditions.push('status = ?');
      params.push(VIDEO_STATUS.PROCESSED);
    } else if (status) {
      conditions.push('status = ?');
      params.push(status);
    }

    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM videos ${whereClause} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset);

    return rows.map((row) => {
      const video = mapVideo(row);
      video.jobs = this.listJobsByVideoId(video.id);
      video.outputs = this.listOutputsByVideoId(video.id);
      return video;
    });
  }

  updateVideoStatus(videoId, status) {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE videos SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, now, videoId);
    return this.getVideoById(videoId);
  }

  updateVideoMetadata(videoId, metadata) {
    const now = new Date().toISOString();
    const existing = this.db.prepare('SELECT metadata_json FROM videos WHERE id = ?').get(videoId);
    const merged = {
      ...(parseJson(existing?.metadata_json, {}) || {}),
      ...metadata,
    };
    this.db
      .prepare('UPDATE videos SET metadata_json = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(merged), now, videoId);
  }

  recomputeVideoStatus(videoId) {
    const jobs = this.listJobsByVideoId(videoId);
    if (!jobs.length) {
      return this.updateVideoStatus(videoId, VIDEO_STATUS.REGISTERED);
    }
    if (jobs.some((j) => j.status === JOB_STATUS.PROCESSING)) {
      return this.updateVideoStatus(videoId, VIDEO_STATUS.PROCESSING);
    }
    if (jobs.some((j) => j.status === JOB_STATUS.QUEUED || j.status === JOB_STATUS.PENDING)) {
      return this.updateVideoStatus(videoId, VIDEO_STATUS.QUEUED);
    }
    if (jobs.some((j) => j.status === JOB_STATUS.COMPLETED)) {
      return this.updateVideoStatus(videoId, VIDEO_STATUS.PROCESSED);
    }
    return this.updateVideoStatus(videoId, VIDEO_STATUS.FAILED);
  }

  createJob({ id = randomUUID(), videoId, taskType, params = {} }) {
    const now = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO jobs (
          id, video_id, task_type, params_json, status, progress, stage,
          attempts, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        videoId,
        taskType,
        JSON.stringify(params || {}),
        JOB_STATUS.PENDING,
        0,
        'Created, waiting to enqueue',
        0,
        now,
        now,
      );
    return this.getJobById(id);
  }

  getJobById(id) {
    const row = this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
    if (!row) return null;
    const job = mapJob(row);
    job.outputs = this.listOutputsByJobId(id);
    return job;
  }

  listJobsByVideoId(videoId) {
    const rows = this.db
      .prepare('SELECT * FROM jobs WHERE video_id = ? ORDER BY created_at DESC')
      .all(videoId);
    return rows.map((row) => {
      const job = mapJob(row);
      job.outputs = this.listOutputsByJobId(job.id);
      return job;
    });
  }

  listRecentJobs(limit = 50) {
    const rows = this.db
      .prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?')
      .all(limit);
    return rows.map((row) => {
      const job = mapJob(row);
      job.outputs = this.listOutputsByJobId(job.id);
      return job;
    });
  }

  markJobQueued(jobId) {
    const now = new Date().toISOString();
    this.db
      .prepare(`
        UPDATE jobs
        SET status = ?, progress = ?, stage = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(JOB_STATUS.QUEUED, 5, 'Queued in RabbitMQ', now, jobId);

    const job = this.getJobById(jobId);
    if (job) this.recomputeVideoStatus(job.videoId);
    return job;
  }

  markJobProcessing(jobId, stage = 'Worker started processing') {
    const now = new Date().toISOString();
    this.db
      .prepare(`
        UPDATE jobs
        SET status = ?, progress = ?, stage = ?, attempts = attempts + 1,
            started_at = COALESCE(started_at, ?), updated_at = ?
        WHERE id = ?
      `)
      .run(JOB_STATUS.PROCESSING, 10, stage, now, now, jobId);

    const job = this.getJobById(jobId);
    if (job) this.recomputeVideoStatus(job.videoId);
    return job;
  }

  updateJobProgress(jobId, progress, stage) {
    const now = new Date().toISOString();
    const clamped = Math.max(0, Math.min(99, Math.round(progress)));
    this.db
      .prepare('UPDATE jobs SET progress = ?, stage = ?, updated_at = ? WHERE id = ?')
      .run(clamped, stage, now, jobId);
    return this.getJobById(jobId);
  }

  markJobCompleted(jobId, result) {
    const now = new Date().toISOString();
    this.db
      .prepare(`
        UPDATE jobs
        SET status = ?, progress = 100, stage = ?, result_json = ?,
            error_message = NULL, completed_at = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        JOB_STATUS.COMPLETED,
        'Completed',
        JSON.stringify(result || {}),
        now,
        now,
        jobId,
      );

    const job = this.getJobById(jobId);
    if (job) this.recomputeVideoStatus(job.videoId);
    return job;
  }

  markJobFailed(jobId, errorMessage) {
    const now = new Date().toISOString();
    this.db
      .prepare(`
        UPDATE jobs
        SET status = ?, stage = ?, error_message = ?, completed_at = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(JOB_STATUS.FAILED, 'Failed', String(errorMessage || 'Unknown error'), now, now, jobId);

    const job = this.getJobById(jobId);
    if (job) this.recomputeVideoStatus(job.videoId);
    return job;
  }

  createOutput({
    id = randomUUID(),
    videoId,
    jobId,
    outputType,
    filePath,
    publicUrl,
    mimeType = null,
    fileSize = null,
    extra = null,
  }) {
    const now = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO outputs (
          id, video_id, job_id, output_type, file_path, public_url,
          mime_type, file_size, extra_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        videoId,
        jobId,
        outputType,
        filePath,
        publicUrl,
        mimeType,
        fileSize,
        extra ? JSON.stringify(extra) : null,
        now,
      );
    return mapOutput(this.db.prepare('SELECT * FROM outputs WHERE id = ?').get(id));
  }

  listOutputsByVideoId(videoId) {
    return this.db
      .prepare('SELECT * FROM outputs WHERE video_id = ? ORDER BY created_at DESC')
      .all(videoId)
      .map(mapOutput);
  }

  listOutputsByJobId(jobId) {
    return this.db
      .prepare('SELECT * FROM outputs WHERE job_id = ? ORDER BY created_at DESC')
      .all(jobId)
      .map(mapOutput);
  }

  getStats() {
    const videoRow = this.db
      .prepare(`
        SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN status = 'PROCESSED' THEN 1 ELSE 0 END) AS processed,
          SUM(CASE WHEN status IN ('QUEUED', 'PROCESSING') THEN 1 ELSE 0 END) AS active
        FROM videos
      `)
      .get();

    const jobRow = this.db
      .prepare(`
        SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN status IN ('PENDING', 'QUEUED') THEN 1 ELSE 0 END) AS queued,
          SUM(CASE WHEN status = 'PROCESSING' THEN 1 ELSE 0 END) AS processing,
          SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed,
          SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed
        FROM jobs
      `)
      .get();

    return {
      videos: {
        total: videoRow?.total || 0,
        processed: videoRow?.processed || 0,
        active: videoRow?.active || 0,
      },
      jobs: {
        total: jobRow?.total || 0,
        queued: jobRow?.queued || 0,
        processing: jobRow?.processing || 0,
        completed: jobRow?.completed || 0,
        failed: jobRow?.failed || 0,
      },
    };
  }
}
