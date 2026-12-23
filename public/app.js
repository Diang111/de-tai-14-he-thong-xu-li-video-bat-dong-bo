const state = {
  mode: 'upload',
  filter: 'all',
  videos: [],
  jobs: [],
  authMode: 'login',
  user: null,
  pollTimer: null,
};

const el = {
  healthPill: document.getElementById('healthPill'),
  healthText: document.getElementById('healthText'),
  statVideosTotal: document.getElementById('statVideosTotal'),
  statVideosProcessed: document.getElementById('statVideosProcessed'),
  statJobsActive: document.getElementById('statJobsActive'),
  statJobsCompleted: document.getElementById('statJobsCompleted'),
  videoForm: document.getElementById('videoForm'),
  videoTitle: document.getElementById('videoTitle'),
  videoFile: document.getElementById('videoFile'),
  videoUrl: document.getElementById('videoUrl'),
  uploadFields: document.getElementById('uploadFields'),
  urlFields: document.getElementById('urlFields'),
  sampleVideoBtn: document.getElementById('sampleVideoBtn'),
  formFeedback: document.getElementById('formFeedback'),
  jobsList: document.getElementById('jobsList'),
  videosList: document.getElementById('videosList'),
  refreshJobsBtn: document.getElementById('refreshJobsBtn'),
  authModal: document.getElementById('authModal'),
  openAuthBtn: document.getElementById('openAuthBtn'),
  closeAuthBtn: document.getElementById('closeAuthBtn'),
  authBackdrop: document.getElementById('authBackdrop'),
  authControls: document.getElementById('authControls'),
  authGate: document.getElementById('authGate'),
  authGateLoginBtn: document.getElementById('authGateLoginBtn'),
  authForm: document.getElementById('authForm'),
  authDisplayName: document.getElementById('authDisplayName'),
  authUsername: document.getElementById('authUsername'),
  authEmail: document.getElementById('authEmail'),
  authPassword: document.getElementById('authPassword'),
  authDisplayNameField: document.getElementById('authDisplayNameField'),
  authUsernameField: document.getElementById('authUsernameField'),
  authEmailField: document.getElementById('authEmailField'),
  authSubmitBtn: document.getElementById('authSubmitBtn'),
  authFeedback: document.getElementById('authFeedback'),
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatBytes(bytes) {
  if (!bytes) return 'N/A';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function setAuthMode(mode) {
  state.authMode = mode;
  document.querySelectorAll('[data-auth-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.authMode === mode);
  });
  const isRegister = mode === 'register';
  el.authDisplayNameField.classList.toggle('hidden', !isRegister);
  el.authEmailField.classList.toggle('hidden', !isRegister);
  el.authUsernameField.querySelector('span').textContent = isRegister ? 'Tên đăng nhập' : 'Tên đăng nhập hoặc email';
  el.authSubmitBtn.textContent = isRegister ? 'Tạo tài khoản' : 'Đăng nhập';
  el.authFeedback.textContent = '';
  el.authPassword.value = '';
}

function openAuthModal() {
  el.authModal.classList.remove('hidden');
  setAuthMode(state.authMode);
  el.authUsername.focus();
}

function requireLogin() {
  if (state.user) return true;
  setAuthMode('login');
  openAuthModal();
  el.authFeedback.textContent = 'Vui lòng đăng nhập hoặc đăng ký để tiếp tục.';
  return false;
}

function closeAuthModal() {
  el.authModal.classList.add('hidden');
}

function renderAuth(user) {
  state.user = user;
  el.authGate.classList.toggle('hidden', Boolean(user));
  if (user) {
    el.authControls.innerHTML = `
      <span class="auth-user">Xin chào, <strong>${escapeHtml(user.displayName)}</strong></span>
      <button type="button" class="btn btn-ghost btn-sm" id="logoutBtn">Đăng xuất</button>
    `;
    document.getElementById('logoutBtn').addEventListener('click', logout);
  } else {
    el.authControls.innerHTML = '<button type="button" class="btn btn-ghost btn-sm" id="openAuthBtn">Đăng nhập</button>';
    document.getElementById('openAuthBtn').addEventListener('click', openAuthModal);
  }
}

async function logout() {
  await fetch('/auth/logout', { method: 'POST' });
  renderAuth(null);
}

async function loadAuth() {
  const [authRes, healthRes] = await Promise.all([fetch('/auth/me'), fetch('/health')]);
  if (healthRes.ok) {
    renderHealth(await healthRes.json());
  }
  if (authRes.ok) {
    const data = await authRes.json();
    renderAuth(data.user);
    await refreshAll();
  } else {
    renderAuth(null);
  }
}

document.querySelectorAll('[data-auth-mode]').forEach((btn) => {
  btn.addEventListener('click', () => setAuthMode(btn.dataset.authMode));
});

el.openAuthBtn.addEventListener('click', openAuthModal);
el.authGateLoginBtn.addEventListener('click', openAuthModal);
el.closeAuthBtn.addEventListener('click', closeAuthModal);
el.authBackdrop.addEventListener('click', closeAuthModal);

el.authForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  el.authFeedback.textContent = state.authMode === 'register' ? 'Đang tạo tài khoản...' : 'Đang đăng nhập...';

  const body = state.authMode === 'register'
    ? {
        username: el.authUsername.value.trim(),
        email: el.authEmail.value.trim(),
        displayName: el.authDisplayName.value.trim(),
        password: el.authPassword.value,
      }
    : {
        login: el.authUsername.value.trim(),
        password: el.authPassword.value,
      };

  const res = await fetch(state.authMode === 'register' ? '/auth/register' : '/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) {
    el.authFeedback.textContent = `Lỗi: ${data.message || 'Thao tác thất bại'}`;
    return;
  }

  renderAuth(data.user);
  closeAuthModal();
  el.authForm.reset();
  await refreshAll();
});

