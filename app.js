// ================================================================
// MYTUBE 2.0 — Supabase App Logic
// ================================================================

// Check config is filled in
if (!window.SUPABASE_URL || window.SUPABASE_URL === 'YOUR_SUPABASE_PROJECT_URL') {
  document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('boot-screen').style.display = 'none';
    document.body.innerHTML += '<div style="position:fixed;inset:0;background:#020408;display:flex;align-items:center;justify-content:center;font-family:monospace;color:#ff2244;font-size:1rem;text-align:center;padding:2rem;z-index:9999"><div><div style="font-size:2rem;margin-bottom:1rem">⚠</div>Supabase config not set!<br><br><span style="color:#00f5ff;font-size:0.8rem">Open supabase-config.js and replace<br>YOUR_SUPABASE_PROJECT_URL and YOUR_SUPABASE_ANON_KEY<br>with your real values from Supabase → Settings → API</span></div></div>';
  });
  throw new Error('Supabase config not set');
}

const { createClient } = supabase;
const sb = createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);

// ── STATE ──
let currentUser = null;
let currentProfile = null;
let currentChannel = 'global';
let currentServer = null;
let currentVideoId = null;
let realtimeSubs = [];

// ── UTILS ──
function toast(msg, type = 'info') {
  const c = document.getElementById('toast-container');
  const t = document.createElement('div');
  t.className = `toast ${type}`;
  t.textContent = msg;
  c.appendChild(t);
  setTimeout(() => t.remove(), 3500);
}

function timeAgo(ts) {
  if (!ts) return '';
  const diff = (Date.now() - new Date(ts).getTime()) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
  if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
  return Math.floor(diff / 86400) + 'd ago';
}

function avatarLetter(name) {
  return name ? name.charAt(0).toUpperCase() : '?';
}

