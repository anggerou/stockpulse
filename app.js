(function () {
  const LEGACY_STORAGE_KEY = 'stockpulse_opname_v3';
  const GUEST_STORAGE_KEY = 'stockpulse_guest_v1';
  const USER_STORAGE_PREFIX = 'stockpulse_user_v1:';
  const EMAIL_MAP_KEY = 'stockpulse_email_map_v1';
  const THEME_KEY = 'stockpulse_theme';

  // ============================================================
  // SUPABASE INITIALIZATION (FROM env.js)
  // ============================================================
  const env = window.__ENV__ || {};
  const SUPABASE_URL = (env.SUPABASE_URL || '').trim();
  const SUPABASE_ANON_KEY = (env.SUPABASE_ANON_KEY || '').trim();
  const isSupabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY && window.supabase);
  const sb = isSupabaseConfigured ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

  let currentUser = null;
  let userStore = null;
  let sessionsList = [];
  let authMode = 'SIGNIN'; // 'SIGNIN' | 'SIGNUP'
  let allowGuestWorkspace = false;

  // Auth & sync coordination guards
  let loadedUserId = null;
  let activeLoadPromise = null;
  let flushPromise = null;
  let flushTimer = null;
  let retryAttempt = 0;
  let isSigningOut = false;
  let isSyncing = false;
  const missingItemColumns = new Set();

  function setWorkspaceVisible(visible) {
    const nav = document.getElementById('floatingNav');
    const header = document.querySelector('header.hero-blend');
    const main = document.querySelector('main');
    [nav, header, main].forEach(el => {
      if (!el) return;
      if (visible) el.classList.remove('hidden');
      else el.classList.add('hidden');
    });
  }

  function todayIso() {
    return new Date().toISOString().slice(0, 10);
  }

  function normalizeEmail(email) {
    return String(email || '').trim().toLowerCase();
  }

  function isValidUuid(value) {
    return typeof value === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
  }

  function cryptoId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function cloneItem(item) {
    const phys = item.physicalQty === null || item.physicalQty === undefined || item.physicalQty === ''
      ? null
      : Number(item.physicalQty);
    return {
      id: isValidUuid(item.id) ? item.id : cryptoId(),
      name: String(item.name || ''),
      systemQty: Math.max(0, Number(item.systemQty || 0)),
      physicalQty: Number.isNaN(phys) ? null : phys,
      itemDate: item.itemDate || todayIso(),
      note: normalizeKeterangan(item.note, phys),
      updatedAt: item.updatedAt || new Date().toISOString()
    };
  }

  function createSampleItems() {
    const today = todayIso();
    const now = new Date().toISOString();
    return [
      { id: cryptoId(), name: 'Kopi Arabica Gayo 250g', systemQty: 40, physicalQty: 35, itemDate: today, note: 'Masih Ada', updatedAt: now },
      { id: cryptoId(), name: 'Tisu Gulung Jumbo', systemQty: 25, physicalQty: 0, itemDate: today, note: 'Habis', updatedAt: now },
      { id: cryptoId(), name: 'Gelas Kertas 8oz (50pcs)', systemQty: 30, physicalQty: null, itemDate: today, note: 'Masih Ada', updatedAt: now }
    ];
  }

  function isUntouchedSampleItems(items) {
    if (!Array.isArray(items) || items.length !== 3) return false;
    const sig = items.map(i => `${i.name}|${i.systemQty}|${i.physicalQty ?? ''}|${i.note}`).sort().join(';;');
    const expected = [
      'Gelas Kertas 8oz (50pcs)|30||Masih Ada',
      'Kopi Arabica Gayo 250g|40|35|Masih Ada',
      'Tisu Gulung Jumbo|25|0|Habis'
    ].sort().join(';;');
    return sig === expected;
  }

  function defaultState() {
    return {
      sessionId: cryptoId(),
      sessionTitle: 'Stock Opname',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      items: createSampleItems()
    };
  }

  // ============================================================
  // SAFE LOCALSTORAGE HELPERS (GUEST & PER-USER ISOLATED)
  // ============================================================
  function readJson(key) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (err) {
      console.error(`Gagal membaca storage (${key}):`, err);
      return null;
    }
  }

  function writeJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (err) {
      console.error(`Gagal menyimpan storage (${key}):`, err);
      return false;
    }
  }

  function loadEmailMap() {
    const map = readJson(EMAIL_MAP_KEY);
    return map && typeof map === 'object' ? map : {};
  }

  function saveEmailMapping(email, userId) {
    const norm = normalizeEmail(email);
    if (!norm || !userId) return;
    const map = loadEmailMap();
    if (map[norm] !== userId) {
      map[norm] = userId;
      writeJson(EMAIL_MAP_KEY, map);
    }
  }

  function createEmptyUserStore(userId, email) {
    return {
      version: 1,
      userId,
      email: normalizeEmail(email),
      activeSessionId: null,
      sessions: {},
      pendingOps: [],
      lastSyncedAt: null,
      lastSyncError: null,
      legacyMigrated: false
    };
  }

  function sanitizeSessionSnapshot(sess) {
    if (!sess || typeof sess !== 'object') return null;
    const id = isValidUuid(sess.id || sess.sessionId) ? (sess.id || sess.sessionId) : cryptoId();
    const createdAt = sess.createdAt || sess.created_at || new Date().toISOString();
    const updatedAt = sess.updatedAt || sess.updated_at || createdAt;
    const items = Array.isArray(sess.items) ? sess.items.map(cloneItem) : [];
    return {
      id,
      title: String(sess.title || sess.sessionTitle || 'Stock Opname').trim() || 'Stock Opname',
      createdAt,
      updatedAt,
      items
    };
  }

  function loadUserStore(userId, email) {
    const normEmail = normalizeEmail(email);
    const key = USER_STORAGE_PREFIX + userId;
    let store = readJson(key);

    // Fallback: if Supabase recreated a userId for the exact same email, reuse only matching-email cache
    if (!store && normEmail) {
      const map = loadEmailMap();
      const prevUserId = map[normEmail];
      if (prevUserId && prevUserId !== userId) {
        const prevStore = readJson(USER_STORAGE_PREFIX + prevUserId);
        if (prevStore && normalizeEmail(prevStore.email) === normEmail) {
          store = { ...prevStore, userId, email: normEmail };
        }
      }
    }

    if (!store || typeof store !== 'object') {
      store = createEmptyUserStore(userId, normEmail);
    }

    store.version = 1;
    store.userId = userId;
    store.email = normEmail || store.email || '';
    if (!store.sessions || typeof store.sessions !== 'object') store.sessions = {};
    if (!Array.isArray(store.pendingOps)) store.pendingOps = [];
    if (typeof store.legacyMigrated !== 'boolean') store.legacyMigrated = false;

    // Normalize existing cached sessions & ensure valid UUIDs
    const cleanSessions = {};
    for (const [sid, rawSess] of Object.entries(store.sessions)) {
      const clean = sanitizeSessionSnapshot({ ...rawSess, id: rawSess?.id || sid });
      if (clean) cleanSessions[clean.id] = clean;
    }
    store.sessions = cleanSessions;

    saveEmailMapping(store.email, userId);
    writeJson(key, store);
    return store;
  }

  function saveUserStore(store = userStore) {
    if (!store || !store.userId) return;
    writeJson(USER_STORAGE_PREFIX + store.userId, store);
  }

  function loadLegacyState() {
    const parsed = readJson(LEGACY_STORAGE_KEY);
    if (!parsed || !Array.isArray(parsed.items)) return null;
    return {
      sessionId: isValidUuid(parsed.sessionId) ? parsed.sessionId : cryptoId(),
      sessionTitle: String(parsed.sessionTitle || 'Stock Opname').trim() || 'Stock Opname',
      createdAt: parsed.createdAt || new Date().toISOString(),
      updatedAt: parsed.updatedAt || parsed.createdAt || new Date().toISOString(),
      items: parsed.items.map(cloneItem)
    };
  }

  function loadGuestState() {
    const guest = readJson(GUEST_STORAGE_KEY);
    if (guest && Array.isArray(guest.items)) {
      return {
        sessionId: isValidUuid(guest.sessionId) ? guest.sessionId : cryptoId(),
        sessionTitle: String(guest.sessionTitle || 'Stock Opname').trim() || 'Stock Opname',
        createdAt: guest.createdAt || new Date().toISOString(),
        updatedAt: guest.updatedAt || guest.createdAt || new Date().toISOString(),
        items: guest.items.map(cloneItem)
      };
    }
    const legacy = loadLegacyState();
    if (legacy) {
      writeJson(GUEST_STORAGE_KEY, legacy);
      return legacy;
    }
    return defaultState();
  }

  function saveGuestState(nextState) {
    writeJson(GUEST_STORAGE_KEY, nextState);
  }

  let state = loadGuestState();
  let filters = { search: '', status: 'ALL' };
  let confirmCallback = null;
  let confirmCancelCallback = null;

  function saveActiveStateToStore() {
    const now = new Date().toISOString();
    state.updatedAt = now;

    if (currentUser && userStore && userStore.userId === currentUser.id && state.sessionId) {
      userStore.activeSessionId = state.sessionId;
      userStore.sessions[state.sessionId] = {
        id: state.sessionId,
        title: state.sessionTitle || 'Stock Opname',
        createdAt: state.createdAt || now,
        updatedAt: now,
        items: state.items.map(cloneItem)
      };
      saveUserStore(userStore);
      const listEntry = sessionsList.find(s => s.id === state.sessionId);
      if (listEntry) {
        listEntry.title = state.sessionTitle || 'Stock Opname';
        listEntry.updated_at = now;
      }
      return;
    }

    saveGuestState(state);
  }

  // Backward-compatible alias used across handlers
  function saveLocalState() {
    saveActiveStateToStore();
  }

  // ============================================================
  // PERSISTENT SYNC QUEUE (OUTBOX) PER USER
  // ============================================================
  function enqueueOp(store, opEntry) {
    if (!store) return;
    if (!Array.isArray(store.pendingOps)) store.pendingOps = [];
    const entry = {
      ...opEntry,
      opId: opEntry.opId || cryptoId(),
      ts: opEntry.ts || Date.now()
    };

    if (entry.op === 'upsert_session') {
      store.pendingOps = store.pendingOps.filter(
        o => !(o.op === 'upsert_session' && o.sessionId === entry.sessionId)
      );
      store.pendingOps.push(entry);
    } else if (entry.op === 'upsert_item' && entry.item) {
      const cleanItem = cloneItem(entry.item);
      store.pendingOps = store.pendingOps.filter(
        o => !((o.op === 'upsert_item' || o.op === 'delete_item') && o.itemId === cleanItem.id)
      );
      store.pendingOps.push({ ...entry, itemId: cleanItem.id, item: cleanItem });
    } else if (entry.op === 'delete_item') {
      store.pendingOps = store.pendingOps.filter(
        o => !((o.op === 'upsert_item' || o.op === 'delete_item') && o.itemId === entry.itemId)
      );
      store.pendingOps.push(entry);
    } else if (entry.op === 'clear_session_items') {
      store.pendingOps = store.pendingOps.filter(
        o => !((o.op === 'upsert_item' || o.op === 'delete_item' || o.op === 'clear_session_items') && o.sessionId === entry.sessionId)
      );
      store.pendingOps.push(entry);
    }
    saveUserStore(store);
  }

  function removeCompletedOpIds(store, completedIds) {
    if (!store || !completedIds || completedIds.size === 0) return;
    store.pendingOps = (store.pendingOps || []).filter(o => !completedIds.has(o.opId));
    saveUserStore(store);
  }

  function applyPendingOpsToItems(baseItems, sessionId, pendingOps) {
    let result = (baseItems || []).map(cloneItem);
    for (const op of (pendingOps || [])) {
      if (op.sessionId !== sessionId) continue;
      if (op.op === 'clear_session_items') {
        result = [];
      } else if (op.op === 'delete_item') {
        result = result.filter(it => it.id !== op.itemId);
      } else if (op.op === 'upsert_item' && op.item) {
        const clean = cloneItem(op.item);
        const idx = result.findIndex(it => it.id === clean.id);
        if (idx !== -1) result[idx] = clean;
        else result.unshift(clean);
      }
    }
    return result;
  }

  function mergeSessionsWithPending(cloudSessions, store) {
    const map = new Map();
    for (const s of (cloudSessions || [])) {
      map.set(s.id, {
        id: s.id,
        title: s.title || 'Stock Opname',
        created_at: s.created_at || new Date().toISOString(),
        updated_at: s.updated_at || s.created_at || new Date().toISOString()
      });
    }
    for (const op of (store?.pendingOps || [])) {
      if (op.op === 'upsert_session' && op.sessionId) {
        const existing = map.get(op.sessionId);
        map.set(op.sessionId, {
          id: op.sessionId,
          title: op.title || existing?.title || 'Stock Opname',
          created_at: op.createdAt || existing?.created_at || new Date().toISOString(),
          updated_at: op.updatedAt || new Date().toISOString()
        });
      }
    }
    return Array.from(map.values()).sort((a, b) =>
      String(b.updated_at || '').localeCompare(String(a.updated_at || ''))
    );
  }

  function enqueueSessionUpsert(sessionId, title, createdAt, updatedAt) {
    if (!currentUser || !userStore || !sessionId) return;
    enqueueOp(userStore, {
      op: 'upsert_session',
      sessionId,
      title: title || 'Stock Opname',
      createdAt: createdAt || new Date().toISOString(),
      updatedAt: updatedAt || new Date().toISOString()
    });
  }

  function enqueueItemUpsert(item, sessionId = state.sessionId) {
    if (!currentUser || !userStore || !sessionId || !item) return;
    enqueueOp(userStore, {
      op: 'upsert_item',
      sessionId,
      item
    });
  }

  function enqueueItemDelete(itemId, sessionId = state.sessionId) {
    if (!currentUser || !userStore || !sessionId || !itemId) return;
    enqueueOp(userStore, {
      op: 'delete_item',
      sessionId,
      itemId
    });
  }

  function enqueueClearSessionItems(sessionId = state.sessionId) {
    if (!currentUser || !userStore || !sessionId) return;
    enqueueOp(userStore, {
      op: 'clear_session_items',
      sessionId
    });
  }

  // ============================================================
  // SUPABASE CLOUD SYNC & UI STATUS
  // ============================================================
  function formatRelativeTime(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleString('id-ID', {
        day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit'
      });
    } catch {
      return '';
    }
  }

  function updateCloudUI() {
    const badge = document.getElementById('cloudStatusBadge');
    const authDot = document.getElementById('authStatusDot');
    const authLabel = document.getElementById('authNavLabel');
    const formBox = document.getElementById('authFormContainer');
    const profileBox = document.getElementById('authProfileContainer');
    const userEmailEl = document.getElementById('authUserEmail');
    const syncInfoEl = document.getElementById('authSyncInfo');
    const syncErrorBox = document.getElementById('authSyncErrorBox');
    const syncErrorText = document.getElementById('authSyncErrorText');
    const btnSyncNow = document.getElementById('btnSyncNow');
    const btnSyncNowLabel = document.getElementById('btnSyncNowLabel');

    if (!isSupabaseConfigured) {
      if (badge) badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span> Mode Lokal';
      if (authDot) authDot.className = 'w-2 h-2 rounded-full bg-amber-500';
      if (authLabel) authLabel.textContent = 'Mode Lokal';
      if (formBox) formBox.classList.remove('hidden');
      if (profileBox) profileBox.classList.add('hidden');
      return;
    }

    if (currentUser) {
      const pendingCount = userStore?.pendingOps?.length || 0;
      const lastError = userStore?.lastSyncError || null;
      const lastSynced = formatRelativeTime(userStore?.lastSyncedAt);

      if (isSyncing) {
        if (badge) badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-sky-500 animate-pulse"></span> Menyinkronkan...';
        if (authDot) authDot.className = 'w-2 h-2 rounded-full bg-sky-500 animate-pulse';
      } else if (pendingCount > 0) {
        if (badge) badge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span> ${pendingCount} Tersimpan Lokal (Menunggu Sinkron)`;
        if (authDot) authDot.className = 'w-2 h-2 rounded-full bg-amber-500';
      } else {
        if (badge) badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span> Tersinkron ke Cloud';
        if (authDot) authDot.className = 'w-2 h-2 rounded-full bg-emerald-500';
      }

      if (authLabel) authLabel.textContent = (currentUser.email || '').split('@')[0] || 'Akun';
      if (formBox) formBox.classList.add('hidden');
      if (profileBox) profileBox.classList.remove('hidden');
      if (userEmailEl) userEmailEl.textContent = currentUser.email || '-';

      if (syncInfoEl) {
        if (isSyncing) {
          syncInfoEl.textContent = 'Sedang menyinkronkan data ke Supabase...';
        } else if (pendingCount > 0) {
          syncInfoEl.textContent = `${pendingCount} perubahan tersimpan aman di memori akun ini${lastSynced ? ` · Sinkron terakhir: ${lastSynced}` : ''}`;
        } else if (lastSynced) {
          syncInfoEl.textContent = `Semua data tersinkron · Terakhir: ${lastSynced}`;
        } else {
          syncInfoEl.textContent = 'Memori akun siap digunakan.';
        }
      }

      if (syncErrorBox && syncErrorText) {
        if (pendingCount > 0 && lastError) {
          syncErrorText.textContent = lastError;
          syncErrorBox.classList.remove('hidden');
        } else if (pendingCount > 0 && !navigator.onLine) {
          syncErrorText.textContent = 'Perangkat sedang offline. Perubahan akan dikirim otomatis saat koneksi kembali.';
          syncErrorBox.classList.remove('hidden');
        } else {
          syncErrorBox.classList.add('hidden');
        }
      }

      if (btnSyncNow && btnSyncNowLabel) {
        btnSyncNow.disabled = isSyncing;
        btnSyncNowLabel.textContent = isSyncing ? 'Menyinkronkan...' : 'Sinkronkan Sekarang';
      }
    } else {
      if (badge) badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-sky-500"></span> Belum Masuk';
      if (authDot) authDot.className = 'w-2 h-2 rounded-full bg-sky-500';
      if (authLabel) authLabel.textContent = 'Masuk';
      if (formBox) formBox.classList.remove('hidden');
      if (profileBox) profileBox.classList.add('hidden');
    }
  }

  function normalizeKeterangan(rawNote, physicalQty) {
    if (rawNote === 'Habis' || rawNote === 'Masih Ada') return rawNote;
    if (physicalQty !== null && physicalQty !== '' && Number(physicalQty) === 0) return 'Habis';
    return 'Masih Ada';
  }

  function mapDbItemToLocal(row) {
    const phys = row.physical_qty === null || row.physical_qty === undefined ? null : Number(row.physical_qty);
    const dateFromLoc = row.location && /^\d{4}-\d{2}-\d{2}$/.test(row.location) ? row.location : null;
    return {
      id: row.id,
      name: row.name,
      systemQty: Number(row.system_qty || 0),
      physicalQty: Number.isNaN(phys) ? null : phys,
      itemDate: row.item_date || dateFromLoc || (row.created_at ? String(row.created_at).slice(0, 10) : todayIso()),
      note: normalizeKeterangan(row.note, phys),
      updatedAt: row.updated_at || row.created_at || new Date().toISOString()
    };
  }

  function mapLocalItemToDb(item, sessionId, userId) {
    const clean = cloneItem(item);
    const dateStr = clean.itemDate || todayIso();
    return {
      id: clean.id,
      session_id: sessionId,
      user_id: userId,
      sku: clean.id.slice(0, 8).toUpperCase(),
      name: clean.name,
      category: 'Umum',
      location: dateStr,
      system_qty: Math.round(Number(clean.systemQty || 0)),
      physical_qty: clean.physicalQty === null || clean.physicalQty === '' ? null : Math.round(Number(clean.physicalQty)),
      price: 0,
      note: normalizeKeterangan(clean.note, clean.physicalQty),
      item_date: dateStr,
      monthly: [],
      updated_at: clean.updatedAt || new Date().toISOString()
    };
  }

  function stripMissingColumns(rows) {
    if (missingItemColumns.size === 0) return rows;
    return rows.map(row => {
      const copy = { ...row };
      for (const col of missingItemColumns) {
        delete copy[col];
      }
      return copy;
    });
  }

  function extractMissingColumnName(error) {
    const msg = `${error?.message || ''} ${error?.details || ''}`;
    const m1 = msg.match(/Could not find the '([^']+)' column/i);
    if (m1) return m1[1];
    const m2 = msg.match(/column ["']?([a-zA-Z0-9_]+)["']? of relation/i);
    if (m2) return m2[1];
    if (/item_date/i.test(msg) && /schema cache|PGRST204/i.test(`${msg} ${error?.code || ''}`)) {
      return 'item_date';
    }
    return null;
  }

  function isForeignKeyError(error) {
    return error?.code === '23503' || /foreign key|23503|opname_items_session_id_fkey/i.test(error?.message || '');
  }

  function isAuthExpiredError(error) {
    return error?.status === 401 || error?.code === 'PGRST301' || /jwt expired|invalid jwt/i.test(error?.message || '');
  }

  function formatSyncError(error) {
    if (!error) return null;
    const code = error.code ? `[${error.code}] ` : '';
    const msg = error.message || String(error);
    if (/row-level security|42501/i.test(`${code}${msg}`)) {
      return `${code}Izin database ditolak (RLS). Pastikan supabase-schema.sql sudah dijalankan di Supabase SQL Editor.`;
    }
    if (/relation .* does not exist|42P01|PGRST205/i.test(`${code}${msg}`)) {
      return `${code}Tabel Supabase belum dibuat. Jalankan supabase-schema.sql di Supabase SQL Editor.`;
    }
    if (/failed to fetch|networkerror|load failed/i.test(msg)) {
      return 'Tidak dapat menghubungi Supabase (cek koneksi internet).';
    }
    return `${code}${msg}`;
  }

  async function upsertSessionRecord(sessionObj) {
    if (!sb || !currentUser || !sessionObj?.id) return { error: null };
    const payload = {
      id: sessionObj.id,
      user_id: currentUser.id,
      title: sessionObj.title || 'Stock Opname',
      updated_at: sessionObj.updatedAt || new Date().toISOString()
    };

    let { error } = await sb.from('opname_sessions').upsert(payload, { onConflict: 'id' });
    if (error && isAuthExpiredError(error)) {
      const { error: refErr } = await sb.auth.refreshSession();
      if (!refErr) {
        ({ error } = await sb.from('opname_sessions').upsert(payload, { onConflict: 'id' }));
      }
    }
    return { error };
  }

  async function upsertItemsSafe(rows) {
    if (!sb || !currentUser || !rows || rows.length === 0) return { error: null };

    let refreshedAuth = false;
    let ensuredSessions = false;

    for (let attempt = 0; attempt < 5; attempt++) {
      const cleanRows = stripMissingColumns(rows);
      const { error } = await sb.from('opname_items').upsert(cleanRows, { onConflict: 'id' });
      if (!error) return { error: null };

      if (isAuthExpiredError(error) && !refreshedAuth) {
        refreshedAuth = true;
        const { error: refErr } = await sb.auth.refreshSession();
        if (!refErr) continue;
      }

      const missingCol = extractMissingColumnName(error);
      if (missingCol && missingCol !== 'id' && missingCol !== 'session_id' && missingCol !== 'user_id' && !missingItemColumns.has(missingCol)) {
        missingItemColumns.add(missingCol);
        continue;
      }

      if (isForeignKeyError(error) && !ensuredSessions) {
        ensuredSessions = true;
        const uniqueSessionIds = [...new Set(rows.map(r => r.session_id).filter(Boolean))];
        for (const sid of uniqueSessionIds) {
          const cached = userStore?.sessions?.[sid];
          const fromList = sessionsList.find(s => s.id === sid);
          const { error: sessErr } = await upsertSessionRecord({
            id: sid,
            title: cached?.title || fromList?.title || state.sessionTitle || 'Stock Opname',
            updatedAt: new Date().toISOString()
          });
          if (sessErr) return { error: sessErr };
        }
        continue;
      }

      return { error };
    }

    return { error: new Error('Gagal menyinkronkan item setelah beberapa percobaan.') };
  }

  function scheduleFlushPendingOps(delayMs = 150) {
    if (!sb || !currentUser || !userStore) return;
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushPendingOps();
    }, delayMs);
  }

  function scheduleRetryFlush() {
    if (!sb || !currentUser || !userStore || !userStore.pendingOps?.length) return;
    if (!navigator.onLine) return;
    const delays = [5000, 15000, 30000, 60000];
    const delay = delays[Math.min(retryAttempt, delays.length - 1)];
    retryAttempt++;
    scheduleFlushPendingOps(delay);
  }

  async function flushPendingOps({ silent = false, showSuccessToast = false } = {}) {
    if (!sb || !currentUser || !userStore) return { ok: true, remaining: 0, error: null };
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }

    // If a flush is already running, wait for it, then re-check if new ops queued mid-flight
    if (flushPromise) {
      await flushPromise;
      if (!userStore || !userStore.pendingOps?.length) {
        return { ok: true, remaining: 0, error: null };
      }
    }

    const activeStore = userStore;
    const activeUserId = currentUser.id;
    if (!activeStore.pendingOps || activeStore.pendingOps.length === 0) {
      activeStore.lastSyncError = null;
      saveUserStore(activeStore);
      updateCloudUI();
      return { ok: true, remaining: 0, error: null };
    }

    if (!navigator.onLine) {
      updateCloudUI();
      return { ok: false, remaining: activeStore.pendingOps.length, error: 'Offline' };
    }

    isSyncing = true;
    updateCloudUI();

    flushPromise = (async () => {
      let lastError = null;
      const completedIds = new Set();
      const failedSessionIds = new Set();

      try {
        // Snapshot in FIFO order
        const snapshot = [...activeStore.pendingOps];

        // 1) Process session upserts FIRST so FK constraints always pass
        const sessionOps = snapshot.filter(o => o.op === 'upsert_session');
        for (const op of sessionOps) {
          if (!currentUser || currentUser.id !== activeUserId) break;
          const { error } = await upsertSessionRecord({
            id: op.sessionId,
            title: op.title,
            updatedAt: op.updatedAt
          });
          if (error) {
            console.error('Supabase upsert session error:', error);
            lastError = formatSyncError(error);
            failedSessionIds.add(op.sessionId);
          } else {
            completedIds.add(op.opId);
          }
        }

        // 2) Process clear / delete / item upserts in FIFO order, batching consecutive upserts per session
        const dataOps = snapshot.filter(o => o.op !== 'upsert_session');
        let i = 0;
        const touchedSessions = new Set();

        while (i < dataOps.length) {
          if (!currentUser || currentUser.id !== activeUserId) break;
          const op = dataOps[i];
          if (failedSessionIds.has(op.sessionId)) {
            i++;
            continue;
          }

          if (op.op === 'clear_session_items') {
            const { error } = await sb
              .from('opname_items')
              .delete()
              .eq('session_id', op.sessionId)
              .eq('user_id', activeUserId);
            if (error) {
              console.error('Supabase clear session items error:', error);
              lastError = formatSyncError(error);
              failedSessionIds.add(op.sessionId);
            } else {
              completedIds.add(op.opId);
              touchedSessions.add(op.sessionId);
            }
            i++;
            continue;
          }

          if (op.op === 'delete_item') {
            const { error } = await sb
              .from('opname_items')
              .delete()
              .eq('id', op.itemId)
              .eq('user_id', activeUserId);
            if (error) {
              console.error('Supabase delete item error:', error);
              lastError = formatSyncError(error);
            } else {
              completedIds.add(op.opId);
              touchedSessions.add(op.sessionId);
            }
            i++;
            continue;
          }

          if (op.op === 'upsert_item') {
            const batchOps = [];
            while (
              i < dataOps.length &&
              dataOps[i].op === 'upsert_item' &&
              dataOps[i].sessionId === op.sessionId &&
              !failedSessionIds.has(dataOps[i].sessionId)
            ) {
              batchOps.push(dataOps[i]);
              i++;
            }
            const rows = batchOps.map(b => mapLocalItemToDb(b.item, b.sessionId, activeUserId));
            const { error } = await upsertItemsSafe(rows);
            if (error) {
              console.error('Supabase upsert item batch error:', error);
              lastError = formatSyncError(error);
              failedSessionIds.add(op.sessionId);
            } else {
              batchOps.forEach(b => completedIds.add(b.opId));
              touchedSessions.add(op.sessionId);
            }
            continue;
          }

          i++;
        }

        // Update session timestamps for sessions that changed successfully
        for (const sid of touchedSessions) {
          if (!currentUser || currentUser.id !== activeUserId) break;
          await sb
            .from('opname_sessions')
            .update({ updated_at: new Date().toISOString() })
            .eq('id', sid)
            .eq('user_id', activeUserId);
        }

        if (activeStore && activeStore.userId === activeUserId) {
          removeCompletedOpIds(activeStore, completedIds);
          if (completedIds.size > 0 && activeStore.pendingOps.length === 0) {
            activeStore.lastSyncedAt = new Date().toISOString();
            activeStore.lastSyncError = null;
            retryAttempt = 0;
            if (showSuccessToast) showToast('Semua data berhasil disinkronkan ke cloud.', 'success');
          } else if (lastError) {
            activeStore.lastSyncError = lastError;
            if (!silent) showToast(lastError, 'warn');
            scheduleRetryFlush();
          } else if (activeStore.pendingOps.length === 0) {
            activeStore.lastSyncedAt = new Date().toISOString();
            activeStore.lastSyncError = null;
            retryAttempt = 0;
          }
          saveUserStore(activeStore);
        }
      } catch (err) {
        console.error('Flush queue exception:', err);
        lastError = formatSyncError(err);
        if (activeStore && activeStore.userId === activeUserId) {
          activeStore.lastSyncError = lastError;
          saveUserStore(activeStore);
        }
        scheduleRetryFlush();
      } finally {
        isSyncing = false;
        flushPromise = null;
        updateCloudUI();
      }

      const remaining = activeStore?.pendingOps?.length || 0;
      return { ok: remaining === 0 && !lastError, remaining, error: lastError };
    })();

    return flushPromise;
  }

  function renderSessionSelect() {
    const sel = document.getElementById('sessionSelect');
    if (!sel) return;
    if (!currentUser || sessionsList.length === 0) {
      sel.classList.add('hidden');
      return;
    }
    sel.classList.remove('hidden');
    sel.innerHTML = sessionsList.map(s =>
      `<option value="${escapeHtml(s.id)}" ${s.id === state.sessionId ? 'selected' : ''}>${escapeHtml(s.title)}</option>`
    ).join('');
  }

  function maybeOfferLegacyMigration() {
    if (!currentUser || !userStore || userStore.legacyMigrated) return;
    const legacy = loadLegacyState();
    if (!legacy || !legacy.items.length || isUntouchedSampleItems(legacy.items)) {
      userStore.legacyMigrated = true;
      saveUserStore(userStore);
      return;
    }

    // Check if legacy items aren't already in the current session
    const existingIds = new Set(state.items.map(i => i.id));
    const missingItems = legacy.items.filter(i => !existingIds.has(i.id));
    if (missingItems.length === 0) {
      userStore.legacyMigrated = true;
      saveUserStore(userStore);
      return;
    }

    openConfirm(
      'Pulihkan Data Lokal Sebelumnya?',
      `Ditemukan ${missingItems.length} barang tersimpan lokal dari sesi sebelumnya di browser ini. Gabungkan ke akun ${currentUser.email}?`,
      () => {
        if (!currentUser || !userStore) return;
        const merged = [...missingItems.map(cloneItem), ...state.items];
        state.items = merged;
        if (isUntouchedSampleItems(state.items.slice(missingItems.length))) {
          state.items = missingItems.map(cloneItem);
        }
        userStore.legacyMigrated = true;
        saveActiveStateToStore();
        enqueueSessionUpsert(state.sessionId, state.sessionTitle, state.createdAt, state.updatedAt);
        state.items.forEach(it => enqueueItemUpsert(it, state.sessionId));
        renderAll();
        updateCloudUI();
        scheduleFlushPendingOps(50);
        showToast(`${missingItems.length} barang berhasil digabungkan ke akun.`, 'success');
      },
      () => {
        if (!userStore) return;
        userStore.legacyMigrated = true;
        saveUserStore(userStore);
      }
    );
  }

  function applyCachedSessionToState(sessionId) {
    if (!userStore || !sessionId) return false;
    const cached = userStore.sessions?.[sessionId];
    if (!cached) return false;
    state = {
      sessionId: cached.id,
      sessionTitle: cached.title || 'Stock Opname',
      createdAt: cached.createdAt || new Date().toISOString(),
      updatedAt: cached.updatedAt || cached.createdAt || new Date().toISOString(),
      items: applyPendingOpsToItems(cached.items || [], cached.id, userStore.pendingOps)
    };
    userStore.activeSessionId = cached.id;
    saveUserStore(userStore);
    return true;
  }

  async function selectCloudSession(sessionId, { preferCloud = true } = {}) {
    if (!currentUser || !userStore || !sessionId) return;
    const sessMeta = sessionsList.find(s => s.id === sessionId);
    const cached = userStore.sessions?.[sessionId];

    // Show cached session immediately so UI never flashes blank/sample data
    if (cached) {
      applyCachedSessionToState(sessionId);
      renderSessionSelect();
      renderAll();
    } else if (sessMeta) {
      state = {
        sessionId: sessMeta.id,
        sessionTitle: sessMeta.title || 'Stock Opname',
        createdAt: sessMeta.created_at || new Date().toISOString(),
        updatedAt: sessMeta.updated_at || sessMeta.created_at || new Date().toISOString(),
        items: applyPendingOpsToItems([], sessMeta.id, userStore.pendingOps)
      };
      userStore.activeSessionId = sessMeta.id;
      saveUserStore(userStore);
      renderSessionSelect();
      renderAll();
    }

    if (!preferCloud || !sb || !isValidUuid(sessionId)) return;

    const { data: items, error } = await sb
      .from('opname_items')
      .select('*')
      .eq('session_id', sessionId)
      .eq('user_id', currentUser.id)
      .order('created_at', { ascending: false });

    if (error) {
      console.error('Supabase load items error:', error);
      userStore.lastSyncError = formatSyncError(error);
      saveUserStore(userStore);
      updateCloudUI();
      if (!cached) showToast('Gagal memuat daftar barang dari cloud. Menampilkan cache lokal.', 'warn');
      return;
    }

    // Ignore stale response if user switched session or logged out mid-request
    if (!currentUser || !userStore || userStore.activeSessionId !== sessionId) return;

    const cloudItems = (items || []).map(mapDbItemToLocal);
    const mergedItems = applyPendingOpsToItems(cloudItems, sessionId, userStore.pendingOps);
    const pendingTitleOp = (userStore.pendingOps || []).find(
      o => o.op === 'upsert_session' && o.sessionId === sessionId
    );
    const title = pendingTitleOp?.title || sessMeta?.title || cached?.title || 'Stock Opname';
    const createdAt = sessMeta?.created_at || cached?.createdAt || new Date().toISOString();
    const updatedAt = pendingTitleOp?.updatedAt || sessMeta?.updated_at || cached?.updatedAt || createdAt;

    state = {
      sessionId,
      sessionTitle: title,
      createdAt,
      updatedAt,
      items: mergedItems
    };

    userStore.sessions[sessionId] = {
      id: sessionId,
      title,
      createdAt,
      updatedAt,
      items: mergedItems.map(cloneItem)
    };
    if ((userStore.pendingOps || []).length === 0) {
      userStore.lastSyncedAt = new Date().toISOString();
      userStore.lastSyncError = null;
    }
    saveUserStore(userStore);

    renderSessionSelect();
    renderAll();
    updateCloudUI();
  }

  async function loadCloudSessions() {
    if (!sb || !currentUser) return;
    const activeUserId = currentUser.id;
    userStore = loadUserStore(activeUserId, currentUser.email);

    // Hydrate immediately from per-user cache so user sees their own data right away
    const cachedSessions = Object.values(userStore.sessions || {}).map(s => ({
      id: s.id,
      title: s.title,
      created_at: s.createdAt,
      updated_at: s.updatedAt
    }));
    if (cachedSessions.length > 0) {
      sessionsList = cachedSessions.sort((a, b) =>
        String(b.updated_at || '').localeCompare(String(a.updated_at || ''))
      );
      const targetId = userStore.sessions[userStore.activeSessionId]
        ? userStore.activeSessionId
        : sessionsList[0].id;
      applyCachedSessionToState(targetId);
      renderSessionSelect();
      renderAll();
    }
    updateCloudUI();

    // Flush any unsynced changes from BEFORE logout BEFORE pulling from Supabase
    if (userStore.pendingOps.length > 0) {
      await flushPendingOps({ silent: true });
    }

    if (!currentUser || currentUser.id !== activeUserId) return;

    const { data: sessions, error } = await sb
      .from('opname_sessions')
      .select('*')
      .eq('user_id', activeUserId)
      .order('updated_at', { ascending: false });

    if (!currentUser || currentUser.id !== activeUserId) return;

    if (error) {
      console.error('Supabase load sessions error:', error);
      userStore.lastSyncError = formatSyncError(error);
      saveUserStore(userStore);
      updateCloudUI();

      // Fall back to per-user cache (never reset!)
      if (cachedSessions.length === 0) {
        const fresh = defaultState();
        state = fresh;
        saveActiveStateToStore();
        sessionsList = [{ id: fresh.sessionId, title: fresh.sessionTitle, created_at: fresh.createdAt, updated_at: fresh.updatedAt }];
        enqueueSessionUpsert(fresh.sessionId, fresh.sessionTitle, fresh.createdAt, fresh.updatedAt);
        fresh.items.forEach(it => enqueueItemUpsert(it, fresh.sessionId));
        renderSessionSelect();
        renderAll();
      }
      showToast('Koneksi cloud bermasalah. Menampilkan data akun dari memori lokal.', 'warn');
      maybeOfferLegacyMigration();
      return;
    }

    const cloudSessions = sessions || [];

    if (cloudSessions.length === 0) {
      // IMPORTANT: Never wipe/reset if this email/account already has cached sessions locally!
      const localList = Object.values(userStore.sessions || {});
      if (localList.length > 0) {
        localList.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
        sessionsList = localList.map(s => ({
          id: s.id,
          title: s.title,
          created_at: s.createdAt,
          updated_at: s.updatedAt
        }));
        // Re-enqueue local sessions & items so they upload to Supabase reliably
        for (const s of localList) {
          enqueueSessionUpsert(s.id, s.title, s.createdAt, s.updatedAt);
          for (const it of (s.items || [])) {
            enqueueItemUpsert(it, s.id);
          }
        }
        const targetId = userStore.sessions[userStore.activeSessionId]
          ? userStore.activeSessionId
          : sessionsList[0].id;
        applyCachedSessionToState(targetId);
        renderSessionSelect();
        renderAll();
        updateCloudUI();
        await flushPendingOps({ silent: true });
        maybeOfferLegacyMigration();
        return;
      }

      // Truly brand-new user with zero cloud AND zero local account history
      const starterState = defaultState();
      state = starterState;
      sessionsList = [{
        id: starterState.sessionId,
        title: starterState.sessionTitle,
        created_at: starterState.createdAt,
        updated_at: starterState.updatedAt
      }];
      saveActiveStateToStore();
      enqueueSessionUpsert(starterState.sessionId, starterState.sessionTitle, starterState.createdAt, starterState.updatedAt);
      starterState.items.forEach(it => enqueueItemUpsert(it, starterState.sessionId));
      renderSessionSelect();
      renderAll();
      updateCloudUI();
      await flushPendingOps({ silent: true });
      maybeOfferLegacyMigration();
      return;
    }

    // Cloud has sessions — merge safely with any pending local-only sessions
    sessionsList = mergeSessionsWithPending(cloudSessions, userStore);

    // Keep last active session when user logs back in
    const preferredSessionId = sessionsList.some(s => s.id === userStore.activeSessionId)
      ? userStore.activeSessionId
      : sessionsList[0].id;

    await selectCloudSession(preferredSessionId, { preferCloud: true });

    // If there are still pending ops (e.g., transient error), retry softly
    if (userStore.pendingOps.length > 0) {
      scheduleRetryFlush();
    }
    maybeOfferLegacyMigration();
  }

  async function activateUserWorkspace(user, { forceReload = false } = {}) {
    if (!user || !user.id) return;
    if (!forceReload && loadedUserId === user.id && activeLoadPromise === null) {
      return;
    }
    if (activeLoadPromise && loadedUserId === user.id) {
      return activeLoadPromise;
    }

    currentUser = user;
    loadedUserId = user.id;
    userStore = loadUserStore(user.id, user.email);
    setWorkspaceVisible(true);
    authModal.classList.add('hidden');
    updateCloudUI();

    activeLoadPromise = loadCloudSessions().finally(() => {
      activeLoadPromise = null;
      updateCloudUI();
    });
    return activeLoadPromise;
  }

  function syncSessionTitleToCloud() {
    if (!currentUser || !userStore || !state.sessionId) return;
    enqueueSessionUpsert(state.sessionId, state.sessionTitle, state.createdAt, state.updatedAt);
    updateCloudUI();
    renderSessionSelect();
    scheduleFlushPendingOps(250);
  }

  function syncItemUpsert(item) {
    if (!currentUser || !userStore || !state.sessionId) return;
    enqueueItemUpsert(item, state.sessionId);
    updateCloudUI();
    scheduleFlushPendingOps(250);
  }

  function syncItemDelete(itemId) {
    if (!currentUser || !userStore || !state.sessionId) return;
    enqueueItemDelete(itemId, state.sessionId);
    updateCloudUI();
    scheduleFlushPendingOps(150);
  }

  // ============================================================
  // UI HELPERS
  // ============================================================
  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(message, type = 'info') {
    const container = document.getElementById('toastContainer');
    const colors = {
      info: 'bg-yale_blue text-white',
      success: 'bg-emerald-600 text-white',
      warn: 'bg-amber-600 text-white',
      error: 'bg-rose-600 text-white'
    };
    const el = document.createElement('div');
    el.className = `toast-anim px-4 py-2.5 rounded-2xl shadow-xl text-sm font-medium ${colors[type] || colors.info}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 2800);
  }

  function openConfirm(title, message, onOk, onCancel = null) {
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmMessage').textContent = message;
    confirmCallback = onOk;
    confirmCancelCallback = onCancel;
    document.getElementById('confirmModal').classList.remove('hidden');
  }

  function closeConfirm() {
    confirmCallback = null;
    confirmCancelCallback = null;
    document.getElementById('confirmModal').classList.add('hidden');
  }

  function renderKpi() {
    const total = state.items.length;
    let counted = 0, available = 0, empty = 0;

    for (const item of state.items) {
      if (item.physicalQty !== null && item.physicalQty !== '' && !Number.isNaN(Number(item.physicalQty))) {
        counted++;
      }
      if (item.note === 'Habis') empty++;
      else available++;
    }

    const pct = total === 0 ? 0 : Math.round((counted / total) * 100);
    document.getElementById('kpiTotalSku').textContent = total;
    document.getElementById('kpiCounted').textContent = counted;
    document.getElementById('progressLabel').textContent = `${pct}% selesai`;
    document.getElementById('kpiAvailable').textContent = available;
    document.getElementById('kpiEmpty').textContent = empty;

    document.getElementById('sessionTitleInput').value = state.sessionTitle || 'Stock Opname';
    const d = new Date(state.createdAt || Date.now());
    document.getElementById('sessionDateText').textContent = d.toLocaleDateString('id-ID', {
      day: '2-digit', month: 'short', year: 'numeric'
    });
  }

  function filteredItems() {
    const q = filters.search.trim().toLowerCase();
    return state.items.filter(item => {
      const ket = normalizeKeterangan(item.note, item.physicalQty).toUpperCase();
      if (filters.status !== 'ALL' && ket !== filters.status) return false;
      if (!q) return true;
      return String(item.name).toLowerCase().includes(q);
    });
  }

  function renderList() {
    const items = filteredItems();
    const tbody = document.getElementById('tableBody');
    const emptyDesktop = document.getElementById('emptyStateDesktop');
    const mobileCards = document.getElementById('mobileCards');

    if (items.length === 0) {
      tbody.innerHTML = '';
      emptyDesktop.classList.remove('hidden');
      mobileCards.innerHTML = `
        <div class="bento-card p-8 text-center space-y-1">
          <p class="font-display font-bold">Belum ada barang di daftar ini</p>
          <p class="text-xs text-graphite-700 dark:text-alabaster_grey-400">Klik tombol <strong>+ Tambah Barang</strong> di atas untuk mulai.</p>
        </div>`;
      return;
    }

    emptyDesktop.classList.add('hidden');

    tbody.innerHTML = items.map(item => {
      const physDisplay = item.physicalQty === null || item.physicalQty === '' ? '' : Number(item.physicalQty);
      const ket = normalizeKeterangan(item.note, item.physicalQty);
      const ketBadgeCls = ket === 'Habis'
        ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
        : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800';

      return `
        <tr class="hover:bg-alabaster_grey-900/70 dark:hover:bg-white/5 transition">
          <td class="py-3.5 px-5 font-semibold">${escapeHtml(item.name)}</td>
          <td class="py-3.5 px-4 text-center font-semibold">${Number(item.systemQty)}</td>
          <td class="py-3.5 px-4">
            <div class="flex items-center justify-center gap-1.5">
              <button type="button" data-step="${escapeHtml(item.id)}" data-delta="-1" class="w-8 h-8 rounded-xl border border-alabaster_grey-700 dark:border-white/15 hover:bg-alabaster_grey-800 dark:hover:bg-white/10 flex items-center justify-center no-print"><span class="material-symbols-rounded text-[16px]">remove</span></button>
              <input type="number" min="0" data-phys-input="${escapeHtml(item.id)}" value="${physDisplay}" placeholder="—" class="w-16 text-center py-1.5 rounded-xl border border-alabaster_grey-700 dark:border-white/20 bg-transparent focus:border-stormy_teal focus:outline-none text-sm font-bold" />
              <button type="button" data-step="${escapeHtml(item.id)}" data-delta="1" class="w-8 h-8 rounded-xl border border-alabaster_grey-700 dark:border-white/15 hover:bg-alabaster_grey-800 dark:hover:bg-white/10 flex items-center justify-center no-print"><span class="material-symbols-rounded text-[16px]">add</span></button>
            </div>
          </td>
          <td class="py-3.5 px-4 text-center">
            <input type="date" data-date-input="${escapeHtml(item.id)}" value="${escapeHtml(item.itemDate || todayIso())}"
              class="px-2.5 py-1.5 rounded-xl border border-alabaster_grey-700 dark:border-white/15 bg-transparent text-xs font-medium focus:border-stormy_teal focus:outline-none" />
          </td>
          <td class="py-3.5 px-4 text-center">
            <select data-ket-select="${escapeHtml(item.id)}"
              class="px-3 py-1.5 rounded-full text-xs font-semibold border cursor-pointer focus:outline-none ${ketBadgeCls}">
              <option value="Masih Ada" ${ket === 'Masih Ada' ? 'selected' : ''}>Masih Ada</option>
              <option value="Habis" ${ket === 'Habis' ? 'selected' : ''}>Habis</option>
            </select>
          </td>
          <td class="py-3.5 px-5 text-right whitespace-nowrap no-print">
            <button type="button" data-edit="${escapeHtml(item.id)}" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs font-semibold hover:bg-alabaster_grey-800 dark:hover:bg-white/10 mr-1"><span class="material-symbols-rounded text-[15px]">edit</span>Edit</button>
            <button type="button" data-del="${escapeHtml(item.id)}" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"><span class="material-symbols-rounded text-[15px]">delete</span>Hapus</button>
          </td>
        </tr>`;
    }).join('');

    mobileCards.innerHTML = items.map(item => {
      const physDisplay = item.physicalQty === null || item.physicalQty === '' ? '' : Number(item.physicalQty);
      const ket = normalizeKeterangan(item.note, item.physicalQty);
      const ketBadgeCls = ket === 'Habis'
        ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
        : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800';

      return `
        <div class="bento-card p-4 space-y-3">
          <div class="flex items-start justify-between gap-2">
            <div class="font-bold text-base">${escapeHtml(item.name)}</div>
            <select data-ket-select="${escapeHtml(item.id)}" class="px-3 py-1 rounded-full text-xs font-semibold border ${ketBadgeCls}">
              <option value="Masih Ada" ${ket === 'Masih Ada' ? 'selected' : ''}>Masih Ada</option>
              <option value="Habis" ${ket === 'Habis' ? 'selected' : ''}>Habis</option>
            </select>
          </div>

          <div class="grid grid-cols-2 gap-2 bg-alabaster_grey-900 dark:bg-white/5 rounded-2xl p-3 text-xs">
            <div>
              <div class="text-graphite-600 dark:text-alabaster_grey-400">Qty Awal (Pembelian)</div>
              <div class="font-bold text-base mt-0.5">${Number(item.systemQty)}</div>
            </div>
            <div>
              <div class="text-graphite-600 dark:text-alabaster_grey-400">Tanggal</div>
              <input type="date" data-date-input="${escapeHtml(item.id)}" value="${escapeHtml(item.itemDate || todayIso())}"
                class="mt-0.5 bg-transparent font-semibold text-xs focus:outline-none" />
            </div>
          </div>

          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5">
              <button type="button" data-step="${escapeHtml(item.id)}" data-delta="-1" class="w-9 h-9 rounded-xl border border-alabaster_grey-700 dark:border-white/15 flex items-center justify-center"><span class="material-symbols-rounded text-[16px]">remove</span></button>
              <input type="number" min="0" data-phys-input="${escapeHtml(item.id)}" value="${physDisplay}" placeholder="Qty SO" class="w-20 h-9 text-center rounded-xl border border-alabaster_grey-700 dark:border-white/20 bg-transparent font-bold text-sm" />
              <button type="button" data-step="${escapeHtml(item.id)}" data-delta="1" class="w-9 h-9 rounded-xl border border-alabaster_grey-700 dark:border-white/15 flex items-center justify-center"><span class="material-symbols-rounded text-[16px]">add</span></button>
            </div>
            <div class="flex items-center gap-1">
              <button type="button" data-edit="${escapeHtml(item.id)}" class="inline-flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-semibold bg-alabaster_grey-800 dark:bg-white/10"><span class="material-symbols-rounded text-[15px]">edit</span>Edit</button>
              <button type="button" data-del="${escapeHtml(item.id)}" class="inline-flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-semibold bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400"><span class="material-symbols-rounded text-[15px]">delete</span>Hapus</button>
            </div>
          </div>
        </div>`;
    }).join('');
  }

  function renderAll() {
    renderKpi();
    renderList();
  }

  function updateQtyAkhir(id, value) {
    const item = state.items.find(i => i.id === id);
    if (!item) return;
    if (value === '' || value === null || value === undefined) {
      item.physicalQty = null;
    } else {
      const parsed = Math.max(0, Math.floor(Number(value)));
      item.physicalQty = Number.isNaN(parsed) ? null : parsed;
      item.note = item.physicalQty === 0 ? 'Habis' : 'Masih Ada';
    }
    item.updatedAt = new Date().toISOString();
    saveLocalState();
    syncItemUpsert(item);
    renderAll();
  }

  // ============================================================
  // ITEM MODAL (5 KOLOM)
  // ============================================================
  function openItemModal(item = null) {
    document.getElementById('itemModalTitle').textContent = item ? 'Edit Barang' : 'Tambah Barang';
    document.getElementById('editItemId').value = item ? item.id : '';
    document.getElementById('inputName').value = item ? item.name : '';
    document.getElementById('inputQtyAwal').value = item ? item.systemQty : 0;
    document.getElementById('inputQtyAkhir').value = item && item.physicalQty !== null ? item.physicalQty : '';
    document.getElementById('inputTanggal').value = item ? (item.itemDate || todayIso()) : todayIso();
    document.getElementById('inputKeterangan').value = item ? normalizeKeterangan(item.note, item.physicalQty) : 'Masih Ada';
    document.getElementById('itemModal').classList.remove('hidden');
    document.getElementById('inputName').focus();
  }

  function closeItemModal() {
    document.getElementById('itemModal').classList.add('hidden');
  }

  document.getElementById('inputQtyAkhir').addEventListener('input', (e) => {
    const val = e.target.value;
    if (val !== '') {
      document.getElementById('inputKeterangan').value = Number(val) === 0 ? 'Habis' : 'Masih Ada';
    }
  });

  // ============================================================
  // CSV EXPORT / IMPORT (5 KOLOM)
  // ============================================================
  function exportCsv() {
    const headers = ['Nama Barang', 'Qty Awal (Pembelian)', 'Qty Akhir (Stok saat di SO)', 'Tanggal', 'Keterangan'];
    const rows = state.items.map(item => [
      item.name,
      item.systemQty,
      item.physicalQty ?? '',
      item.itemDate || todayIso(),
      normalizeKeterangan(item.note, item.physicalQty)
    ].map(v => `"${String(v).replace(/"/g, '""')}"`).join(','));

    const csv = '\uFEFF' + [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `stock-opname-${todayIso()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Laporan CSV berhasil diunduh.', 'success');
  }

  function importCsv(file) {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const lines = String(reader.result).split(/\r?\n/).filter(l => l.trim());
        if (lines.length < 2) return showToast('File CSV kosong.', 'warn');
        const now = new Date().toISOString();
        const imported = [];
        for (let i = 1; i < lines.length; i++) {
          const cols = lines[i].match(/(".*?"|[^",\s]+)(?=\s*,|\s*$)/g) || lines[i].split(',');
          const clean = cols.map(c => c.replace(/^"|"$/g, '').replace(/""/g, '"').trim());
          if (!clean[0]) continue;
          const phys = clean[2] === '' || clean[2] === undefined ? null : Math.max(0, Number(clean[2]));
          imported.push({
            id: cryptoId(),
            name: clean[0],
            systemQty: Math.max(0, Number(clean[1] || 0)),
            physicalQty: Number.isNaN(phys) ? null : phys,
            itemDate: clean[3] || todayIso(),
            note: normalizeKeterangan(clean[4], phys),
            updatedAt: now
          });
        }
        if (imported.length === 0) return showToast('Tidak ada baris valid untuk diimport.', 'warn');
        state.items = [...imported, ...state.items];
        saveLocalState();
        if (currentUser && userStore && state.sessionId) {
          imported.forEach(it => enqueueItemUpsert(it, state.sessionId));
          updateCloudUI();
          scheduleFlushPendingOps(50);
        }
        renderAll();
        showToast(`${imported.length} barang berhasil diimport.`, 'success');
      } catch (err) {
        console.error(err);
        showToast('Format CSV tidak dapat dibaca.', 'error');
      }
    };
    reader.readAsText(file);
  }

  // ============================================================
  // EVENT LISTENERS
  // ============================================================
  window.addEventListener('scroll', () => {
    const nav = document.getElementById('floatingNav');
    if (window.scrollY > 24) nav.classList.add('scrolled');
    else nav.classList.remove('scrolled');
  }, { passive: true });

  window.addEventListener('online', () => {
    if (currentUser && userStore?.pendingOps?.length) {
      retryAttempt = 0;
      flushPendingOps({ silent: true, showSuccessToast: true });
    }
    updateCloudUI();
  });

  window.addEventListener('offline', () => {
    updateCloudUI();
  });

  window.addEventListener('beforeunload', () => {
    saveActiveStateToStore();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && currentUser && userStore?.pendingOps?.length) {
      flushPendingOps({ silent: true });
    }
  });

  document.getElementById('btnThemeToggle').addEventListener('click', () => {
    const isDark = document.documentElement.classList.toggle('dark');
    localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light');
  });

  document.getElementById('sessionTitleInput').addEventListener('change', (e) => {
    state.sessionTitle = e.target.value.trim() || 'Stock Opname';
    saveLocalState();
    syncSessionTitleToCloud();
  });

  document.getElementById('sessionSelect').addEventListener('change', (e) => {
    saveActiveStateToStore();
    selectCloudSession(e.target.value, { preferCloud: true });
  });

  document.getElementById('searchInput').addEventListener('input', (e) => {
    filters.search = e.target.value;
    renderList();
  });

  document.querySelectorAll('.status-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      filters.status = btn.dataset.status;
      document.querySelectorAll('.status-tab').forEach(b => {
        b.className = 'status-tab px-4 py-2 rounded-full text-xs sm:text-sm font-medium bg-alabaster_grey-800 dark:bg-white/10 text-graphite-600 dark:text-alabaster_grey-400 shrink-0 transition';
      });
      btn.className = 'status-tab px-4 py-2 rounded-full text-xs sm:text-sm font-semibold bg-yale_blue text-white shrink-0 transition';
      renderList();
    });
  });

  document.addEventListener('click', (e) => {
    const stepBtn = e.target.closest('[data-step]');
    if (stepBtn) {
      const id = stepBtn.dataset.step;
      const delta = Number(stepBtn.dataset.delta);
      const item = state.items.find(i => i.id === id);
      if (item) {
        const cur = item.physicalQty === null ? 0 : Number(item.physicalQty);
        updateQtyAkhir(id, Math.max(0, cur + delta));
      }
      return;
    }

    const editBtn = e.target.closest('[data-edit]');
    if (editBtn) {
      const item = state.items.find(i => i.id === editBtn.dataset.edit);
      if (item) openItemModal(item);
      return;
    }

    const delBtn = e.target.closest('[data-del]');
    if (delBtn) {
      const id = delBtn.dataset.del;
      const item = state.items.find(i => i.id === id);
      if (!item) return;
      openConfirm('Hapus Barang', `Hapus "${item.name}" dari daftar?`, () => {
        state.items = state.items.filter(i => i.id !== id);
        saveLocalState();
        syncItemDelete(id);
        renderAll();
        showToast('Barang dihapus.', 'info');
      });
    }
  });

  document.addEventListener('change', (e) => {
    const physInput = e.target.closest('[data-phys-input]');
    if (physInput) {
      updateQtyAkhir(physInput.dataset.physInput, physInput.value);
      return;
    }

    const dateInput = e.target.closest('[data-date-input]');
    if (dateInput) {
      const item = state.items.find(i => i.id === dateInput.dataset.dateInput);
      if (!item) return;
      item.itemDate = dateInput.value || todayIso();
      item.updatedAt = new Date().toISOString();
      saveLocalState();
      syncItemUpsert(item);
      return;
    }

    const ketSelect = e.target.closest('[data-ket-select]');
    if (ketSelect) {
      const item = state.items.find(i => i.id === ketSelect.dataset.ketSelect);
      if (!item) return;
      item.note = ketSelect.value;
      item.updatedAt = new Date().toISOString();
      saveLocalState();
      syncItemUpsert(item);
      renderAll();
    }
  });

  document.getElementById('itemForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('editItemId').value;
    const rawAkhir = document.getElementById('inputQtyAkhir').value;
    const phys = rawAkhir === '' ? null : Math.max(0, Math.floor(Number(rawAkhir)));
    const now = new Date().toISOString();

    const payload = {
      name: document.getElementById('inputName').value.trim(),
      systemQty: Math.max(0, Math.floor(Number(document.getElementById('inputQtyAwal').value || 0))),
      physicalQty: phys,
      itemDate: document.getElementById('inputTanggal').value || todayIso(),
      note: document.getElementById('inputKeterangan').value,
      updatedAt: now
    };

    if (id) {
      const idx = state.items.findIndex(i => i.id === id);
      if (idx !== -1) {
        state.items[idx] = { ...state.items[idx], ...payload };
        saveLocalState();
        syncItemUpsert(state.items[idx]);
      }
      showToast('Barang diperbarui.', 'success');
    } else {
      const newItem = { id: cryptoId(), ...payload };
      state.items.unshift(newItem);
      saveLocalState();
      syncItemUpsert(newItem);
      showToast('Barang ditambahkan.', 'success');
    }
    closeItemModal();
    renderAll();
  });

  document.getElementById('btnOpenAdd').onclick = () => openItemModal();
  document.getElementById('closeItemModal').onclick = closeItemModal;
  document.getElementById('cancelItemModal').onclick = closeItemModal;

  const moreMenu = document.getElementById('moreMenu');
  document.getElementById('btnMoreMenu').onclick = (e) => {
    e.stopPropagation();
    moreMenu.classList.toggle('hidden');
  };
  document.addEventListener('click', () => moreMenu.classList.add('hidden'));

  document.getElementById('menuNewSession').onclick = () => {
    openConfirm('Buat Sesi Baru', 'Mulai sesi stock opname baru?', () => {
      const now = new Date().toISOString();
      const newId = cryptoId();
      const title = currentUser
        ? `Stock Opname ${new Date().toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })}`
        : 'Stock Opname Baru';

      saveActiveStateToStore();
      state = { sessionId: newId, sessionTitle: title, createdAt: now, updatedAt: now, items: [] };
      saveLocalState();

      if (currentUser && userStore) {
        sessionsList.unshift({ id: newId, title, created_at: now, updated_at: now });
        enqueueSessionUpsert(newId, title, now, now);
        renderSessionSelect();
        updateCloudUI();
        scheduleFlushPendingOps(50);
      }

      renderAll();
      showToast('Sesi baru siap digunakan.', 'success');
    });
  };

  document.getElementById('menuExportCsv').onclick = exportCsv;
  document.getElementById('inputImportCsv').onchange = (e) => {
    if (e.target.files?.[0]) importCsv(e.target.files[0]);
    e.target.value = '';
  };
  document.getElementById('menuPrint').onclick = () => window.print();

  document.getElementById('menuResetDemo').onclick = () => {
    openConfirm('Muat Data Contoh', 'Isi daftar dengan data contoh?', () => {
      const demoItems = createSampleItems();
      state.items = demoItems;
      saveLocalState();
      if (currentUser && userStore && state.sessionId) {
        enqueueClearSessionItems(state.sessionId);
        demoItems.forEach(i => enqueueItemUpsert(i, state.sessionId));
        updateCloudUI();
        scheduleFlushPendingOps(50);
      }
      renderAll();
      showToast('Data contoh dimuat.', 'info');
    });
  };

  document.getElementById('menuClearAll').onclick = () => {
    openConfirm('Kosongkan Daftar', 'Hapus semua barang pada sesi ini?', () => {
      state.items = [];
      saveLocalState();
      if (currentUser && userStore && state.sessionId) {
        enqueueClearSessionItems(state.sessionId);
        updateCloudUI();
        scheduleFlushPendingOps(50);
      }
      renderAll();
      showToast('Daftar dikosongkan.', 'warn');
    });
  };

  document.getElementById('confirmCancel').onclick = () => {
    const cancelCb = confirmCancelCallback;
    closeConfirm();
    if (typeof cancelCb === 'function') cancelCb();
  };
  document.getElementById('confirmOk').onclick = () => {
    const okCb = confirmCallback;
    closeConfirm();
    if (typeof okCb === 'function') okCb();
  };

  // ============================================================
  // AUTH MODAL & AUTO-POPUP SAAT PERTAMA BUKA
  // ============================================================
  const authModal = document.getElementById('authModal');
  const tabSignIn = document.getElementById('tabSignIn');
  const tabSignUp = document.getElementById('tabSignUp');
  const authSubmitBtn = document.getElementById('authSubmitBtn');
  const authErrorBox = document.getElementById('authErrorBox');
  const authPendingNotice = document.getElementById('authPendingNotice');
  const authPendingText = document.getElementById('authPendingText');
  let pendingConfirmEmail = '';

  function formatAuthError(msg) {
    const m = String(msg || '');
    if (/invalid login credentials/i.test(m)) {
      return 'Email atau password salah, atau akun belum terdaftar. Jika belum punya akun, klik tab "Buat Akun Baru" di atas.';
    }
    if (/email not confirmed/i.test(m)) {
      return 'Email belum dikonfirmasi. Cek inbox/spam kamu lalu klik link verifikasi.';
    }
    if (/user already registered/i.test(m)) {
      return 'Email ini sudah terdaftar. Silakan klik tab "Masuk" untuk login.';
    }
    if (/password should be at least/i.test(m)) {
      return 'Password minimal harus 6 karakter.';
    }
    if (/rate limit/i.test(m)) {
      return 'Terlalu banyak percobaan. Tunggu beberapa saat lalu coba lagi.';
    }
    return m || 'Autentikasi gagal.';
  }

  function getAuthRedirectUrl() {
    if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
      return window.location.origin + window.location.pathname;
    }
    return undefined;
  }

  function setAuthMode(mode) {
    authMode = mode;
    authErrorBox.classList.add('hidden');
    authPendingNotice.classList.add('hidden');
    if (mode === 'SIGNUP') {
      tabSignUp.className = 'flex-1 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-stormy_teal text-graphite-100 dark:text-white shadow-sm transition';
      tabSignIn.className = 'flex-1 py-2 rounded-xl text-xs font-semibold text-graphite-600 dark:text-alabaster_grey-400 transition';
      authSubmitBtn.textContent = 'Buat Akun Baru';
    } else {
      tabSignIn.className = 'flex-1 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-stormy_teal text-graphite-100 dark:text-white shadow-sm transition';
      tabSignUp.className = 'flex-1 py-2 rounded-xl text-xs font-semibold text-graphite-600 dark:text-alabaster_grey-400 transition';
      authSubmitBtn.textContent = 'Masuk ke Akun';
    }
  }

  function openAuthModal() {
    updateCloudUI();
    authModal.classList.remove('hidden');
  }

  document.getElementById('btnAuthTrigger').onclick = openAuthModal;
  const cloudBadge = document.getElementById('cloudStatusBadge');
  if (cloudBadge) cloudBadge.onclick = openAuthModal;

  document.getElementById('closeAuthModal').onclick = () => {
    if (currentUser || allowGuestWorkspace) authModal.classList.add('hidden');
  };
  document.getElementById('btnContinueGuest').onclick = () => {
    allowGuestWorkspace = true;
    state = loadGuestState();
    setWorkspaceVisible(true);
    renderSessionSelect();
    renderAll();
    updateCloudUI();
    authModal.classList.add('hidden');
  };
  tabSignIn.onclick = () => setAuthMode('SIGNIN');
  tabSignUp.onclick = () => setAuthMode('SIGNUP');

  document.getElementById('authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!sb) return showToast('Isi SUPABASE_URL & SUPABASE_ANON_KEY terlebih dahulu.', 'warn');
    const email = document.getElementById('authEmail').value.trim();
    const password = document.getElementById('authPassword').value;
    const redirectTo = getAuthRedirectUrl();

    authSubmitBtn.disabled = true;
    authSubmitBtn.textContent = 'Memproses...';
    authErrorBox.classList.add('hidden');
    authPendingNotice.classList.add('hidden');

    try {
      if (authMode === 'SIGNUP') {
        const signUpPayload = redirectTo
          ? { email, password, options: { emailRedirectTo: redirectTo } }
          : { email, password };
        const { data, error } = await sb.auth.signUp(signUpPayload);
        if (error) throw error;
        if (data.session?.user) {
          showToast('Akun dibuat & siap digunakan!', 'success');
          authModal.classList.add('hidden');
          await activateUserWorkspace(data.session.user, { forceReload: true });
        } else {
          pendingConfirmEmail = email;
          authPendingText.textContent = `Email konfirmasi dikirim ke ${email}. Cek inbox/spam lalu klik link verifikasi.`;
          authPendingNotice.classList.remove('hidden');
          showToast('Cek email untuk konfirmasi akun.', 'info');
        }
      } else {
        const { data, error } = await sb.auth.signInWithPassword({ email, password });
        if (error) {
          if (/email not confirmed/i.test(error.message)) {
            pendingConfirmEmail = email;
            authPendingText.textContent = `Email ${email} belum dikonfirmasi. Cek inbox/spam atau klik kirim ulang di bawah.`;
            authPendingNotice.classList.remove('hidden');
          }
          throw error;
        }
        showToast('Berhasil masuk!', 'success');
        authModal.classList.add('hidden');
        if (data?.user) {
          await activateUserWorkspace(data.user, { forceReload: true });
        }
      }
    } catch (err) {
      const friendly = formatAuthError(err.message);
      authErrorBox.textContent = friendly;
      authErrorBox.classList.remove('hidden');
      showToast(friendly, 'error');
    } finally {
      authSubmitBtn.disabled = false;
      authSubmitBtn.textContent = authMode === 'SIGNUP' ? 'Buat Akun Baru' : 'Masuk ke Akun';
    }
  });

  document.getElementById('btnResendConfirm').onclick = async () => {
    if (!sb) return;
    const email = pendingConfirmEmail || document.getElementById('authEmail').value.trim();
    if (!email) return showToast('Masukkan email terlebih dahulu.', 'warn');
    const redirectTo = getAuthRedirectUrl();
    const { error } = await sb.auth.resend({
      type: 'signup',
      email,
      options: redirectTo ? { emailRedirectTo: redirectTo } : undefined
    });
    if (error) return showToast(error.message || 'Gagal mengirim ulang email.', 'error');
    showToast(`Email konfirmasi dikirim ulang ke ${email}.`, 'success');
  };

  document.getElementById('btnForgotPassword').onclick = async () => {
    if (!sb) return showToast('Supabase belum dikonfigurasi.', 'warn');
    const email = document.getElementById('authEmail').value.trim();
    if (!email) return showToast('Ketik email kamu di kolom Email dulu.', 'warn');
    const redirectTo = getAuthRedirectUrl();
    const { error } = await sb.auth.resetPasswordForEmail(email, redirectTo ? { redirectTo } : undefined);
    if (error) return showToast(error.message || 'Gagal mengirim email reset password.', 'error');
    showToast(`Link reset password dikirim ke ${email}.`, 'success');
  };

  const btnSyncNow = document.getElementById('btnSyncNow');
  if (btnSyncNow) {
    btnSyncNow.onclick = async () => {
      if (!sb || !currentUser) return;
      retryAttempt = 0;
      const hadPending = (userStore?.pendingOps?.length || 0) > 0;
      const result = await flushPendingOps({ silent: false, showSuccessToast: hadPending });
      if (result.ok) {
        await loadCloudSessions();
        if (!hadPending) showToast('Data sudah tersinkron dengan cloud.', 'success');
      }
    };
  }

  document.getElementById('btnSignOut').onclick = async () => {
    if (!sb || isSigningOut) return;
    const signOutBtn = document.getElementById('btnSignOut');
    isSigningOut = true;
    signOutBtn.disabled = true;
    signOutBtn.textContent = 'Menyimpan data...';

    let unsyncedCount = 0;
    try {
      // 1) Persist latest in-memory snapshot into this user's isolated store
      saveActiveStateToStore();

      // 2) Flush pending changes to Supabase BEFORE wiping auth token
      if (currentUser && userStore?.pendingOps?.length) {
        const res = await flushPendingOps({ silent: true });
        unsyncedCount = res.remaining || 0;
      }

      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }

      await sb.auth.signOut();
    } catch (err) {
      console.error('Sign out error:', err);
    } finally {
      isSigningOut = false;
      signOutBtn.disabled = false;
      signOutBtn.textContent = 'Keluar (Sign Out)';
    }

    loadedUserId = null;
    activeLoadPromise = null;
    currentUser = null;
    userStore = null;
    allowGuestWorkspace = false;
    sessionsList = [];
    state = loadGuestState();
    renderSessionSelect();
    updateCloudUI();
    renderAll();
    setWorkspaceVisible(false);
    authModal.classList.remove('hidden');

    if (unsyncedCount > 0) {
      showToast(`Keluar akun. ${unsyncedCount} perubahan aman di memori perangkat & akan tersinkron saat masuk lagi.`, 'warn');
    } else {
      showToast('Berhasil keluar. Semua data akun tersimpan aman.', 'info');
    }
  };

  async function initAuth() {
    updateCloudUI();
    renderAll();

    if (!sb) {
      setWorkspaceVisible(false);
      authModal.classList.remove('hidden');
      return;
    }

    // Register listener BEFORE getSession; NEVER await sb.from(...) inside this callback (prevents JS v2 auth lock deadlock)
    sb.auth.onAuthStateChange((event, session) => {
      if (isSigningOut) return;

      if (event === 'SIGNED_OUT') {
        loadedUserId = null;
        activeLoadPromise = null;
        currentUser = null;
        userStore = null;
        sessionsList = [];
        state = loadGuestState();
        renderSessionSelect();
        updateCloudUI();
        renderAll();
        if (!allowGuestWorkspace) {
          setWorkspaceVisible(false);
          authModal.classList.remove('hidden');
        }
        return;
      }

      const nextUser = session?.user || null;
      if (!nextUser) return;

      if (event === 'TOKEN_REFRESHED' && currentUser?.id === nextUser.id) {
        currentUser = nextUser;
        if (userStore?.pendingOps?.length) {
          setTimeout(() => flushPendingOps({ silent: true }), 0);
        }
        return;
      }

      const needsLoad = nextUser.id !== loadedUserId;
      currentUser = nextUser;
      updateCloudUI();
      if (needsLoad) {
        setTimeout(() => {
          if (!isSigningOut && currentUser?.id === nextUser.id) {
            activateUserWorkspace(nextUser);
          }
        }, 0);
      }
    });

    try {
      const { data: { session } } = await sb.auth.getSession();
      if (session?.user) {
        await activateUserWorkspace(session.user);
      } else {
        setWorkspaceVisible(false);
        authModal.classList.remove('hidden');
      }
    } catch (err) {
      console.error('Init auth error:', err);
      setWorkspaceVisible(false);
      authModal.classList.remove('hidden');
    }
  }

  initAuth();
})();
