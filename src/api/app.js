import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  randomUUID,
  randomBytes,
  scryptSync,
  timingSafeEqual,
  createHash,
} from 'node:crypto';
import express from 'express';
import multer from 'multer';
import { VALID_TASK_TYPES } from '../config.js';

function parseOptionalJson(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return null;
  }
}

function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, encoded) {
  try {
    const [salt, expected] = String(encoded || '').split(':');
    if (!salt || !expected) return false;
    const actual = scryptSync(password, salt, 64);
    const expectedBuffer = Buffer.from(expected, 'hex');
    return expectedBuffer.length === actual.length && timingSafeEqual(actual, expectedBuffer);
  } catch {
    return false;
  }
}

function hashSessionToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

function getSessionToken(req) {
  const authorization = req.headers.authorization || '';
  if (authorization.startsWith('Bearer ')) return authorization.slice(7).trim();
  const cookie = req.headers.cookie || '';
  const match = cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith('media_session='));
  if (!match) return null;
  try {
    return decodeURIComponent(match.slice('media_session='.length));
  } catch {
    return null;
  }
}

function sessionCookie(token) {
  return `media_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${7 * 24 * 60 * 60}`;
}

function requireAuth(repo, req, res, next) {
  const token = getSessionToken(req);
  const user = token ? repo.getSessionUser(hashSessionToken(token)) : null;
  if (!user) {
    return res.status(401).json({
      error: 'UNAUTHENTICATED',
      message: 'Vui lòng đăng nhập để sử dụng chức năng này.',
    });
  }
  req.user = user;
  return next();
}