function escHtml(str) {
  if (!str) return '';
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ── UPLOAD TO SUPABASE STORAGE ──
async function uploadFile(file, bucket, showProgress = false) {
  const ext = file.name.split('.').pop();
  const path = `${currentUser.id}/${Date.now()}.${ext}`;

  if (showProgress) {
    const fill = document.getElementById('progress-fill');
    const txt = document.getElementById('progress-text');
    if (fill) fill.style.width = '30%';
    if (txt) txt.textContent = 'Uploading...';
  }

  const { error } = await sb.storage.from(bucket).upload(path, file, {
    cacheControl: '3600', upsert: false
  });
  if (error) throw new Error('Upload failed: ' + error.message);

  const { data } = sb.storage.from(bucket).getPublicUrl(path);

  if (showProgress) {
    const fill = document.getElementById('progress-fill');
    const txt = document.getElementById('progress-text');
    if (fill) fill.style.width = '100%';
    if (txt) txt.textContent = '100%';
  }

  return { url: data.publicUrl, path };
}

// ── CLEANUP: delete records older than 7 days ──
async function cleanupOldContent() {
  const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  for (const table of ['posts', 'videos', 'market_items']) {
    try {
      // Get old records to delete their storage files too
      const { data: old } = await sb.from(table).select('id, file_path, thumb_path').lt('created_at', cutoff);
      if (!old || old.length === 0) continue;

      // Delete storage files
      for (const row of old) {
        if (row.file_path) {
          const bucket = table === 'videos' ? 'videos' : 'images';
          await sb.storage.from(bucket).remove([row.file_path]);
        }
        if (row.thumb_path) {
          await sb.storage.from('images').remove([row.thumb_path]);
        }
      }

      // Delete DB records
      await sb.from(table).delete().lt('created_at', cutoff);
    } catch (e) { console.log('Cleanup error:', e); }
  }
}

// ── XP SYSTEM ──
async function addXP(amount) {
  if (!currentUser) return;
  const today = new Date().toISOString().split('T')[0];
  const { data: existing } = await sb.from('daily_xp')
    .select('id, xp').eq('user_id', currentUser.id).eq('date', today).single();

  if (existing) {
    await sb.from('daily_xp').update({ xp: existing.xp + amount }).eq('id', existing.id);
  } else {
    await sb.from('daily_xp').insert({
      user_id: currentUser.id,
      username: currentProfile.username,
      xp: amount, date: today
    });
  }

  await sb.from('profiles').update({ total_xp: (currentProfile.total_xp || 0) + amount }).eq('id', currentUser.id);
  currentProfile.total_xp = (currentProfile.total_xp || 0) + amount;
  document.getElementById('nav-xp').textContent = currentProfile.total_xp + ' XP';
}

// ================================================================
// ── BOOT ──
// ================================================================
window.addEventListener('load', () => {
  // Hide boot screen after 2.5s no matter what
  setTimeout(() => {
    const boot = document.getElementById('boot-screen');
    if (boot) {
      boot.classList.add('fade-out');
      setTimeout(() => { if (boot) boot.style.display = 'none'; }, 800);
    }
  }, 2500);

  // Start auth after a short delay to let Supabase load
  setTimeout(() => initAuth(), 500);
});

// ================================================================
// ── AUTH ──
// ================================================================
async function initAuth() {
  const { data: { session } } = await sb.auth.getSession();
  if (session) await handleUser(session.user);
  else showAuth();

  sb.auth.onAuthStateChange(async (event, session) => {
    if (session) await handleUser(session.user);
    else { currentUser = null; currentProfile = null; showAuth(); }
  });
}

async function handleUser(user) {
  currentUser = user;
  // Load or create profile
  let { data: profile } = await sb.from('profiles').select('*').eq('id', user.id).single();
  if (!profile) {
    const username = 'PILOT_' + user.id.slice(0, 6).toUpperCase();
    const { data: newProfile } = await sb.from('profiles').insert({
      id: user.id, username, email: user.email, total_xp: 0
    }).select().single();
    profile = newProfile;
  }
  currentProfile = profile;
  showApp();
  cleanupOldContent();
}

function showApp() {
  document.getElementById('auth-modal').classList.add('hidden');
  document.getElementById('app').classList.remove('hidden');
  document.getElementById('nav-username').textContent = currentProfile?.username || 'PILOT';
  document.getElementById('nav-xp').textContent = (currentProfile?.total_xp || 0) + ' XP';
  document.getElementById('nav-avatar').textContent = avatarLetter(currentProfile?.username);
  navigateTo('feed');
}

function showAuth() {
  document.getElementById('app').classList.add('hidden');
  document.getElementById('auth-modal').classList.remove('hidden');
}

// Auth tabs
let authMode = 'login';
document.getElementById('login-tab').onclick = () => {
  authMode = 'login';
  document.getElementById('login-tab').classList.add('active');
  document.getElementById('signup-tab').classList.remove('active');
  document.getElementById('auth-submit').textContent = 'DEPLOY';
};
document.getElementById('signup-tab').onclick = () => {
  authMode = 'signup';
  document.getElementById('signup-tab').classList.add('active');
  document.getElementById('login-tab').classList.remove('active');
  document.getElementById('auth-submit').textContent = 'REGISTER';
};

document.getElementById('auth-form').onsubmit = async (e) => {
  e.preventDefault();
  const email = document.getElementById('auth-email').value.trim();
  const username = document.getElementById('auth-username').value.trim().toUpperCase();
  const password = document.getElementById('auth-password').value;
  const errEl = document.getElementById('auth-error');
  errEl.classList.add('hidden');

  try {
    if (authMode === 'signup') {
      const { data, error } = await sb.auth.signUp({ email, password });
      if (error) throw error;
      // Save username to profile
      if (data.user) {
        await sb.from('profiles').upsert({
          id: data.user.id, username, email, total_xp: 0
        });
      }
      toast('Account created! You can now log in.', 'success');
    } else {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
    }
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
};

document.getElementById('logout-btn').onclick = async () => {
  realtimeSubs.forEach(s => sb.removeChannel(s));
  realtimeSubs = [];
  await sb.auth.signOut();
};

// ================================================================
// ── NAVIGATION ──
// ================================================================
document.querySelectorAll('.nav-btn').forEach(btn => {
  btn.onclick = () => navigateTo(btn.dataset.page);
});

function navigateTo(page) {
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.page === page));
  document.querySelectorAll('.page').forEach(p => p.classList.toggle('active', p.id === 'page-' + page));
  realtimeSubs.forEach(s => sb.removeChannel(s));
  realtimeSubs = [];
  switch (page) {
    case 'feed': loadFeed(); break;
    case 'videos': loadVideos(); break;
    case 'chat': loadChat(); break;
    case 'market': loadMarket(); break;
    case 'servers': loadServers(); break;
    case 'leaderboard': loadLeaderboard(); break;
    case 'profile': loadProfile(); break;
  }
}

