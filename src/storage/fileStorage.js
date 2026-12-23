import fs from 'node:fs/promises';
import path from 'node:path';

export class FileStorage {
  constructor(storageDir) {
    this.storageDir = path.resolve(storageDir);
    this.uploadsDir = path.join(this.storageDir, 'uploads');
    this.outputsDir = path.join(this.storageDir, 'outputs');
  }

  async init() {
    await fs.mkdir(this.uploadsDir, { recursive: true });
    await fs.mkdir(this.outputsDir, { recursive: true });
  }

  sanitizeFilename(name) {
    const base = path.basename(name || 'video.mp4');
    return base.replace(/[^a-zA-Z0-9._-]/g, '_');
  }

  resolveSafePath(relativePath) {
    const normalized = path.normalize(relativePath).replace(/^([/\\])+/, '');
    const fullPath = path.resolve(this.storageDir, normalized);
    if (!fullPath.startsWith(this.storageDir + path.sep) && fullPath !== this.storageDir) {
      throw new Error('Invalid storage path traversal');
    }
    return fullPath;
  }

  async saveUploadFromTemp(tempPath, videoId, originalFilename) {
    await this.init();
    const safeName = this.sanitizeFilename(originalFilename);
    const relativePath = path.posix.join('uploads', `${videoId}-${safeName}`);
    const destPath = this.resolveSafePath(relativePath);
    await fs.mkdir(path.dirname(destPath), { recursive: true });
    await fs.copyFile(tempPath, destPath);
    await fs.unlink(tempPath).catch(() => {});
    const stat = await fs.stat(destPath);
    return {
      relativePath,
      fullPath: destPath,
      size: stat.size,
    };
  }

  async saveUploadBuffer(buffer, videoId, originalFilename) {
    await this.init();
    const safeName = this.sanitizeFilename(originalFilename);
    const relativePath = path.posix.join('uploads', `${videoId}-${safeName}`);
    const destPath = this.resolveSafePath(relativePath);
    await fs.writeFile(destPath, buffer);
    return {
      relativePath,
      fullPath: destPath,
      size: buffer.length,
    };
  }

  async writeOutputFile(videoId, jobId, filename, content) {
    const target = await this.prepareOutputFile(videoId, jobId, filename);
    await fs.writeFile(target.fullPath, content);
    const stat = await fs.stat(target.fullPath);
    return { ...target, size: stat.size };
  }

  async prepareOutputFile(videoId, jobId, filename) {
    await this.init();
    const safeName = this.sanitizeFilename(filename);
    const relativePath = path.posix.join('outputs', videoId, jobId, safeName);
    const destPath = this.resolveSafePath(relativePath);
    await fs.mkdir(path.dirname(destPath), { recursive: true });
    return {
      relativePath,
      fullPath: destPath,
      publicUrl: `/storage/${relativePath}`,
    };
  }

  async writeOutputJson(videoId, jobId, filename, data) {
    const serialized = JSON.stringify(data, null, 2);
    return this.writeOutputFile(videoId, jobId, filename, Buffer.from(serialized, 'utf8'));
  }

  async statIfExists(relativePath) {
    if (!relativePath) return null;
    try {
      const fullPath = this.resolveSafePath(relativePath);
      const stat = await fs.stat(fullPath);
      return { fullPath, size: stat.size };
    } catch {
      return null;
    }
  }
}
