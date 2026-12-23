(function () {
  const STORAGE_KEY = 'stockpulse_opname_v3';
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
  let sessionsList = [];
  let authMode = 'SIGNIN'; // 'SIGNIN' | 'SIGNUP'
  let allowGuestWorkspace = false;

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

  function createSampleItems() {
    const today = todayIso();
    return [
      { id: cryptoId(), name: 'Kopi Arabica Gayo 250g', systemQty: 40, physicalQty: 35, itemDate: today, note: 'Masih Ada' },
      { id: cryptoId(), name: 'Tisu Gulung Jumbo', systemQty: 25, physicalQty: 0, itemDate: today, note: 'Habis' },
      { id: cryptoId(), name: 'Gelas Kertas 8oz (50pcs)', systemQty: 30, physicalQty: null, itemDate: today, note: 'Masih Ada' }
    ];
  }

  let state = loadLocalState();
  let filters = { search: '', status: 'ALL' };
  let confirmCallback = null;

  function defaultState() {
    return {
      sessionId: cryptoId(),
      sessionTitle: 'Stock Opname',
      createdAt: new Date().toISOString(),
      items: createSampleItems()
    };
  }

  function loadLocalState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed.items)) return defaultState();
      return parsed;
    } catch (err) {
      console.error('Gagal memuat data lokal:', err);
      return defaultState();
    }
  }

  function saveLocalState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (err) {
      console.error('Gagal menyimpan data lokal:', err);
    }
  }

  // ============================================================
  // SUPABASE CLOUD SYNC
  // ============================================================
  function updateCloudUI() {
    const badge = document.getElementById('cloudStatusBadge');
    const authDot = document.getElementById('authStatusDot');
    const authLabel = document.getElementById('authNavLabel');
    const formBox = document.getElementById('authFormContainer');
    const profileBox = document.getElementById('authProfileContainer');
    const userEmailEl = document.getElementById('authUserEmail');

    if (!isSupabaseConfigured) {
      badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span> Mode Lokal';
      authDot.className = 'w-2 h-2 rounded-full bg-amber-500';
      authLabel.textContent = 'Mode Lokal';
      formBox.classList.remove('hidden');
      profileBox.classList.add('hidden');
      return;
    }

    if (currentUser) {
      badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span> Tersinkron ke Supabase';
      authDot.className = 'w-2 h-2 rounded-full bg-emerald-500';
      authLabel.textContent = currentUser.email.split('@')[0];
      formBox.classList.add('hidden');
      profileBox.classList.remove('hidden');
      userEmailEl.textContent = currentUser.email;
    } else {
      badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-sky-500"></span> Belum Masuk';
      authDot.className = 'w-2 h-2 rounded-full bg-sky-500';
      authLabel.textContent = 'Masuk';
      formBox.classList.remove('hidden');
      profileBox.classList.add('hidden');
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
      physicalQty: phys,
      itemDate: row.item_date || dateFromLoc || (row.created_at ? String(row.created_at).slice(0, 10) : todayIso()),
      note: normalizeKeterangan(row.note, phys)
    };
  }

  function mapLocalItemToDb(item, sessionId, userId) {
    const dateStr = item.itemDate || todayIso();
    return {
      id: item.id,
      session_id: sessionId,
      user_id: userId,
      sku: item.id.slice(0, 8).toUpperCase(),
      name: item.name,
      category: 'Umum',
      location: dateStr,
      system_qty: Number(item.systemQty || 0),
      physical_qty: item.physicalQty === null || item.physicalQty === '' ? null : Number(item.physicalQty),
      price: 0,
      note: normalizeKeterangan(item.note, item.physicalQty),
      item_date: dateStr,
      monthly: [],
      updated_at: new Date().toISOString()
    };
  }

  let hasItemDateCol = true;

  async function upsertItemsSafe(rows) {
    if (!sb || !currentUser || !rows || rows.length === 0) return { error: null };
    const cleanRows = hasItemDateCol ? rows : rows.map(({ item_date, ...rest }) => rest);
    let { error } = await sb.from('opname_items').upsert(cleanRows);

    if (error && /item_date|schema cache|PGRST204/i.test(error.message || '')) {
      hasItemDateCol = false;
      const fallbackRows = rows.map(({ item_date, ...rest }) => rest);
      ({ error } = await sb.from('opname_items').upsert(fallbackRows));
    }

    if (error && /foreign key|23503|opname_items_session_id_fkey/i.test(error.message || '')) {
      await sb.from('opname_sessions').upsert({
        id: state.sessionId,
        user_id: currentUser.id,
        title: state.sessionTitle || 'Stock Opname',
        updated_at: new Date().toISOString()
      });
      const retryRows = hasItemDateCol ? rows : rows.map(({ item_date, ...rest }) => rest);
      ({ error } = await sb.from('opname_items').upsert(retryRows));
    }

    return { error };
  }

  function renderSessionSelect() {
    const sel = document.getElementById('sessionSelect');
    if (!currentUser || sessionsList.length === 0) {
      sel.classList.add('hidden');
      return;
    }
    sel.classList.remove('hidden');
    sel.innerHTML = sessionsList.map(s =>
      `<option value="${escapeHtml(s.id)}" ${s.id === state.sessionId ? 'selected' : ''}>${escapeHtml(s.title)}</option>`
    ).join('');
  }

  async function loadCloudSessions() {
    if (!sb || !currentUser) return;
    const { data: sessions, error } = await sb
      .from('opname_sessions')
      .select('*')
      .order('updated_at', { ascending: false });

    if (error) {
      console.error('Supabase load sessions error:', error);
      showToast('Gagal memuat data dari Supabase.', 'error');
      return;
    }

    if (!sessions || sessions.length === 0) {
      // User baru: buatkan workspace awal yang siap pakai
      const newSessionId = cryptoId();
      const { data: created, error: createErr } = await sb
        .from('opname_sessions')
        .insert({ id: newSessionId, user_id: currentUser.id, title: 'Stock Opname' })
        .select()
        .single();

      if (createErr) {
        console.error(createErr);
        showToast('Gagal menyiapkan workspace baru.', 'error');
        return;
      }

      const starterItems = createSampleItems().map(it => mapLocalItemToDb(it, created.id, currentUser.id));
      await upsertItemsSafe(starterItems);
      sessionsList = [created];
      await selectCloudSession(created.id);
      return;
    }

    sessionsList = sessions;
    await selectCloudSession(sessions[0].id);
  }

  async function selectCloudSession(sessionId) {
    if (!sb || !currentUser) return;
    const sess = sessionsList.find(s => s.id === sessionId);
    if (!sess) return;

    const { data: items, error } = await sb
      .from('opname_items')
      .select('*')
      .eq('session_id', sessionId)
      .order('created_at', { ascending: false });

    if (error) {
      console.error(error);
      showToast('Gagal memuat daftar barang.', 'error');
      return;
    }

    state = {
      sessionId: sess.id,
      sessionTitle: sess.title,
      createdAt: sess.created_at,
      items: (items || []).map(mapDbItemToLocal)
    };
    renderSessionSelect();
    renderAll();
  }

  async function syncSessionTitleToCloud() {
    if (!sb || !currentUser || !state.sessionId) return;
    const { error } = await sb
      .from('opname_sessions')
      .update({ title: state.sessionTitle, updated_at: new Date().toISOString() })
      .eq('id', state.sessionId);
    if (error) console.error(error);
    const s = sessionsList.find(x => x.id === state.sessionId);
    if (s) s.title = state.sessionTitle;
    renderSessionSelect();
  }

  async function syncItemUpsert(item) {
    if (!sb || !currentUser || !state.sessionId) return;
    const payload = mapLocalItemToDb(item, state.sessionId, currentUser.id);
    const { error } = await upsertItemsSafe([payload]);
    const badge = document.getElementById('cloudStatusBadge');
    if (error) {
      console.error('Supabase upsert item error:', error);
      if (badge) {
        badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span> Tersimpan Lokal (Cek SQL Supabase)';
      }
    } else {
      if (badge) {
        badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span> Tersinkron ke Supabase';
      }
      await sb.from('opname_sessions')
        .update({ updated_at: new Date().toISOString() })
        .eq('id', state.sessionId);
    }
  }

  async function syncItemDelete(itemId) {
    if (!sb || !currentUser) return;
    const { error } = await sb.from('opname_items').delete().eq('id', itemId);
    if (error) {
      console.error('Supabase delete item error:', error);
      showToast('Gagal menghapus barang di Supabase.', 'error');
    }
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
    }, 2600);
  }

  function openConfirm(title, message, onOk) {
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmMessage').textContent = message;
    confirmCallback = onOk;
    document.getElementById('confirmModal').classList.remove('hidden');
  }

  function closeConfirm() {
    confirmCallback = null;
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
              <button type="button" data-step="${item.id}" data-delta="-1" class="w-8 h-8 rounded-xl border border-alabaster_grey-700 dark:border-white/15 hover:bg-alabaster_grey-800 dark:hover:bg-white/10 flex items-center justify-center no-print"><span class="material-symbols-rounded text-[16px]">remove</span></button>
              <input type="number" min="0" data-phys-input="${item.id}" value="${physDisplay}" placeholder="—" class="w-16 text-center py-1.5 rounded-xl border border-alabaster_grey-700 dark:border-white/20 bg-transparent focus:border-stormy_teal focus:outline-none text-sm font-bold" />
              <button type="button" data-step="${item.id}" data-delta="1" class="w-8 h-8 rounded-xl border border-alabaster_grey-700 dark:border-white/15 hover:bg-alabaster_grey-800 dark:hover:bg-white/10 flex items-center justify-center no-print"><span class="material-symbols-rounded text-[16px]">add</span></button>
            </div>
          </td>
          <td class="py-3.5 px-4 text-center">
            <input type="date" data-date-input="${item.id}" value="${escapeHtml(item.itemDate || todayIso())}"
              class="px-2.5 py-1.5 rounded-xl border border-alabaster_grey-700 dark:border-white/15 bg-transparent text-xs font-medium focus:border-stormy_teal focus:outline-none" />
          </td>
          <td class="py-3.5 px-4 text-center">
            <select data-ket-select="${item.id}"
              class="px-3 py-1.5 rounded-full text-xs font-semibold border cursor-pointer focus:outline-none ${ketBadgeCls}">
              <option value="Masih Ada" ${ket === 'Masih Ada' ? 'selected' : ''}>Masih Ada</option>
              <option value="Habis" ${ket === 'Habis' ? 'selected' : ''}>Habis</option>
            </select>
          </td>
          <td class="py-3.5 px-5 text-right whitespace-nowrap no-print">
            <button type="button" data-edit="${item.id}" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs font-semibold hover:bg-alabaster_grey-800 dark:hover:bg-white/10 mr-1"><span class="material-symbols-rounded text-[15px]">edit</span>Edit</button>
            <button type="button" data-del="${item.id}" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"><span class="material-symbols-rounded text-[15px]">delete</span>Hapus</button>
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
            <select data-ket-select="${item.id}" class="px-3 py-1 rounded-full text-xs font-semibold border ${ketBadgeCls}">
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
              <input type="date" data-date-input="${item.id}" value="${escapeHtml(item.itemDate || todayIso())}"
                class="mt-0.5 bg-transparent font-semibold text-xs focus:outline-none" />
            </div>
          </div>

          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5">
              <button type="button" data-step="${item.id}" data-delta="-1" class="w-9 h-9 rounded-xl border border-alabaster_grey-700 dark:border-white/15 flex items-center justify-center"><span class="material-symbols-rounded text-[16px]">remove</span></button>
              <input type="number" min="0" data-phys-input="${item.id}" value="${physDisplay}" placeholder="Qty SO" class="w-20 h-9 text-center rounded-xl border border-alabaster_grey-700 dark:border-white/20 bg-transparent font-bold text-sm" />
              <button type="button" data-step="${item.id}" data-delta="1" class="w-9 h-9 rounded-xl border border-alabaster_grey-700 dark:border-white/15 flex items-center justify-center"><span class="material-symbols-rounded text-[16px]">add</span></button>
            </div>
            <div class="flex items-center gap-1">
              <button type="button" data-edit="${item.id}" class="inline-flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-semibold bg-alabaster_grey-800 dark:bg-white/10"><span class="material-symbols-rounded text-[15px]">edit</span>Edit</button>
              <button type="button" data-del="${item.id}" class="inline-flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-semibold bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400"><span class="material-symbols-rounded text-[15px]">delete</span>Hapus</button>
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
            physicalQty: phys,
            itemDate: clean[3] || todayIso(),
            note: normalizeKeterangan(clean[4], phys)
          });
        }
        if (imported.length === 0) return showToast('Tidak ada baris valid untuk diimport.', 'warn');
        state.items = [...imported, ...state.items];
        saveLocalState();
        if (sb && currentUser && state.sessionId) {
          const rows = imported.map(it => mapLocalItemToDb(it, state.sessionId, currentUser.id));
          await upsertItemsSafe(rows);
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
    selectCloudSession(e.target.value);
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
      saveLocalState();
      syncItemUpsert(item);
      return;
    }

    const ketSelect = e.target.closest('[data-ket-select]');
    if (ketSelect) {
      const item = state.items.find(i => i.id === ketSelect.dataset.ketSelect);
      if (!item) return;
      item.note = ketSelect.value;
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

    const payload = {
      name: document.getElementById('inputName').value.trim(),
      systemQty: Math.max(0, Math.floor(Number(document.getElementById('inputQtyAwal').value || 0))),
      physicalQty: phys,
      itemDate: document.getElementById('inputTanggal').value || todayIso(),
      note: document.getElementById('inputKeterangan').value
    };

    if (id) {
      const idx = state.items.findIndex(i => i.id === id);
      if (idx !== -1) {
        state.items[idx] = { ...state.items[idx], ...payload };
        syncItemUpsert(state.items[idx]);
      }
      showToast('Barang diperbarui.', 'success');
    } else {
      const newItem = { id: cryptoId(), ...payload };
      state.items.unshift(newItem);
      syncItemUpsert(newItem);
      showToast('Barang ditambahkan.', 'success');
    }
    saveLocalState();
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
    openConfirm('Buat Sesi Baru', 'Mulai sesi stock opname baru?', async () => {
      if (sb && currentUser) {
        const newId = cryptoId();
        const title = `Stock Opname ${new Date().toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })}`;
        const { data: created, error } = await sb
          .from('opname_sessions')
          .insert({ id: newId, user_id: currentUser.id, title })
          .select()
          .single();
        if (error) return showToast('Gagal membuat sesi baru.', 'error');
        sessionsList.unshift(created);
        await selectCloudSession(created.id);
        showToast('Sesi baru siap digunakan.', 'success');
      } else {
        state = { sessionId: cryptoId(), sessionTitle: 'Stock Opname Baru', createdAt: new Date().toISOString(), items: [] };
        saveLocalState();
        renderAll();
        showToast('Sesi baru dimulai.', 'success');
      }
    });
  };

  document.getElementById('menuExportCsv').onclick = exportCsv;
  document.getElementById('inputImportCsv').onchange = (e) => {
    if (e.target.files?.[0]) importCsv(e.target.files[0]);
    e.target.value = '';
  };
  document.getElementById('menuPrint').onclick = () => window.print();

  document.getElementById('menuResetDemo').onclick = () => {
    openConfirm('Muat Data Contoh', 'Isi daftar dengan data contoh?', async () => {
      const demoItems = createSampleItems();
      if (sb && currentUser && state.sessionId) {
        await sb.from('opname_items').delete().eq('session_id', state.sessionId);
        await upsertItemsSafe(demoItems.map(i => mapLocalItemToDb(i, state.sessionId, currentUser.id)));
      }
      state.items = demoItems;
      saveLocalState();
      renderAll();
      showToast('Data contoh dimuat.', 'info');
    });
  };

  document.getElementById('menuClearAll').onclick = () => {
    openConfirm('Kosongkan Daftar', 'Hapus semua barang pada sesi ini?', async () => {
      if (sb && currentUser && state.sessionId) {
        await sb.from('opname_items').delete().eq('session_id', state.sessionId);
      }
      state.items = [];
      saveLocalState();
      renderAll();
      showToast('Daftar dikosongkan.', 'warn');
    });
  };

  document.getElementById('confirmCancel').onclick = closeConfirm;
  document.getElementById('confirmOk').onclick = () => {
    if (typeof confirmCallback === 'function') confirmCallback();
    closeConfirm();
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

  document.getElementById('btnAuthTrigger').onclick = () => authModal.classList.remove('hidden');
  document.getElementById('closeAuthModal').onclick = () => {
    if (currentUser || allowGuestWorkspace) authModal.classList.add('hidden');
  };
  document.getElementById('btnContinueGuest').onclick = () => {
    allowGuestWorkspace = true;
    setWorkspaceVisible(true);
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
        if (data.session) {
          showToast('Akun dibuat & siap digunakan!', 'success');
          authModal.classList.add('hidden');
        } else {
          pendingConfirmEmail = email;
          authPendingText.textContent = `Email konfirmasi dikirim ke ${email}. Cek inbox/spam lalu klik link verifikasi.`;
          authPendingNotice.classList.remove('hidden');
          showToast('Cek email untuk konfirmasi akun.', 'info');
        }
      } else {
        const { error } = await sb.auth.signInWithPassword({ email, password });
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

  document.getElementById('btnSignOut').onclick = async () => {
    if (!sb) return;
    await sb.auth.signOut();
    currentUser = null;
    allowGuestWorkspace = false;
    sessionsList = [];
    state = loadLocalState();
    renderSessionSelect();
    updateCloudUI();
    renderAll();
    setWorkspaceVisible(false);
    authModal.classList.remove('hidden');
    showToast('Berhasil keluar dari akun.', 'info');
  };

  async function initAuth() {
    updateCloudUI();
    renderAll();

    if (!sb) {
      setWorkspaceVisible(false);
      authModal.classList.remove('hidden');
      return;
    }

    const { data: { session } } = await sb.auth.getSession();
    if (session?.user) {
      currentUser = session.user;
      updateCloudUI();
      setWorkspaceVisible(true);
      await loadCloudSessions();
    } else {
      setWorkspaceVisible(false);
      authModal.classList.remove('hidden');
    }

    sb.auth.onAuthStateChange(async (_event, session) => {
      const nextUser = session?.user || null;
      const changed = nextUser?.id !== currentUser?.id;
      currentUser = nextUser;
      updateCloudUI();
      if (changed && currentUser) {
        setWorkspaceVisible(true);
        authModal.classList.add('hidden');
        await loadCloudSessions();
      }
    });
  }

  initAuth();
})();