// ================================================================
// ── FEED ──
// ================================================================
async function loadFeed() {
  const feedList = document.getElementById('feed-list');
  feedList.innerHTML = '<div class="loading-state">SCANNING NEURAL GRID...</div>';

  const { data: posts, error } = await sb.from('posts')
    .select('*').order('created_at', { ascending: false }).limit(30);

  if (error) { feedList.innerHTML = '<div class="empty-state">ERROR LOADING FEED</div>'; return; }
  if (!posts.length) { feedList.innerHTML = '<div class="empty-state">NO TRANSMISSIONS DETECTED</div>'; return; }

  feedList.innerHTML = '';
  posts.forEach(p => feedList.appendChild(renderPost(p)));

  // Realtime subscription
  const sub = sb.channel('posts-channel')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'posts' }, payload => {
      feedList.insertBefore(renderPost(payload.new), feedList.firstChild);
    })
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'posts' }, payload => {
      document.getElementById('post-' + payload.old.id)?.remove();
    })
    .subscribe();
  realtimeSubs.push(sub);
}

function renderPost(p) {
  const card = document.createElement('div');
  card.className = 'post-card';
  card.id = 'post-' + p.id;
  const liked = p.likes?.includes(currentUser.id);
  const isOwner = p.user_id === currentUser.id;
  card.innerHTML = `
    <div class="post-header">
      <div class="post-avatar">${avatarLetter(p.username)}</div>
      <div class="post-meta">
        <div class="post-username">${escHtml(p.username)}</div>
        <div class="post-time">${timeAgo(p.created_at)}</div>
      </div>
      ${isOwner ? `<button class="delete-btn" data-id="${p.id}">✕ DELETE</button>` : ''}
    </div>
    ${p.text ? `<div class="post-body">${escHtml(p.text)}</div>` : ''}
    ${p.image_url ? `<img class="post-img" src="${p.image_url}" alt=""/>` : ''}
    <div class="post-footer">
      <button class="reaction-btn ${liked ? 'liked' : ''}" data-id="${p.id}" data-action="like">
        ♥ <span>${p.likes?.length || 0}</span>
      </button>
      <button class="reaction-btn" data-id="${p.id}" data-action="comment-toggle">
        ◉ <span>${p.comment_count || 0}</span> REPLIES
      </button>
    </div>
    <div class="comments-section" id="comments-${p.id}" style="display:none">
      <div class="comments-list" id="clist-${p.id}"></div>
      <div class="comment-form">
        <input type="text" id="cinput-${p.id}" placeholder="Transmit response..."/>
        <button class="btn-primary" data-id="${p.id}" data-action="send-comment">SEND</button>
      </div>
    </div>
  `;
  card.querySelector('[data-action="like"]').onclick = () => toggleLike(p.id, p.likes);
  card.querySelector('[data-action="comment-toggle"]').onclick = () => {
    const sec = document.getElementById('comments-' + p.id);
    const showing = sec.style.display !== 'none';
    sec.style.display = showing ? 'none' : 'block';
    if (!showing) loadComments(p.id);
  };
  card.querySelector('[data-action="send-comment"]').onclick = () => sendComment(p.id);
  if (isOwner) card.querySelector('.delete-btn').onclick = () => deletePost(p.id, p.file_path);
  return card;
}

async function toggleLike(postId, currentLikes) {
  const likes = currentLikes || [];
  const liked = likes.includes(currentUser.id);
  const newLikes = liked ? likes.filter(id => id !== currentUser.id) : [...likes, currentUser.id];
  await sb.from('posts').update({ likes: newLikes }).eq('id', postId);
  if (!liked) addXP(1);
  loadFeed();
}

async function loadComments(postId) {
  const list = document.getElementById('clist-' + postId);
  list.innerHTML = '<div style="padding:0.5rem;font-family:var(--font-mono);font-size:0.7rem;color:var(--text-dim)">Loading...</div>';
  const { data } = await sb.from('comments').select('*').eq('post_id', postId).order('created_at').limit(30);
  list.innerHTML = '';
  (data || []).forEach(c => {
    const item = document.createElement('div');
    item.className = 'comment-item';
    item.innerHTML = `<strong>${escHtml(c.username)}</strong>: ${escHtml(c.text)}`;
    list.appendChild(item);
  });
}