document.querySelectorAll('[data-mode]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.mode = btn.dataset.mode;
    document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b === btn));
    el.uploadFields.classList.toggle('hidden', state.mode !== 'upload');
    el.urlFields.classList.toggle('hidden', state.mode !== 'url');
  });
});

document.querySelectorAll('[data-filter]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.filter = btn.dataset.filter;
    document.querySelectorAll('[data-filter]').forEach((b) => b.classList.toggle('active', b === btn));
    if (!requireLogin()) return;
    refreshAll();
  });
});

el.sampleVideoBtn.addEventListener('click', async () => {
  if (!requireLogin()) return;
  const num = Math.floor(100 + Math.random() * 900);
  const res = await fetch('/videos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: `Demo Video #${num}`,
      sourceUrl: `https://cdn.example.com/videos/demo-${num}.mp4`,
      fileSize: 28500000,
    }),
  });
  const data = await res.json();
  if (res.status === 401) {
    renderAuth(null);
    requireLogin();
    return;
  }
  if (res.ok) {
    el.formFeedback.textContent = `Đã tạo video mẫu: ${data.title} (${data.id.slice(0, 8)})`;
    await refreshAll();
  } else {
    el.formFeedback.textContent = `Lỗi: ${data.message}`;
  }
});

el.videoForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!requireLogin()) return;
  el.formFeedback.textContent = 'Đang gửi video...';

  let response;
  if (state.mode === 'upload') {
    const file = el.videoFile.files[0];
    if (!file) {
      el.formFeedback.textContent = 'Vui lòng chọn một file video để upload.';
      return;
    }
    const formData = new FormData();
    formData.append('title', el.videoTitle.value.trim() || file.name);
    formData.append('video', file);
    response = await fetch('/videos', { method: 'POST', body: formData });
  } else {
    const url = el.videoUrl.value.trim();
    if (!url) {
      el.formFeedback.textContent = 'Vui lòng nhập đường dẫn URL video.';
      return;
    }
    response = await fetch('/videos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: el.videoTitle.value.trim(),
        sourceUrl: url,
      }),
    });
  }

  const data = await response.json();
  if (response.status === 401) {
    renderAuth(null);
    requireLogin();
    return;
  }
  if (!response.ok) {
    el.formFeedback.textContent = `Lỗi: ${data.message || 'Không thể đăng ký video'}`;
    return;
  }

  el.formFeedback.textContent = `Đã tiếp nhận video "${data.title}" (${data.id.slice(0, 8)})`;
  el.videoForm.reset();
  await refreshAll();
});