export function createApiApp({ config, repo, storage, broker }) {
  const app = express();
  const tempUploadDir = path.join(os.tmpdir(), 'async-video-uploads');
  const upload = multer({
    dest: tempUploadDir,
    limits: { fileSize: config.maxUploadBytes },
  });

  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));

  // Serve static Web Client UI
  app.use(express.static(path.join(config.rootDir, 'public')));

  // Serve generated outputs and uploaded files from File Storage safely
  app.use('/storage', (req, res, next) => requireAuth(repo, req, res, next), express.static(storage.storageDir, { dotfiles: 'deny' }));

  app.post('/auth/register', (req, res) => {
    try {
      const username = String(req.body?.username || '').trim();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const displayName = String(req.body?.displayName || username).trim();
      const password = String(req.body?.password || '');

      if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) {
        return res.status(400).json({
          error: 'INVALID_USERNAME',
          message: 'Tên đăng nhập phải có 3-32 ký tự, chỉ gồm chữ, số, . _ hoặc -.',
        });
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'INVALID_EMAIL', message: 'Email không hợp lệ.' });
      }
      if (password.length < 8) {
        return res.status(400).json({
          error: 'WEAK_PASSWORD',
          message: 'Mật khẩu phải có ít nhất 8 ký tự.',
        });
      }

      const user = repo.createUser({
        username,
        email,
        displayName: displayName || username,
        passwordHash: hashPassword(password),
      });
      const token = randomBytes(32).toString('hex');
      repo.createSession({
        tokenHash: hashSessionToken(token),
        userId: user.id,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      });

      res.setHeader('Set-Cookie', sessionCookie(token));
      return res.status(201).json({ user });
    } catch (err) {
      if (String(err?.message || '').includes('UNIQUE constraint')) {
        return res.status(409).json({
          error: 'USER_EXISTS',
          message: 'Tên đăng nhập hoặc email đã được sử dụng.',
        });
      }
      console.error('[API] POST /auth/register error:', err);
      return res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Không thể đăng ký tài khoản.' });
    }
  });

  app.post('/auth/login', (req, res) => {
    const login = String(req.body?.login || req.body?.username || req.body?.email || '').trim();
    const password = String(req.body?.password || '');
    const user = repo.getUserByLogin(login);

    if (!user || !verifyPassword(password, user.passwordHash)) {
      return res.status(401).json({
        error: 'INVALID_CREDENTIALS',
        message: 'Tên đăng nhập/email hoặc mật khẩu không đúng.',
      });
    }

    const token = randomBytes(32).toString('hex');
    repo.createSession({
      tokenHash: hashSessionToken(token),
      userId: user.id,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    });
    res.setHeader('Set-Cookie', sessionCookie(token));
    return res.json({ user: repo.getUserById(user.id) });
  });

  app.get('/auth/me', (req, res) => {
    const token = getSessionToken(req);
    const user = token ? repo.getSessionUser(hashSessionToken(token)) : null;
    if (!user) return res.status(401).json({ error: 'UNAUTHENTICATED', message: 'Bạn chưa đăng nhập.' });
    return res.json({ user });
  });

  app.post('/auth/logout', (req, res) => {
    const token = getSessionToken(req);
    if (token) repo.deleteSession(hashSessionToken(token));
    res.setHeader('Set-Cookie', 'media_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
    return res.json({ success: true });
  });

  app.use('/videos', (req, res, next) => requireAuth(repo, req, res, next));
  app.use('/jobs', (req, res, next) => requireAuth(repo, req, res, next));

  app.get('/health', async (_req, res) => {
    const queue = await broker.health();
    const stats = repo.getStats();
    res.json({
      status: 'ok',
      service: 'media-api',
      timestamp: new Date().toISOString(),
      queue,
      stats,
    });
  });

  // 1. Đăng ký hoặc upload một video
  app.post('/videos', (req, res, next) => {
    const contentType = req.headers['content-type'] || '';
    if (contentType.includes('multipart/form-data')) {
      return upload.single('video')(req, res, (err) => {
        if (err) {
          return res.status(400).json({
            error: 'UPLOAD_ERROR',
            message: err.message,
          });
        }
        return next();
      });
    }
    return next();
  }, async (req, res) => {
    try {
      const file = req.file;
      const body = req.body || {};
      const videoId = randomUUID();

      if (file) {
        const title = String(body.title || file.originalname || 'Untitled Video').trim();
        const saved = await storage.saveUploadFromTemp(file.path, videoId, file.originalname);
        const initialMeta = parseOptionalJson(body.metadata);

        const video = repo.createVideo({
          id: videoId,
          title,
          sourceType: 'upload',
          originalFilename: file.originalname,
          storagePath: saved.relativePath,
          mimeType: file.mimetype || 'video/mp4',
          fileSize: saved.size,
          metadata: initialMeta,
        });

        return res.status(201).json(video);
      }

      // Register video via JSON (sourceUrl or filename reference)
      const title = String(body.title || '').trim();
      const sourceUrl = body.sourceUrl ? String(body.sourceUrl).trim() : null;
      const originalFilename = body.originalFilename
        ? String(body.originalFilename).trim()
        : sourceUrl
          ? path.basename(sourceUrl.split('?')[0]) || 'remote-video.mp4'
          : null;

      if (!title || (!sourceUrl && !originalFilename)) {
        return res.status(400).json({
          error: 'INVALID_VIDEO_INPUT',
          message:
            'Provide a multipart "video" file or JSON with "title" and "sourceUrl" (or "originalFilename").',
        });
      }

      if (sourceUrl) {
        try {
          const parsed = new URL(sourceUrl);
          if (!['http:', 'https:'].includes(parsed.protocol)) {
            throw new Error('Only http/https URLs are supported');
          }
        } catch (err) {
          return res.status(400).json({
            error: 'INVALID_SOURCE_URL',
            message: err.message,
          });
        }
      }

      const video = repo.createVideo({
        id: videoId,
        title,
        sourceType: 'url',
        originalFilename,
        sourceUrl,
        mimeType: body.mimeType || 'video/mp4',
        fileSize: body.fileSize ? Number(body.fileSize) : null,
        metadata: parseOptionalJson(body.metadata),
      });

      return res.status(201).json(video);
    } catch (err) {
      if (req.file?.path) {
        await fs.unlink(req.file.path).catch(() => {});
      }
      console.error('[API] POST /videos error:', err);
      return res.status(500).json({
        error: 'INTERNAL_ERROR',
        message: 'Failed to register video',
      });
    }
  });

  // 2 & 3. Tạo job xử lý video và đưa vào RabbitMQ queue
  app.post('/videos/:id/jobs', async (req, res) => {
    const video = repo.getVideoById(req.params.id);
    if (!video) {
      return res.status(404).json({
        error: 'VIDEO_NOT_FOUND',
        message: `Video ${req.params.id} not found`,
      });
    }

    const body = req.body || {};
    const taskType = String(body.taskType || body.type || '').trim().toLowerCase();

    if (!VALID_TASK_TYPES.includes(taskType)) {
      return res.status(400).json({
        error: 'INVALID_TASK_TYPE',
        message: `taskType must be one of: ${VALID_TASK_TYPES.join(', ')}`,
      });
    }

    const params = body.params && typeof body.params === 'object' ? body.params : {};
    const job = repo.createJob({
      videoId: video.id,
      taskType,
      params,
    });

    try {
      await broker.publish({
        jobId: job.id,
        videoId: video.id,
        taskType: job.taskType,
        params: job.params,
        enqueuedAt: new Date().toISOString(),
      });

      const queuedJob = repo.markJobQueued(job.id);
      return res.status(202).json(queuedJob);
    } catch (err) {
      console.error('[API] Failed to publish job to queue:', err);
      const failedJob = repo.markJobFailed(job.id, `Queue publish failed: ${err.message}`);
      return res.status(503).json({
        error: 'QUEUE_UNAVAILABLE',
        message: 'Could not enqueue job to RabbitMQ',
        job: failedJob,
      });
    }
  });

  // 8. Tra cứu danh sách video (hỗ trợ lọc video đã xử lý: ?processed=true hoặc ?status=PROCESSED)
  app.get('/videos', (req, res) => {
    const processedOnly =
      req.query.processed === 'true' || req.query.processed === '1';
    const status = req.query.status ? String(req.query.status).toUpperCase() : null;
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const offset = Math.max(0, Number(req.query.offset) || 0);

    const items = repo.listVideos({ status, processedOnly, limit, offset });
    const stats = repo.getStats();
    res.json({
      items,
      count: items.length,
      stats,
    });
  });

  // Chi tiết video kèm danh sách jobs và outputs
  app.get('/videos/:id', (req, res) => {
    const video = repo.getVideoById(req.params.id);
    if (!video) {
      return res.status(404).json({
        error: 'VIDEO_NOT_FOUND',
        message: `Video ${req.params.id} not found`,
      });
    }
    return res.json(video);
  });

  app.get('/videos/:id/jobs', (req, res) => {
    const video = repo.getVideoById(req.params.id);
    if (!video) {
      return res.status(404).json({
        error: 'VIDEO_NOT_FOUND',
        message: `Video ${req.params.id} not found`,
      });
    }
    return res.json({
      videoId: video.id,
      items: video.jobs,
    });
  });

  // 7. Tra cứu trạng thái job
  app.get('/jobs/:id', (req, res) => {
    const job = repo.getJobById(req.params.id);
    if (!job) {
      return res.status(404).json({
        error: 'JOB_NOT_FOUND',
        message: `Job ${req.params.id} not found`,
      });
    }
    return res.json(job);
  });

  app.get('/jobs', (req, res) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const items = repo.listRecentJobs(limit);
    res.json({ items, count: items.length });
  });

  return app;
}