async function sendComment(postId) {
  const input = document.getElementById('cinput-' + postId);
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  await sb.from('comments').insert({ post_id: postId, text, user_id: currentUser.id, username: currentProfile.username });
  const { data: post } = await sb.from('posts').select('comment_count').eq('id', postId).single();
  await sb.from('posts').update({ comment_count: (post?.comment_count || 0) + 1 }).eq('id', postId);
  loadComments(postId);
  addXP(2);
}

async function deletePost(id, filePath) {
  if (!confirm('Delete this transmission?')) return;
  if (filePath) await sb.storage.from('images').remove([filePath]);
  await sb.from('posts').delete().eq('id', id);
  toast('Transmission deleted', 'info');
}

// Create post
document.getElementById('create-post-btn').onclick = () => {
  document.getElementById('create-post-form').classList.toggle('hidden');
};

let selectedPostImage = null;
document.getElementById('post-image').onchange = (e) => {
  selectedPostImage = e.target.files[0];
  const prev = document.getElementById('post-preview');
  prev.classList.remove('hidden');
  prev.innerHTML = '';
  if (selectedPostImage) {
    const img = document.createElement('img');
    img.src = URL.createObjectURL(selectedPostImage);
    prev.appendChild(img);
  }
};

document.getElementById('submit-post').onclick = async () => {
  const text = document.getElementById('post-text').value.trim();
  if (!text && !selectedPostImage) { toast('Add text or image', 'error'); return; }
  const btn = document.getElementById('submit-post');
  btn.textContent = 'TRANSMITTING...'; btn.disabled = true;
  try {
    let image_url = null, file_path = null;
    if (selectedPostImage) {
      const result = await uploadFile(selectedPostImage, 'images');
      image_url = result.url; file_path = result.path;
    }
    await sb.from('posts').insert({
      text, image_url, file_path,
      user_id: currentUser.id, username: currentProfile.username,
      likes: [], comment_count: 0
    });
    document.getElementById('post-text').value = '';
    document.getElementById('post-preview').classList.add('hidden');
    selectedPostImage = null;
    document.getElementById('create-post-form').classList.add('hidden');
    toast('Transmission sent!', 'success');
    addXP(10);
  } catch (e) { toast('Error: ' + e.message, 'error'); }
  btn.textContent = 'TRANSMIT'; btn.disabled = false;
};

// ================================================================
// ── VIDEOS ──
// ================================================================
async function loadVideos() {
  const grid = document.getElementById('video-grid');
  grid.innerHTML = '<div class="loading-state">LOADING VIDEO ARCHIVE...</div>';
  const { data: videos } = await sb.from('videos').select('*').order('created_at', { ascending: false }).limit(24);
  if (!videos?.length) { grid.innerHTML = '<div class="empty-state">NO VIDEOS IN ARCHIVE</div>'; return; }
  grid.innerHTML = '';
  videos.forEach(v => grid.appendChild(renderVideoCard(v)));
}

function renderVideoCard(v) {
  const card = document.createElement('div');
  card.className = 'video-card';
  card.innerHTML = `
    <div class="video-thumb-wrap">
      ${v.thumb_url ? `<img src="${v.thumb_url}" alt=""/>` : '<div style="height:100%;display:flex;align-items:center;justify-content:center;font-size:2rem;color:var(--text-dim)">▶</div>'}
      <div class="play-badge">▶</div>
    </div>
    <div class="video-info">
      <div class="video-title">${escHtml(v.title || 'UNTITLED')}</div>
      <div class="video-meta">${escHtml(v.username)} · ${timeAgo(v.created_at)}</div>
    </div>
  `;
  card.onclick = () => openVideoPlayer(v);
  return card;
}

function openVideoPlayer(v) {
  currentVideoId = v.id;
  document.getElementById('player-title').textContent = v.title || 'VIDEO';
  document.getElementById('main-video-player').src = v.video_url;
  document.getElementById('player-uploader').textContent = '@ ' + v.username;
  document.getElementById('player-desc').textContent = v.description || '';
  document.getElementById('video-player-modal').classList.remove('hidden');
  loadVideoComments(v.id);
  addXP(1);
}

document.getElementById('close-player').onclick = () => {
  document.getElementById('video-player-modal').classList.add('hidden');
  document.getElementById('main-video-player').pause();
  document.getElementById('main-video-player').src = '';
};

async function loadVideoComments(videoId) {
  const list = document.getElementById('video-comments-list');
  list.innerHTML = '';
  const { data } = await sb.from('video_comments').select('*').eq('video_id', videoId).order('created_at').limit(30);
  (data || []).forEach(c => {
    const item = document.createElement('div');
    item.className = 'comment-item';
    item.innerHTML = `<strong>${escHtml(c.username)}</strong>: ${escHtml(c.text)}`;
    list.appendChild(item);
  });
}