el.refreshJobsBtn.addEventListener('click', () => {
  if (!requireLogin()) return;
  refreshAll();
});

window.dispatchJob = async function dispatchJob(videoId, taskType) {
  if (!requireLogin()) return;
  const selectEl = document.getElementById(`res-${videoId}`);
  const params =
    taskType === 'transcode'
      ? { targetResolution: selectEl ? selectEl.value : '720p', format: 'mp4' }
      : taskType === 'thumbnail'
        ? { timestampSec: 5 }
        : {};

  const res = await fetch(`/videos/${videoId}/jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ taskType, params }),
  });

  if (!res.ok) {
    const err = await res.json();
    if (res.status === 401) {
      renderAuth(null);
      requireLogin();
      return;
    }
    alert(`Không thể tạo job: ${err.message}`);
    return;
  }

  await refreshAll();
};

function renderHealth(health) {
  const driver = health.queue?.driver || 'unknown';
  const connected = health.queue?.connected;
  el.healthPill.classList.toggle('ok', Boolean(connected));
  el.healthText.textContent = connected
    ? `Media API Online • Queue: ${driver}`
    : `Queue disconnected (${driver})`;
}

function renderStats(stats) {
  if (!stats) return;
  el.statVideosTotal.textContent = stats.videos.total;
  el.statVideosProcessed.textContent = stats.videos.processed;
  el.statJobsActive.textContent = (stats.jobs.queued || 0) + (stats.jobs.processing || 0);
  el.statJobsCompleted.textContent = stats.jobs.completed;
}

function renderJobs(jobs) {
  if (!jobs.length) {
    el.jobsList.innerHTML = '<p class="empty-state">Chưa có job nào. Hãy đăng ký video và tạo job xử lý.</p>';
    return;
  }

  el.jobsList.innerHTML = jobs
    .map((job) => {
      const summary = job.result?.summary ? `<div>${escapeHtml(job.result.summary)}</div>` : '';
      const err = job.errorMessage ? `<div style="color:#f87171">${escapeHtml(job.errorMessage)}</div>` : '';
      return `
        <div class="job-item">
          <div class="job-top">
            <span class="job-title">${escapeHtml(job.taskType.toUpperCase())} • #${escapeHtml(job.id.slice(0, 8))}</span>
            <span class="badge badge-${escapeHtml(job.status)}">${escapeHtml(job.status)} (${job.progress}%)</span>
          </div>
          <div class="job-meta">Video: ${escapeHtml(job.videoId.slice(0, 8))} • ${escapeHtml(job.stage || '')}</div>
          <div class="progress-track">
            <div class="progress-bar" style="width:${job.progress}%"></div>
          </div>
          ${summary}${err}
        </div>
      `;
    })
    .join('');
}

function renderVideos(videos) {
  const filtered =
    state.filter === 'active'
      ? videos.filter((v) => v.status === 'QUEUED' || v.status === 'PROCESSING')
      : videos;

  if (!filtered.length) {
    el.videosList.innerHTML = '<p class="empty-state">Không có video nào phù hợp bộ lọc hiện tại.</p>';
    return;
  }

  el.videosList.innerHTML = filtered
    .map((video) => {
      const thumb = (video.outputs || []).find((o) => o.outputType === 'thumbnail');
      const thumbHtml = thumb
        ? `<img class="thumb-preview" src="${escapeHtml(thumb.publicUrl)}" alt="Thumbnail ${escapeHtml(video.title)}" />`
        : '';

      const metaHtml = video.metadata
        ? `<div class="metadata-box">
             <strong>Metadata:</strong> ${escapeHtml(video.metadata.resolution || 'N/A')} •
             ${escapeHtml(video.metadata.durationSeconds || '?')}s •
             ${escapeHtml(video.metadata.videoCodec || 'h264')} •
             ${formatBytes(video.metadata.fileSizeBytes || video.fileSize)}
           </div>`
        : '';

      const canTranscode = video.sourceType === 'upload';
      const sourceFilename = String(video.originalFilename || 'video').split(/[\\/]/).pop().replace(/[^\w.-]/g, '_');
      const sourceActionHtml = video.sourceType === 'upload' && video.storagePath
        ? `<a class="btn btn-secondary btn-sm source-download" href="${escapeHtml(`/storage/${video.storagePath}`)}" download="${escapeHtml(sourceFilename)}">Tải video gốc</a>`
        : video.sourceType === 'url' && video.sourceUrl
          ? `<a class="btn btn-secondary btn-sm source-download" href="${escapeHtml(video.sourceUrl)}" target="_blank" rel="noopener noreferrer">Mở video nguồn ↗</a>`
          : '';
      const outputsHtml = (video.outputs || []).length
        ? `<div class="outputs-list">
             <strong>Kết quả đầu ra (${video.outputs.length}):</strong>
             ${video.outputs
               .map((o) => {
                const isDownloadableVideo = o.outputType === 'transcoded_video' && o.extra?.realTranscode === true;
                 const filename = String(o.filePath || '').split('/').pop() || 'video';
                 const downloadAttrs = isDownloadableVideo
                   ? `class="output-link download-output" download="${escapeHtml(filename)}"`
                   : 'class="output-link" target="_blank" rel="noopener"';
                const outputLabel = isDownloadableVideo
                  ? `Tải video ${escapeHtml(o.extra.targetResolution || '')}`
                  : escapeHtml(o.outputType);
                 return `
                   <a ${downloadAttrs} href="${escapeHtml(o.publicUrl)}">
                     <span>${outputLabel}</span>
                     <span>${formatBytes(o.fileSize)}${isDownloadableVideo ? '' : ' ↗'}</span>
                   </a>
                 `;
               })
               .join('')}
           </div>`
        : '';

      return `
        <article class="video-card">
          <div class="video-header">
            <div>
              <h3 class="video-title">${escapeHtml(video.title)}</h3>
              <div class="video-sub">
                ID: ${escapeHtml(video.id.slice(0, 8))} • ${escapeHtml(video.sourceType)} • ${formatBytes(video.fileSize)}
              </div>
            </div>
            <span class="badge badge-${escapeHtml(video.status)}">${escapeHtml(video.status)}</span>
          </div>
          ${thumbHtml}
          ${metaHtml}
          <div class="job-actions">
            ${sourceActionHtml}
            <button type="button" class="btn btn-secondary btn-sm" onclick="dispatchJob('${video.id}', 'thumbnail')">+ Thumbnail</button>
            <button type="button" class="btn btn-secondary btn-sm" onclick="dispatchJob('${video.id}', 'metadata')">+ Metadata</button>
            <select id="res-${video.id}" style="padding:5px 8px;font-size:12px;" ${canTranscode ? '' : 'disabled'}>
              <option value="360p">360p</option>
              <option value="480p">480p</option>
              <option value="720p" selected>720p</option>
              <option value="1080p">1080p</option>
            </select>
            <button type="button" class="btn btn-primary btn-sm" onclick="dispatchJob('${video.id}', 'transcode')" ${canTranscode ? '' : 'disabled title="Chuyển mã thật cần tải video lên hệ thống"'}>+ Transcode</button>
          </div>
          ${canTranscode ? '' : '<small class="transcode-note">Video đăng ký bằng URL chưa hỗ trợ tải nguồn để chuyển mã.</small>'}
          ${outputsHtml}
        </article>
      `;
    })
    .join('');
}

async function refreshAll() {
  if (!state.user) return;

  const videoQuery = state.filter === 'processed' ? '/videos?processed=true' : '/videos';
  const [healthRes, videosRes, jobsRes] = await Promise.all([
    fetch('/health'),
    fetch(videoQuery),
    fetch('/jobs?limit=20'),
  ]);

  if (videosRes.status === 401 || jobsRes.status === 401) {
    renderAuth(null);
    requireLogin();
    return;
  }

  if (healthRes.ok) {
    renderHealth(await healthRes.json());
  }
  if (videosRes.ok) {
    const vData = await videosRes.json();
    state.videos = vData.items || [];
    renderStats(vData.stats);
    renderVideos(state.videos);
  }
  if (jobsRes.ok) {
    const jData = await jobsRes.json();
    state.jobs = jData.items || [];
    renderJobs(state.jobs);
  }
}

setAuthMode('login');
loadAuth();
state.pollTimer = setInterval(refreshAll, 1500);