document.getElementById('send-video-comment').onclick = async () => {
  const input = document.getElementById('video-comment-input');
  const text = input.value.trim();
  if (!text || !currentVideoId) return;
  input.value = '';
  await sb.from('video_comments').insert({ video_id: currentVideoId, text, user_id: currentUser.id, username: currentProfile.username });
  loadVideoComments(currentVideoId);
  addXP(2);
};

document.getElementById('upload-video-btn').onclick = () => {
  document.getElementById('video-upload-form').classList.toggle('hidden');
};

document.getElementById('video-file').onchange = (e) => {
  const f = e.target.files[0];
  if (f) {
    const el = document.getElementById('video-filename');
    el.textContent = '✓ ' + f.name;
    el.classList.remove('hidden');
  }
};

document.getElementById('submit-video').onclick = async () => {
  const title = document.getElementById('video-title').value.trim();
  const desc = document.getElementById('video-desc').value.trim();
  const videoFile = document.getElementById('video-file').files[0];
  const thumbFile = document.getElementById('video-thumb').files[0];
  if (!title || !videoFile) { toast('Title and video required', 'error'); return; }
  const btn = document.getElementById('submit-video');
  btn.textContent = 'UPLOADING...'; btn.disabled = true;
  document.getElementById('upload-progress').classList.remove('hidden');
  try {
    const { url: video_url, path: file_path } = await uploadFile(videoFile, 'videos', true);
    let thumb_url = null, thumb_path = null;
    if (thumbFile) {
      const t = await uploadFile(thumbFile, 'images');
      thumb_url = t.url; thumb_path = t.path;
    }
    await sb.from('videos').insert({ title, description: desc, video_url, file_path, thumb_url, thumb_path, user_id: currentUser.id, username: currentProfile.username });
    document.getElementById('video-upload-form').classList.add('hidden');
    document.getElementById('upload-progress').classList.add('hidden');
    toast('Video uploaded!', 'success');
    addXP(20);
    loadVideos();
  } catch (e) { toast('Error: ' + e.message, 'error'); }
  btn.textContent = 'UPLOAD'; btn.disabled = false;
};

// ================================================================
// ── CHAT ──
// ================================================================
function loadChat() {
  listenChannel(currentChannel);
}

async function listenChannel(channel) {
  realtimeSubs.forEach(s => sb.removeChannel(s));
  realtimeSubs = [];
  const msgContainer = document.getElementById('chat-messages');
  msgContainer.innerHTML = '';

  const { data: msgs } = await sb.from('chat_messages').select('*')
    .eq('channel', channel).order('created_at').limit(80);
  (msgs || []).forEach(m => msgContainer.appendChild(renderChatMsg(m)));
  msgContainer.scrollTop = msgContainer.scrollHeight;

  const sub = sb.channel('chat-' + channel)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages', filter: `channel=eq.${channel}` }, payload => {
      msgContainer.appendChild(renderChatMsg(payload.new));
      msgContainer.scrollTop = msgContainer.scrollHeight;
    }).subscribe();
  realtimeSubs.push(sub);
}

function renderChatMsg(m) {
  const div = document.createElement('div');
  div.className = 'chat-msg';
  div.innerHTML = `
    <div class="chat-msg-avatar">${avatarLetter(m.username)}</div>
    <div class="chat-msg-body">
      <div class="chat-msg-header">
        <span class="chat-msg-user">${escHtml(m.username)}</span>
        <span class="chat-msg-time">${timeAgo(m.created_at)}</span>
      </div>
      ${m.text ? `<div class="chat-msg-text">${escHtml(m.text)}</div>` : ''}
      ${m.image_url ? `<img class="chat-msg-img" src="${m.image_url}" alt=""/>` : ''}
    </div>
  `;
  return div;
}

document.querySelectorAll('.channel-btn').forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll('.channel-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentChannel = btn.dataset.channel;
    listenChannel(currentChannel);
  };
});

document.getElementById('send-chat').onclick = sendChatMessage;
document.getElementById('chat-input').onkeydown = (e) => { if (e.key === 'Enter') sendChatMessage(); };

let chatImageFile = null;
document.getElementById('chat-image').onchange = (e) => { chatImageFile = e.target.files[0]; toast('Image ready', 'info'); };

async function sendChatMessage() {
  const input = document.getElementById('chat-input');
  const text = input.value.trim();
  if (!text && !chatImageFile) return;
  input.value = '';
  let image_url = null;
  if (chatImageFile) {
    const result = await uploadFile(chatImageFile, 'images');
    image_url = result.url;
    chatImageFile = null;
    document.getElementById('chat-image').value = '';
  }
  await sb.from('chat_messages').insert({ text: text || null, image_url, channel: currentChannel, user_id: currentUser.id, username: currentProfile.username });
  addXP(1);
}

// ================================================================
// ── MARKET ──
// ================================================================
async function loadMarket() {
  const grid = document.getElementById('market-grid');
  grid.innerHTML = '<div class="loading-state">SCANNING MARKET...</div>';
  const { data: items } = await sb.from('market_items').select('*').order('created_at', { ascending: false }).limit(30);
  if (!items?.length) { grid.innerHTML = '<div class="empty-state">NO ITEMS LISTED</div>'; return; }
  grid.innerHTML = '';
  items.forEach(item => grid.appendChild(renderMarketCard(item)));
}

function renderMarketCard(item) {
  const card = document.createElement('div');
  card.className = 'market-card';
  card.innerHTML = `
    <div class="market-img">${item.image_url ? `<img src="${item.image_url}" alt=""/>` : '◆'}</div>
    <div class="market-info">
      <div class="market-name">${escHtml(item.name)}</div>
      <div class="market-price">${item.price ? item.price + ' CR' : 'TRADE'}</div>
      <div class="market-seller">@ ${escHtml(item.username)}</div>
    </div>
  `;
  card.onclick = () => openItemModal(item);
  return card;
}

function openItemModal(item) {
  const modal = document.getElementById('item-modal');
  const img = document.getElementById('item-modal-img');
  img.src = item.image_url || '';
  img.style.display = item.image_url ? 'block' : 'none';
  document.getElementById('item-modal-name').textContent = item.name;
  document.getElementById('item-modal-desc').textContent = item.description || 'No description';
  document.getElementById('item-modal-price').textContent = item.price ? item.price + ' Credits' : 'Trade';
  document.getElementById('item-modal-seller').textContent = '@ ' + item.username;
  document.getElementById('contact-seller').onclick = () => toast('Contact ' + item.username + ' in COMMS', 'info');
  modal.classList.remove('hidden');
}
document.getElementById('close-item').onclick = () => document.getElementById('item-modal').classList.add('hidden');

document.getElementById('list-item-btn').onclick = () => document.getElementById('list-item-form').classList.toggle('hidden');

document.getElementById('submit-item').onclick = async () => {
  const name = document.getElementById('item-name').value.trim();
  const desc = document.getElementById('item-desc').value.trim();
  const price = document.getElementById('item-price').value;
  const imgFile = document.getElementById('item-image').files[0];
  if (!name) { toast('Item name required', 'error'); return; }
  const btn = document.getElementById('submit-item');
  btn.textContent = 'LISTING...'; btn.disabled = true;
  try {
    let image_url = null, file_path = null;
    if (imgFile) {
      const result = await uploadFile(imgFile, 'images');
      image_url = result.url; file_path = result.path;
    }
    await sb.from('market_items').insert({ name, description: desc, price: price || null, image_url, file_path, user_id: currentUser.id, username: currentProfile.username });
    document.getElementById('list-item-form').classList.add('hidden');
    toast('Item listed!', 'success');
    addXP(5);
    loadMarket();
  } catch (e) { toast('Error: ' + e.message, 'error'); }
  btn.textContent = 'LIST'; btn.disabled = false;
};

// ================================================================
// ── SERVERS ──
// ================================================================
async function loadServers() {
  const list = document.getElementById('servers-list');
  list.innerHTML = '<div class="loading-state">DETECTING SERVERS...</div>';
  const { data: servers } = await sb.from('servers').select('*').order('created_at', { ascending: false }).limit(30);
  if (!servers?.length) { list.innerHTML = '<div class="empty-state">NO SERVERS FOUND</div>'; return; }
  list.innerHTML = '';
  servers.forEach(s => list.appendChild(renderServerCard(s)));
}

function renderServerCard(s) {
  const card = document.createElement('div');
  card.className = 'server-card';
  card.innerHTML = `
    <div class="server-card-icon">${s.icon_url ? `<img src="${s.icon_url}" alt=""/>` : '⚙'}</div>
    <div class="server-card-info">
      <div class="server-card-name">${escHtml(s.name)}</div>
      <div class="server-card-members">${s.member_count || 0} MEMBERS</div>
    </div>
  `;
  card.onclick = () => openServerView(s);
  return card;
}

let serverChatSub = null;
async function openServerView(s) {
  currentServer = s;
  document.getElementById('server-view').classList.remove('hidden');
  document.getElementById('sv-name').textContent = s.name;
  document.getElementById('sv-desc').textContent = s.description || '';
  document.getElementById('sv-members').textContent = (s.member_count || 0) + ' MEMBERS';
  const icon = document.getElementById('sv-icon');
  icon.src = s.icon_url || '';
  icon.style.display = s.icon_url ? 'block' : 'none';

  const members = s.members || [];
  const isMember = members.includes(currentUser.id);
  const btn = document.getElementById('join-leave-btn');
  btn.textContent = isMember ? 'LEAVE' : 'JOIN';
  btn.onclick = () => toggleServerMembership(s.id, isMember);

  // Load server chat
  if (serverChatSub) sb.removeChannel(serverChatSub);
  const msgBox = document.getElementById('server-messages');
  msgBox.innerHTML = '';
  const { data: msgs } = await sb.from('server_messages').select('*').eq('server_id', s.id).order('created_at').limit(80);
  (msgs || []).forEach(m => msgBox.appendChild(renderChatMsg(m)));
  msgBox.scrollTop = msgBox.scrollHeight;

  serverChatSub = sb.channel('server-' + s.id)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'server_messages', filter: `server_id=eq.${s.id}` }, payload => {
      msgBox.appendChild(renderChatMsg(payload.new));
      msgBox.scrollTop = msgBox.scrollHeight;
    }).subscribe();
}

async function toggleServerMembership(serverId, isMember) {
  const { data: server } = await sb.from('servers').select('members, member_count').eq('id', serverId).single();
  const members = server.members || [];
  if (isMember) {
    await sb.from('servers').update({ members: members.filter(id => id !== currentUser.id), member_count: (server.member_count || 1) - 1 }).eq('id', serverId);
    toast('Left server', 'info');
  } else {
    await sb.from('servers').update({ members: [...members, currentUser.id], member_count: (server.member_count || 0) + 1 }).eq('id', serverId);
    toast('Joined server!', 'success');
    addXP(5);
  }
  loadServers();
}

document.getElementById('send-server-chat').onclick = sendServerMessage;
document.getElementById('server-chat-input').onkeydown = (e) => { if (e.key === 'Enter') sendServerMessage(); };

async function sendServerMessage() {
  if (!currentServer) return;
  const input = document.getElementById('server-chat-input');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  await sb.from('server_messages').insert({ server_id: currentServer.id, text, user_id: currentUser.id, username: currentProfile.username });
  addXP(1);
}

document.getElementById('create-server-btn').onclick = () => document.getElementById('create-server-form').classList.toggle('hidden');

document.getElementById('submit-server').onclick = async () => {
  const name = document.getElementById('server-name').value.trim();
  const desc = document.getElementById('server-desc').value.trim();
  const iconFile = document.getElementById('server-icon').files[0];
  if (!name) { toast('Server name required', 'error'); return; }
  const btn = document.getElementById('submit-server');
  btn.textContent = 'DEPLOYING...'; btn.disabled = true;
  try {
    let icon_url = null;
    if (iconFile) {
      const result = await uploadFile(iconFile, 'images');
      icon_url = result.url;
    }
    await sb.from('servers').insert({ name, description: desc, icon_url, owner_id: currentUser.id, owner_name: currentProfile.username, members: [currentUser.id], member_count: 1 });
    document.getElementById('create-server-form').classList.add('hidden');
    toast('Server deployed!', 'success');
    addXP(15);
    loadServers();
  } catch (e) { toast('Error: ' + e.message, 'error'); }
  btn.textContent = 'DEPLOY'; btn.disabled = false;
};

// ================================================================
// ── LEADERBOARD ──
// ================================================================
async function loadLeaderboard() {
  const list = document.getElementById('leaderboard-list');
  list.innerHTML = '<div class="loading-state">COMPUTING RANKINGS...</div>';
  const today = new Date().toISOString().split('T')[0];
  document.getElementById('leaderboard-date').textContent = today;

  const { data } = await sb.from('daily_xp').select('*').eq('date', today).order('xp', { ascending: false }).limit(50);

  if (!data?.length) { list.innerHTML = '<div class="empty-state">NO BATTLES TODAY YET</div>'; return; }
  list.innerHTML = '';
  data.forEach((row, i) => {
    const rank = i + 1;
    const topClass = rank === 1 ? 'top-1' : rank === 2 ? 'top-2' : rank === 3 ? 'top-3' : '';
    const div = document.createElement('div');
    div.className = 'lb-row ' + topClass;
    div.innerHTML = `
      <div class="lb-rank ${rank > 3 ? 'lb-rank-other' : ''}">
        ${rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : '#' + rank}
      </div>
      <div class="lb-avatar">${avatarLetter(row.username)}</div>
      <div class="lb-name">${escHtml(row.username)}</div>
      <div class="lb-xp">${row.xp} <small>XP TODAY</small></div>
    `;
    list.appendChild(div);
  });
}

// ================================================================
// ── PROFILE ──
// ================================================================
async function loadProfile() {
  document.getElementById('profile-avatar-display').textContent = avatarLetter(currentProfile?.username);
  document.getElementById('profile-username-display').textContent = currentProfile?.username || 'PILOT';
  document.getElementById('profile-joined').textContent = 'Joined: ' + (currentProfile?.created_at ? new Date(currentProfile.created_at).toLocaleDateString() : '—');
  document.getElementById('stat-xp').textContent = currentProfile?.total_xp || 0;

  const [{ count: postCount }, { count: videoCount }, { count: itemCount }] = await Promise.all([
    sb.from('posts').select('*', { count: 'exact', head: true }).eq('user_id', currentUser.id),
    sb.from('videos').select('*', { count: 'exact', head: true }).eq('user_id', currentUser.id),
    sb.from('market_items').select('*', { count: 'exact', head: true }).eq('user_id', currentUser.id)
  ]);
  document.getElementById('stat-posts').textContent = postCount || 0;
  document.getElementById('stat-videos').textContent = videoCount || 0;
  document.getElementById('stat-items').textContent = itemCount || 0;

  loadProfileTab('my-posts');

  document.querySelectorAll('.profile-tab').forEach(tab => {
    tab.onclick = () => {
      document.querySelectorAll('.profile-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      loadProfileTab(tab.dataset.ptab);
    };
  });
}

async function loadProfileTab(tab) {
  const content = document.getElementById('profile-content');
  content.innerHTML = '<div class="loading-state">LOADING...</div>';
  if (tab === 'my-posts') {
    const { data } = await sb.from('posts').select('*').eq('user_id', currentUser.id).order('created_at', { ascending: false }).limit(20);
    content.innerHTML = '';
    if (!data?.length) { content.innerHTML = '<div class="empty-state">NO POSTS YET</div>'; return; }
    const fl = document.createElement('div'); fl.className = 'feed-list';
    data.forEach(p => fl.appendChild(renderPost(p)));
    content.appendChild(fl);
  } else if (tab === 'my-videos') {
    const { data } = await sb.from('videos').select('*').eq('user_id', currentUser.id).order('created_at', { ascending: false }).limit(20);
    content.innerHTML = '';
    if (!data?.length) { content.innerHTML = '<div class="empty-state">NO VIDEOS YET</div>'; return; }
    const grid = document.createElement('div'); grid.className = 'video-grid';
    data.forEach(v => grid.appendChild(renderVideoCard(v)));
    content.appendChild(grid);
  } else if (tab === 'my-items') {
    const { data } = await sb.from('market_items').select('*').eq('user_id', currentUser.id).order('created_at', { ascending: false }).limit(20);
    content.innerHTML = '';
    if (!data?.length) { content.innerHTML = '<div class="empty-state">NO ITEMS LISTED</div>'; return; }
    const grid = document.createElement('div'); grid.className = 'market-grid';
    data.forEach(i => grid.appendChild(renderMarketCard(i)));
    content.appendChild(grid);
  }
}

// ── CLOSE MODALS ON BG CLICK ──
document.getElementById('item-modal').onclick = (e) => {
  if (e.target === document.getElementById('item-modal')) document.getElementById('item-modal').classList.add('hidden');
};
document.getElementById('video-player-modal').onclick = (e) => {
  if (e.target === document.getElementById('video-player-modal')) {
    document.getElementById('video-player-modal').classList.add('hidden');
    document.getElementById('main-video-player').pause();
  }
};