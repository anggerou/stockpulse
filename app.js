(function () {
  const STORAGE_KEY = 'stockpulse_opname_v2';
  const THEME_KEY = 'stockpulse_theme';
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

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

  // ============================================================
  // SAMPLE DATA & STATE
  // ============================================================
  function createMonthlyHistory(baseSystemQty, seedOffset = 0) {
    return MONTHS.map((label, idx) => {
      const sys = Math.max(0, baseSystemQty + ((idx * 3 + seedOffset) % 7) - 3);
      const isFuture = idx === 11 && seedOffset % 2 === 0;
      const diff = isFuture ? 0 : ((idx + seedOffset) % 5 === 0 ? -2 : (idx + seedOffset) % 6 === 0 ? 1 : 0);
      return {
        month: idx,
        label,
        systemQty: sys,
        physicalQty: isFuture ? null : Math.max(0, sys + diff)
      };
    });
  }

  function createSampleItems() {
    return [
      { id: cryptoId(), sku: 'SKU-001', name: 'Kopi Arabica Gayo 250g', category: 'F&B', location: 'Rak A-1', systemQty: 40, physicalQty: 40, price: 65000, note: '', monthly: createMonthlyHistory(40, 1) },
      { id: cryptoId(), sku: 'SKU-002', name: 'Tisu Gulung Jumbo Pack', category: 'Perlengkapan', location: 'Rak B-2', systemQty: 25, physicalQty: 22, price: 28000, note: '3 rol rusak lembab', monthly: createMonthlyHistory(25, 2) },
      { id: cryptoId(), sku: 'SKU-003', name: 'Botol Minum Stainless 500ml', category: 'Merchandise', location: 'Rak C-1', systemQty: 15, physicalQty: 17, price: 85000, note: 'Ditemukan di kardus retur', monthly: createMonthlyHistory(15, 3) },
      { id: cryptoId(), sku: 'SKU-004', name: 'Kertas Struk Thermal 80mm', category: 'Operasional', location: 'Rak A-3', systemQty: 60, physicalQty: null, price: 14000, note: '', monthly: createMonthlyHistory(60, 4) },
      { id: cryptoId(), sku: 'SKU-005', name: 'Sabun Cuci Tangan Refill 1L', category: 'Perlengkapan', location: 'Rak B-1', systemQty: 18, physicalQty: null, price: 32000, note: '', monthly: createMonthlyHistory(18, 5) },
      { id: cryptoId(), sku: 'SKU-006', name: 'Gelas Kertas Hot Cup 8oz (50pcs)', category: 'F&B', location: 'Rak A-2', systemQty: 30, physicalQty: 30, price: 21000, note: '', monthly: createMonthlyHistory(30, 6) }
    ];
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

  let state = loadLocalState();
  let filters = { search: '', category: 'ALL', location: 'ALL', status: 'ALL' };
  let viewMode = 'GRID'; // 'GRID' | 'SHEET'
  let sheetMetric = 'physical';
  let focusedItemId = null;
  let quickSelectedId = null;
  let confirmCallback = null;

  function defaultState() {
    return {
      sessionId: cryptoId(),
      sessionTitle: 'Stock Opname Gudang Utama',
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
      parsed.items = parsed.items.map((item, idx) => ({
        ...item,
        monthly: Array.isArray(item.monthly) && item.monthly.length === 12
          ? item.monthly
          : createMonthlyHistory(Number(item.systemQty || 0), idx + 1)
      }));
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
  // SUPABASE CLOUD SYNC HELPERS
  // ============================================================
  function updateCloudUI() {
    const badge = document.getElementById('cloudStatusBadge');
    const authDot = document.getElementById('authStatusDot');
    const authLabel = document.getElementById('authNavLabel');
    const envWarning = document.getElementById('authEnvWarning');
    const formBox = document.getElementById('authFormContainer');
    const profileBox = document.getElementById('authProfileContainer');
    const userEmailEl = document.getElementById('authUserEmail');

    if (!isSupabaseConfigured) {
      badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span> Mode Lokal (Isi env.js untuk Supabase)';
      authDot.className = 'w-2 h-2 rounded-full bg-amber-500';
      authLabel.textContent = 'Setup Env';
      envWarning.classList.remove('hidden');
      formBox.classList.remove('hidden');
      profileBox.classList.add('hidden');
      return;
    }

    envWarning.classList.add('hidden');
    if (currentUser) {
      badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span> Tersinkron ke Supabase';
      authDot.className = 'w-2 h-2 rounded-full bg-emerald-500';
      authLabel.textContent = currentUser.email.split('@')[0];
      formBox.classList.add('hidden');
      profileBox.classList.remove('hidden');
      userEmailEl.textContent = currentUser.email;
    } else {
      badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-sky-500"></span> Mode Lokal (Masuk untuk Cloud Sync)';
      authDot.className = 'w-2 h-2 rounded-full bg-sky-500';
      authLabel.textContent = 'Masuk';
      formBox.classList.remove('hidden');
      profileBox.classList.add('hidden');
    }
  }

  function mapDbItemToLocal(row) {
    return {
      id: row.id,
      sku: row.sku,
      name: row.name,
      category: row.category || 'Umum',
      location: row.location || '-',
      systemQty: Number(row.system_qty || 0),
      physicalQty: row.physical_qty === null || row.physical_qty === undefined ? null : Number(row.physical_qty),
      price: Number(row.price || 0),
      note: row.note || '',
      monthly: Array.isArray(row.monthly) && row.monthly.length === 12
        ? row.monthly
        : createMonthlyHistory(Number(row.system_qty || 0), 1)
    };
  }

  function mapLocalItemToDb(item, sessionId, userId) {
    return {
      id: item.id,
      session_id: sessionId,
      user_id: userId,
      sku: item.sku,
      name: item.name,
      category: item.category || 'Umum',
      location: item.location || '-',
      system_qty: Number(item.systemQty || 0),
      physical_qty: item.physicalQty === null || item.physicalQty === '' ? null : Number(item.physicalQty),
      price: Number(item.price || 0),
      note: item.note || '',
      monthly: item.monthly || [],
      updated_at: new Date().toISOString()
    };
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
      .order('created_at', { ascending: false });

    if (error) {
      console.error('Supabase load sessions error:', error);
      showToast('Gagal memuat sesi dari Supabase.', 'error');
      return;
    }

    if (!sessions || sessions.length === 0) {
      // User baru: buat sesi awal dengan data contoh
      const newSessionId = cryptoId();
      const { data: created, error: createErr } = await sb
        .from('opname_sessions')
        .insert({ id: newSessionId, user_id: currentUser.id, title: 'Stock Opname Gudang Utama' })
        .select()
        .single();

      if (createErr) {
        console.error(createErr);
        showToast('Gagal membuat sesi awal.', 'error');
        return;
      }

      const starterItems = createSampleItems().map(it => mapLocalItemToDb(it, created.id, currentUser.id));
      await sb.from('opname_items').insert(starterItems);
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
      showToast('Gagal memuat barang sesi.', 'error');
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
    const { error } = await sb.from('opname_items').upsert(payload);
    if (error) {
      console.error('Supabase upsert item error:', error);
      showToast('Gagal menyimpan perubahan ke cloud.', 'error');
    }
  }

  async function syncItemDelete(itemId) {
    if (!sb || !currentUser) return;
    const { error } = await sb.from('opname_items').delete().eq('id', itemId);
    if (error) {
      console.error('Supabase delete item error:', error);
      showToast('Gagal menghapus barang di cloud.', 'error');
    }
  }

  function persistState() {
    saveLocalState();
  }

  // ============================================================
  // UI HELPERS
  // ============================================================
  function formatRupiah(num) {
    const sign = num < 0 ? '-' : '';
    return sign + 'Rp ' + Math.abs(Math.round(num)).toLocaleString('id-ID');
  }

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

  function getItemStatus(item) {
    if (item.physicalQty === null || item.physicalQty === '' || Number.isNaN(Number(item.physicalQty))) {
      return 'PENDING';
    }
    const diff = Number(item.physicalQty) - Number(item.systemQty);
    if (diff === 0) return 'MATCH';
    if (diff < 0) return 'DEFICIT';
    return 'SURPLUS';
  }

  function renderFilters() {
    const catSelect = document.getElementById('categoryFilter');
    const locSelect = document.getElementById('locationFilter');
    const categories = [...new Set(state.items.map(i => i.category).filter(Boolean))].sort();
    const locations = [...new Set(state.items.map(i => i.location).filter(Boolean))].sort();

    const prevCat = filters.category;
    const prevLoc = filters.location;

    catSelect.innerHTML = '<option value="ALL">Semua Kategori</option>' +
      categories.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
    locSelect.innerHTML = '<option value="ALL">Semua Lokasi</option>' +
      locations.map(l => `<option value="${escapeHtml(l)}">${escapeHtml(l)}</option>`).join('');

    catSelect.value = categories.includes(prevCat) ? prevCat : 'ALL';
    locSelect.value = locations.includes(prevLoc) ? prevLoc : 'ALL';
    filters.category = catSelect.value;
    filters.location = locSelect.value;
  }

  function renderKpiAndProgress() {
    const total = state.items.length;
    let counted = 0, match = 0, diffItems = 0, diffValue = 0;

    for (const item of state.items) {
      const st = getItemStatus(item);
      if (st !== 'PENDING') {
        counted++;
        const diff = Number(item.physicalQty) - Number(item.systemQty);
        if (diff === 0) match++;
        else diffItems++;
        diffValue += diff * Number(item.price || 0);
      }
    }

    const pct = total === 0 ? 0 : Math.round((counted / total) * 100);
    document.getElementById('kpiTotalSku').textContent = total;
    document.getElementById('kpiCounted').textContent = counted;
    document.getElementById('kpiMatch').textContent = match;
    document.getElementById('kpiDiffItems').textContent = diffItems;

    const diffValEl = document.getElementById('kpiDiffValue');
    diffValEl.textContent = formatRupiah(diffValue);
    diffValEl.className = 'font-display text-2xl sm:text-3xl font-bold mt-2 truncate ' + (
      diffValue < 0 ? 'text-rose-600 dark:text-rose-400' : diffValue > 0 ? 'text-emerald-600 dark:text-emerald-400' : ''
    );

    document.getElementById('progressLabel').textContent = `${counted} / ${total} (${pct}%)`;
    document.getElementById('progressBar').style.width = `${pct}%`;

    document.getElementById('sessionTitleInput').value = state.sessionTitle || 'Stock Opname';
    const d = new Date(state.createdAt || Date.now());
    document.getElementById('sessionDateText').textContent = d.toLocaleDateString('id-ID', {
      day: '2-digit', month: 'short', year: 'numeric'
    });
  }

  function filteredItems() {
    const q = filters.search.trim().toLowerCase();
    return state.items.filter(item => {
      const st = getItemStatus(item);
      if (filters.status !== 'ALL' && st !== filters.status) return false;
      if (filters.category !== 'ALL' && item.category !== filters.category) return false;
      if (filters.location !== 'ALL' && item.location !== filters.location) return false;
      if (!q) return true;
      return (
        String(item.name).toLowerCase().includes(q) ||
        String(item.sku).toLowerCase().includes(q) ||
        String(item.location).toLowerCase().includes(q) ||
        String(item.category).toLowerCase().includes(q)
      );
    });
  }

  function statusBadge(status) {
    const map = {
      PENDING: '<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-alabaster_grey-800 dark:bg-white/10 text-graphite-600 dark:text-alabaster_grey-400">Belum</span>',
      MATCH: '<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">Sesuai</span>',
      DEFICIT: '<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800">Kurang</span>',
      SURPLUS: '<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800">Lebih</span>'
    };
    return map[status] || map.PENDING;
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
        <div class="bento-card p-8 text-center">
          <p class="font-medium">Tidak ada barang yang cocok.</p>
          <p class="text-xs text-graphite-700 dark:text-alabaster_grey-400 mt-1">Coba ubah filter atau tambah barang baru.</p>
        </div>`;
      return;
    }

    emptyDesktop.classList.add('hidden');

    tbody.innerHTML = items.map(item => {
      const st = getItemStatus(item);
      const physDisplay = item.physicalQty === null || item.physicalQty === '' ? '' : Number(item.physicalQty);
      const diff = st === 'PENDING' ? null : Number(item.physicalQty) - Number(item.systemQty);
      const diffText = diff === null ? '-' : (diff > 0 ? `+${diff}` : `${diff}`);
      const diffClass = diff === null ? 'text-graphite-700' : diff < 0 ? 'text-rose-600 dark:text-rose-400 font-bold' : diff > 0 ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'font-semibold';
      const diffVal = diff === null ? '-' : formatRupiah(diff * Number(item.price || 0));

      return `
        <tr class="hover:bg-alabaster_grey-900/70 dark:hover:bg-white/5 transition">
          <td class="py-3.5 px-5">
            <div class="font-semibold">${escapeHtml(item.name)}</div>
            <div class="text-xs text-graphite-600 dark:text-alabaster_grey-400 flex items-center gap-2 mt-0.5">
              <span class="font-mono bg-alabaster_grey-800 dark:bg-white/10 px-1.5 py-0.5 rounded">${escapeHtml(item.sku)}</span>
              ${item.category ? `<span>• ${escapeHtml(item.category)}</span>` : ''}
            </div>
            ${item.note ? `<div class="text-[11px] text-amber-700 dark:text-amber-300 mt-1">📝 ${escapeHtml(item.note)}</div>` : ''}
          </td>
          <td class="py-3.5 px-3 text-xs font-medium text-graphite-600 dark:text-alabaster_grey-400">${escapeHtml(item.location || '-')}</td>
          <td class="py-3.5 px-3 text-right font-semibold">${Number(item.systemQty)}</td>
          <td class="py-3.5 px-3">
            <div class="flex items-center justify-center gap-1">
              <button type="button" data-step="${item.id}" data-delta="-1" class="w-7 h-7 rounded-lg border border-alabaster_grey-700 dark:border-white/15 hover:bg-alabaster_grey-800 dark:hover:bg-white/10 font-bold no-print">−</button>
              <input type="number" min="0" data-phys-input="${item.id}" value="${physDisplay}" placeholder="—" class="w-16 text-center py-1 rounded-lg border border-alabaster_grey-700 dark:border-white/20 bg-transparent focus:border-stormy_teal focus:outline-none text-sm font-semibold" />
              <button type="button" data-step="${item.id}" data-delta="1" class="w-7 h-7 rounded-lg border border-alabaster_grey-700 dark:border-white/15 hover:bg-alabaster_grey-800 dark:hover:bg-white/10 font-bold no-print">+</button>
            </div>
          </td>
          <td class="py-3.5 px-3 text-right ${diffClass}">${diffText}</td>
          <td class="py-3.5 px-3 text-right text-xs ${diffClass}">${diffVal}</td>
          <td class="py-3.5 px-3">${statusBadge(st)}</td>
          <td class="py-3.5 px-5 text-right whitespace-nowrap no-print">
            <button type="button" data-match="${item.id}" class="px-2.5 py-1 rounded-xl text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 mr-1">Samakan</button>
            <button type="button" data-edit="${item.id}" class="px-2.5 py-1 rounded-xl text-xs font-semibold hover:bg-alabaster_grey-800 dark:hover:bg-white/10 mr-1">Edit</button>
            <button type="button" data-del="${item.id}" class="px-2.5 py-1 rounded-xl text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40">Hapus</button>
          </td>
        </tr>`;
    }).join('');

    mobileCards.innerHTML = items.map(item => {
      const st = getItemStatus(item);
      const physDisplay = item.physicalQty === null || item.physicalQty === '' ? '' : Number(item.physicalQty);
      const diff = st === 'PENDING' ? null : Number(item.physicalQty) - Number(item.systemQty);
      const diffText = diff === null ? '-' : (diff > 0 ? `+${diff}` : `${diff}`);
      const diffClass = diff === null ? 'text-graphite-700' : diff < 0 ? 'text-rose-600 dark:text-rose-400' : diff > 0 ? 'text-emerald-600 dark:text-emerald-400' : '';

      return `
        <div class="bento-card p-4 space-y-3">
          <div class="flex items-start justify-between gap-2">
            <div>
              <div class="font-bold">${escapeHtml(item.name)}</div>
              <div class="text-xs text-graphite-600 dark:text-alabaster_grey-400 mt-0.5">
                <span class="font-mono bg-alabaster_grey-800 dark:bg-white/10 px-1.5 py-0.5 rounded">${escapeHtml(item.sku)}</span>
                ${item.location ? ` • ${escapeHtml(item.location)}` : ''}
              </div>
            </div>
            ${statusBadge(st)}
          </div>

          <div class="grid grid-cols-3 gap-2 text-center bg-alabaster_grey-900 dark:bg-white/5 rounded-2xl p-2.5">
            <div>
              <div class="text-[11px] text-graphite-600 dark:text-alabaster_grey-400">Sistem</div>
              <div class="font-bold">${Number(item.systemQty)}</div>
            </div>
            <div>
              <div class="text-[11px] text-graphite-600 dark:text-alabaster_grey-400">Selisih</div>
              <div class="font-bold ${diffClass}">${diffText}</div>
            </div>
            <div>
              <div class="text-[11px] text-graphite-600 dark:text-alabaster_grey-400">Harga</div>
              <div class="font-semibold text-xs mt-0.5">${formatRupiah(item.price || 0)}</div>
            </div>
          </div>

          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5">
              <button type="button" data-step="${item.id}" data-delta="-1" class="w-9 h-9 rounded-xl border border-alabaster_grey-700 dark:border-white/15 font-bold">−</button>
              <input type="number" min="0" data-phys-input="${item.id}" value="${physDisplay}" placeholder="Fisik" class="w-20 h-9 text-center rounded-xl border border-alabaster_grey-700 dark:border-white/20 bg-transparent font-bold text-sm" />
              <button type="button" data-step="${item.id}" data-delta="1" class="w-9 h-9 rounded-xl border border-alabaster_grey-700 dark:border-white/15 font-bold">+</button>
            </div>
            <div class="flex items-center gap-1">
              <button type="button" data-match="${item.id}" class="px-2.5 py-2 rounded-xl text-xs font-semibold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300">Samakan</button>
              <button type="button" data-edit="${item.id}" class="px-2.5 py-2 rounded-xl text-xs font-semibold bg-alabaster_grey-800 dark:bg-white/10">Edit</button>
              <button type="button" data-del="${item.id}" class="px-2.5 py-2 rounded-xl text-xs font-semibold bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400">Hapus</button>
            </div>
          </div>
        </div>`;
    }).join('');
  }

  function renderAll() {
    renderFilters();
    renderKpiAndProgress();
    renderList();
    renderMonthlySheet();
  }

  function setViewMode(mode) {
    viewMode = mode;
    const gridBtn = document.getElementById('viewGridBtn');
    const sheetBtn = document.getElementById('viewSheetBtn');
    const gridSection = document.getElementById('gridViewSection');
    const sheetSection = document.getElementById('monthlySheetSection');

    if (mode === 'SHEET') {
      sheetBtn.classList.add('active');
      gridBtn.classList.remove('active');
      gridSection.classList.add('hidden');
      sheetSection.classList.remove('hidden');
      renderMonthlySheet();
    } else {
      gridBtn.classList.add('active');
      sheetBtn.classList.remove('active');
      sheetSection.classList.add('hidden');
      gridSection.classList.remove('hidden');
      renderList();
    }
  }

  function getMonthlyDiffTotal(item) {
    return (item.monthly || []).reduce((acc, m) => {
      if (m.physicalQty === null || m.physicalQty === '') return acc;
      return acc + (Number(m.physicalQty) - Number(m.systemQty));
    }, 0);
  }

  function renderFocusedItemPanel(items) {
    const panel = document.getElementById('focusedItemPanel');
    if (!panel) return;

    const target = items.find(i => i.id === focusedItemId) || items[0] || state.items[0];
    if (!target) {
      panel.innerHTML = '<p class="text-xs text-graphite-600 dark:text-alabaster_grey-400">Belum ada data barang.</p>';
      return;
    }
    focusedItemId = target.id;

    const monthly = target.monthly || createMonthlyHistory(target.systemQty, 1);
    const totalDiff = getMonthlyDiffTotal(target);

    const diffs = monthly.map(m => (m.physicalQty === null || m.physicalQty === '') ? 0 : Number(m.physicalQty) - Number(m.systemQty));
    const maxAbs = Math.max(3, ...diffs.map(d => Math.abs(d)));
    const chartW = 360, chartH = 72, padX = 12, midY = chartH / 2;
    const points = diffs.map((d, i) => {
      const x = padX + (i / 11) * (chartW - padX * 2);
      const y = midY - (d / maxAbs) * (midY - 10);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');

    panel.innerHTML = `
      <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div class="space-y-1">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-xs font-mono px-2.5 py-0.5 rounded-full bg-white dark:bg-white/10 border border-stormy_teal-800 dark:border-white/15 font-semibold">${escapeHtml(target.sku)}</span>
            <h3 class="font-display text-lg font-bold">${escapeHtml(target.name)}</h3>
            <span class="text-xs text-graphite-600 dark:text-alabaster_grey-400">• ${escapeHtml(target.location || '-')}</span>
          </div>
          <p class="text-xs">
            Akumulasi Selisih 2026:
            <strong class="${totalDiff < 0 ? 'text-rose-600 dark:text-rose-400' : totalDiff > 0 ? 'text-emerald-600 dark:text-emerald-400' : ''}">
              ${totalDiff > 0 ? '+' + totalDiff : totalDiff} unit
            </strong>
            (${formatRupiah(totalDiff * Number(target.price || 0))})
          </p>
        </div>

        <div class="bg-white dark:bg-stormy_teal-100 rounded-2xl border border-alabaster_grey-700 dark:border-white/15 p-3 shrink-0">
          <div class="flex items-center justify-between text-[10px] text-graphite-700 dark:text-alabaster_grey-400 mb-1 px-1">
            <span>Grafik Selisih Jan–Des</span>
            <span>0 = Sesuai</span>
          </div>
          <svg width="${chartW}" height="${chartH}" viewBox="0 0 ${chartW} ${chartH}" class="max-w-full h-auto">
            <line x1="${padX}" y1="${midY}" x2="${chartW - padX}" y2="${midY}" stroke="#7bb6b9" stroke-dasharray="3 3" stroke-width="1" />
            <polyline fill="none" stroke="#3c6e71" stroke-width="2.2" points="${points}" />
            ${diffs.map((d, i) => {
              const x = padX + (i / 11) * (chartW - padX * 2);
              const y = midY - (d / maxAbs) * (midY - 10);
              const color = d < 0 ? '#e11d48' : d > 0 ? '#059669' : '#284b63';
              return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5" fill="${color}" />`;
            }).join('')}
          </svg>
        </div>
      </div>

      <div class="mt-3 grid grid-cols-3 sm:grid-cols-6 lg:grid-cols-12 gap-1.5">
        ${monthly.map(m => {
          const hasPhys = m.physicalQty !== null && m.physicalQty !== '';
          const diff = hasPhys ? Number(m.physicalQty) - Number(m.systemQty) : null;
          const borderCls = diff === null
            ? 'border-alabaster_grey-700 dark:border-white/10 bg-white dark:bg-white/5'
            : diff < 0
              ? 'border-rose-300 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/40'
              : diff > 0
                ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/40'
                : 'border-alabaster_grey-700 dark:border-white/10 bg-white dark:bg-white/5';
          return `
            <div class="rounded-xl border ${borderCls} p-2 text-center">
              <div class="text-[10px] font-semibold text-graphite-600 dark:text-alabaster_grey-400">${m.label}</div>
              <div class="text-xs font-bold mt-0.5">${hasPhys ? m.physicalQty : '—'}</div>
              <div class="text-[10px] text-graphite-700 dark:text-alabaster_grey-400">Sys ${m.systemQty}</div>
            </div>`;
        }).join('')}
      </div>
    `;
  }

  function renderMonthlySheet() {
    const tbody = document.getElementById('sheetBody');
    if (!tbody) return;

    const items = filteredItems();
    renderFocusedItemPanel(items);

    if (items.length === 0) {
      tbody.innerHTML = `<tr><td colspan="14" class="py-10 text-center text-graphite-600 dark:text-alabaster_grey-400">Tidak ada barang yang cocok dengan pencarian.</td></tr>`;
      return;
    }

    tbody.innerHTML = items.map(item => {
      const isFocused = item.id === focusedItemId;
      const totalDiff = getMonthlyDiffTotal(item);
      const monthly = item.monthly || createMonthlyHistory(item.systemQty, 1);

      const cells = monthly.map((m, idx) => {
        const hasPhys = m.physicalQty !== null && m.physicalQty !== '';
        const diff = hasPhys ? Number(m.physicalQty) - Number(m.systemQty) : null;

        let displayVal = '';
        let cellBg = '';
        let textCls = '';

        if (sheetMetric === 'diff') {
          displayVal = diff === null ? '—' : (diff > 0 ? `+${diff}` : `${diff}`);
          if (diff < 0) { cellBg = 'bg-rose-50 dark:bg-rose-950/30'; textCls = 'text-rose-700 dark:text-rose-300 font-bold'; }
          else if (diff > 0) { cellBg = 'bg-emerald-50 dark:bg-emerald-950/30'; textCls = 'text-emerald-700 dark:text-emerald-300 font-bold'; }
        } else if (sheetMetric === 'system') {
          displayVal = Number(m.systemQty);
          cellBg = 'bg-alabaster_grey-900 dark:bg-white/5';
        } else {
          displayVal = hasPhys ? Number(m.physicalQty) : '';
          if (diff < 0) cellBg = 'bg-rose-50/60 dark:bg-rose-950/20';
          else if (diff > 0) cellBg = 'bg-emerald-50/60 dark:bg-emerald-950/20';
        }

        if (sheetMetric === 'diff' || sheetMetric === 'system') {
          return `<td class="border-r border-alabaster_grey-700 dark:border-white/10 px-1.5 py-2 text-center ${cellBg} ${textCls}">${displayVal}</td>`;
        }

        return `
          <td class="border-r border-alabaster_grey-700 dark:border-white/10 p-0 ${cellBg}">
            <input
              type="number"
              min="0"
              data-sheet-item="${item.id}"
              data-sheet-month="${idx}"
              value="${displayVal}"
              placeholder="—"
              title="${m.label} • Sistem: ${m.systemQty}"
              class="w-14 h-9 text-center bg-transparent focus:bg-stormy_teal-900/40 dark:focus:bg-stormy_teal-200/30 focus:outline-none font-medium ${textCls}"
            />
          </td>`;
      }).join('');

      return `
        <tr class="${isFocused ? 'bg-stormy_teal-900/30 dark:bg-stormy_teal-200/20' : 'hover:bg-alabaster_grey-900 dark:hover:bg-white/5'}">
          <td class="sticky left-0 z-10 ${isFocused ? 'bg-stormy_teal-900 dark:bg-stormy_teal-200' : 'bg-white dark:bg-graphite-200'} border-r border-alabaster_grey-700 dark:border-white/15 px-3 py-2 cursor-pointer" data-focus-item="${item.id}">
            <div class="font-semibold truncate max-w-[210px]">${escapeHtml(item.name)}</div>
            <div class="text-[10px] text-graphite-600 dark:text-alabaster_grey-400 font-mono">${escapeHtml(item.sku)} • ${escapeHtml(item.location || '-')}</div>
          </td>
          ${cells}
          <td class="px-3 py-2 text-right font-bold ${totalDiff < 0 ? 'text-rose-600 dark:text-rose-400' : totalDiff > 0 ? 'text-emerald-600 dark:text-emerald-400' : ''}">
            ${totalDiff > 0 ? '+' + totalDiff : totalDiff}
          </td>
        </tr>`;
    }).join('');
  }

  function updatePhysicalQty(id, value) {
    const item = state.items.find(i => i.id === id);
    if (!item) return;
    if (value === '' || value === null || value === undefined) {
      item.physicalQty = null;
    } else {
      const parsed = Math.max(0, Math.floor(Number(value)));
      item.physicalQty = Number.isNaN(parsed) ? null : parsed;
    }
    persistState();
    syncItemUpsert(item);
    renderKpiAndProgress();
    renderList();
  }

  // ============================================================
  // ITEM MODAL
  // ============================================================
  function openItemModal(item = null) {
    document.getElementById('itemModalTitle').textContent = item ? 'Edit Barang' : 'Tambah Barang';
    document.getElementById('editItemId').value = item ? item.id : '';
    document.getElementById('inputSku').value = item ? item.sku : '';
    document.getElementById('inputCategory').value = item ? item.category : '';
    document.getElementById('inputName').value = item ? item.name : '';
    document.getElementById('inputLocation').value = item ? item.location : '';
    document.getElementById('inputSystemQty').value = item ? item.systemQty : 0;
    document.getElementById('inputPrice').value = item ? item.price : 0;
    document.getElementById('inputNote').value = item ? item.note : '';
    document.getElementById('itemModal').classList.remove('hidden');
    document.getElementById('inputSku').focus();
  }

  function closeItemModal() {
    document.getElementById('itemModal').classList.add('hidden');
  }

  // ============================================================
  // QUICK SCAN MODAL
  // ============================================================
  function renderQuickScanCard() {
    const container = document.getElementById('quickScanResult');
    const item = state.items.find(i => i.id === quickSelectedId);
    if (!item) {
      container.innerHTML = '<p class="text-xs text-graphite-600 dark:text-alabaster_grey-400 text-center">Belum ada barang terpilih. Ketik SKU/nama di atas.</p>';
      return;
    }
    const phys = item.physicalQty === null ? 0 : Number(item.physicalQty);
    const diff = item.physicalQty === null ? null : phys - Number(item.systemQty);
    container.innerHTML = `
      <div class="flex items-start justify-between gap-2">
        <div>
          <div class="font-bold">${escapeHtml(item.name)}</div>
          <div class="text-xs text-graphite-600 dark:text-alabaster_grey-400 font-mono">${escapeHtml(item.sku)} • ${escapeHtml(item.location || '-')}</div>
        </div>
        ${statusBadge(getItemStatus(item))}
      </div>
      <div class="flex items-center justify-between text-xs bg-white dark:bg-stormy_teal-100 rounded-xl p-2.5 border border-alabaster_grey-700 dark:border-white/15">
        <span>Stok Sistem: <strong>${Number(item.systemQty)}</strong></span>
        <span>Selisih: <strong class="${diff < 0 ? 'text-rose-600 dark:text-rose-400' : diff > 0 ? 'text-emerald-600 dark:text-emerald-400' : ''}">${diff === null ? '-' : (diff > 0 ? '+' + diff : diff)}</strong></span>
      </div>
      <div class="flex items-center justify-center gap-2">
        <button type="button" id="qsMinus" class="w-11 h-11 rounded-xl border border-alabaster_grey-700 dark:border-white/15 bg-white dark:bg-white/10 font-bold text-lg">−</button>
        <input id="qsQtyInput" type="number" min="0" value="${item.physicalQty === null ? '' : phys}" placeholder="0" class="w-24 h-11 text-center rounded-xl border-2 border-alabaster_grey-700 dark:border-white/20 font-bold text-lg bg-white dark:bg-stormy_teal-100" />
        <button type="button" id="qsPlus" class="w-11 h-11 rounded-xl border border-alabaster_grey-700 dark:border-white/15 bg-white dark:bg-white/10 font-bold text-lg">+</button>
      </div>
      <button type="button" id="qsMatchBtn" class="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold">Konfirmasi Sesuai Stok Sistem (${Number(item.systemQty)})</button>
    `;

    document.getElementById('qsMinus').onclick = () => {
      const cur = item.physicalQty === null ? Number(item.systemQty) : Number(item.physicalQty);
      updatePhysicalQty(item.id, Math.max(0, cur - 1));
      renderQuickScanCard();
    };
    document.getElementById('qsPlus').onclick = () => {
      const cur = item.physicalQty === null ? 0 : Number(item.physicalQty);
      updatePhysicalQty(item.id, cur + 1);
      renderQuickScanCard();
    };
    document.getElementById('qsQtyInput').onchange = (e) => {
      updatePhysicalQty(item.id, e.target.value);
      renderQuickScanCard();
    };
    document.getElementById('qsMatchBtn').onclick = () => {
      updatePhysicalQty(item.id, Number(item.systemQty));
      renderQuickScanCard();
      showToast(`SKU ${item.sku} dikonfirmasi sesuai.`, 'success');
    };
  }

  // ============================================================
  // CSV EXPORT / IMPORT
  // ============================================================
  function exportCsv() {
    const headers = ['SKU', 'Nama Barang', 'Kategori', 'Lokasi', 'Stok Sistem', 'Stok Fisik', 'Selisih', 'Harga Satuan', 'Nilai Selisih', 'Status', 'Catatan'];
    const rows = state.items.map(item => {
      const st = getItemStatus(item);
      const diff = st === 'PENDING' ? '' : Number(item.physicalQty) - Number(item.systemQty);
      const diffVal = st === 'PENDING' ? '' : diff * Number(item.price || 0);
      return [
        item.sku, item.name, item.category, item.location,
        item.systemQty, item.physicalQty ?? '', diff, item.price || 0, diffVal, st, item.note || ''
      ].map(v => `"${String(v).replace(/"/g, '""')}"`).join(',');
    });
    const csv = '\uFEFF' + [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `stock-opname-${new Date().toISOString().slice(0, 10)}.csv`;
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
          if (!clean[0] && !clean[1]) continue;
          const sysQty = Math.max(0, Number(clean[4] || 0));
          imported.push({
            id: cryptoId(),
            sku: clean[0] || `SKU-${i}`,
            name: clean[1] || 'Barang Import',
            category: clean[2] || 'Umum',
            location: clean[3] || '-',
            systemQty: sysQty,
            physicalQty: clean[5] === '' || clean[5] === undefined ? null : Math.max(0, Number(clean[5])),
            price: Math.max(0, Number(clean[6] || 0)),
            note: clean[7] || '',
            monthly: createMonthlyHistory(sysQty, i)
          });
        }
        if (imported.length === 0) return showToast('Tidak ada baris valid untuk diimport.', 'warn');
        state.items = [...imported, ...state.items];
        persistState();
        if (sb && currentUser && state.sessionId) {
          const rows = imported.map(it => mapLocalItemToDb(it, state.sessionId, currentUser.id));
          await sb.from('opname_items').insert(rows);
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
  // EVENT LISTENERS: NAVBAR, THEME, FILTERS, TABLE DELEGATION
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
    persistState();
    syncSessionTitleToCloud();
  });

  document.getElementById('sessionSelect').addEventListener('change', (e) => {
    selectCloudSession(e.target.value);
  });

  document.getElementById('searchInput').addEventListener('input', (e) => {
    filters.search = e.target.value;
    const matches = filteredItems();
    if (matches.length > 0) focusedItemId = matches[0].id;
    renderList();
    renderMonthlySheet();
  });

  document.getElementById('categoryFilter').addEventListener('change', (e) => {
    filters.category = e.target.value;
    renderList();
    renderMonthlySheet();
  });

  document.getElementById('locationFilter').addEventListener('change', (e) => {
    filters.location = e.target.value;
    renderList();
    renderMonthlySheet();
  });

  document.querySelectorAll('.status-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      filters.status = btn.dataset.status;
      document.querySelectorAll('.status-tab').forEach(b => {
        b.className = 'status-tab px-4 py-1.5 rounded-full text-xs sm:text-sm font-medium bg-alabaster_grey-800 dark:bg-white/10 text-graphite-600 dark:text-alabaster_grey-400 hover:bg-alabaster_grey-700 shrink-0 transition';
      });
      btn.className = 'status-tab px-4 py-1.5 rounded-full text-xs sm:text-sm font-semibold bg-yale_blue text-white shrink-0 transition';
      renderList();
    });
  });

  document.getElementById('viewGridBtn').addEventListener('click', () => setViewMode('GRID'));
  document.getElementById('viewSheetBtn').addEventListener('click', () => setViewMode('SHEET'));
  document.getElementById('btnAddMonthRow').addEventListener('click', () => openItemModal());

  document.getElementById('sheetMetricSelect').addEventListener('change', (e) => {
    sheetMetric = e.target.value;
    renderMonthlySheet();
  });

  // Delegasi klik untuk Stepper, Samakan, Edit, Hapus, Focus Sheet
  document.addEventListener('click', (e) => {
    const stepBtn = e.target.closest('[data-step]');
    if (stepBtn) {
      const id = stepBtn.dataset.step;
      const delta = Number(stepBtn.dataset.delta);
      const item = state.items.find(i => i.id === id);
      if (item) {
        const cur = item.physicalQty === null ? 0 : Number(item.physicalQty);
        updatePhysicalQty(id, Math.max(0, cur + delta));
      }
      return;
    }

    const matchBtn = e.target.closest('[data-match]');
    if (matchBtn) {
      const id = matchBtn.dataset.match;
      const item = state.items.find(i => i.id === id);
      if (item) {
        updatePhysicalQty(id, Number(item.systemQty));
        showToast(`SKU ${item.sku} disamakan (${item.systemQty}).`, 'success');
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
      openConfirm('Hapus Barang', `Hapus "${item.name}" (${item.sku}) dari sesi ini?`, () => {
        state.items = state.items.filter(i => i.id !== id);
        persistState();
        syncItemDelete(id);
        renderAll();
        showToast('Barang dihapus.', 'info');
      });
      return;
    }

    const focusCell = e.target.closest('[data-focus-item]');
    if (focusCell) {
      focusedItemId = focusCell.dataset.focusItem;
      renderMonthlySheet();
    }
  });

  document.addEventListener('change', (e) => {
    const sheetInput = e.target.closest('[data-sheet-item]');
    if (sheetInput) {
      const item = state.items.find(i => i.id === sheetInput.dataset.sheetItem);
      const monthIdx = Number(sheetInput.dataset.sheetMonth);
      if (!item || !item.monthly?.[monthIdx]) return;
      const val = sheetInput.value;
      item.monthly[monthIdx].physicalQty = val === '' ? null : Math.max(0, Math.floor(Number(val)));
      if (monthIdx === new Date().getMonth()) {
        item.physicalQty = item.monthly[monthIdx].physicalQty;
      }
      persistState();
      syncItemUpsert(item);
      renderKpiAndProgress();
      renderMonthlySheet();
      return;
    }

    const input = e.target.closest('[data-phys-input]');
    if (input) {
      updatePhysicalQty(input.dataset.physInput, input.value);
    }
  });

  // Form Tambah / Edit Barang
  document.getElementById('itemForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('editItemId').value;
    const payload = {
      sku: document.getElementById('inputSku').value.trim(),
      category: document.getElementById('inputCategory').value.trim() || 'Umum',
      name: document.getElementById('inputName').value.trim(),
      location: document.getElementById('inputLocation').value.trim() || '-',
      systemQty: Math.max(0, Number(document.getElementById('inputSystemQty').value || 0)),
      price: Math.max(0, Number(document.getElementById('inputPrice').value || 0)),
      note: document.getElementById('inputNote').value.trim()
    };

    if (id) {
      const idx = state.items.findIndex(i => i.id === id);
      if (idx !== -1) {
        state.items[idx] = { ...state.items[idx], ...payload };
        syncItemUpsert(state.items[idx]);
      }
      showToast('Barang diperbarui.', 'success');
    } else {
      const newItem = {
        id: cryptoId(),
        ...payload,
        physicalQty: null,
        monthly: createMonthlyHistory(payload.systemQty, 1)
      };
      state.items.unshift(newItem);
      syncItemUpsert(newItem);
      showToast('Barang ditambahkan.', 'success');
    }
    persistState();
    closeItemModal();
    renderAll();
  });

  document.getElementById('btnOpenAdd').onclick = () => openItemModal();
  document.getElementById('closeItemModal').onclick = closeItemModal;
  document.getElementById('cancelItemModal').onclick = closeItemModal;

  // Dropdown Menu
  const moreMenu = document.getElementById('moreMenu');
  document.getElementById('btnMoreMenu').onclick = (e) => {
    e.stopPropagation();
    moreMenu.classList.toggle('hidden');
  };
  document.addEventListener('click', () => moreMenu.classList.add('hidden'));

  document.getElementById('menuNewSession').onclick = () => {
    openConfirm('Buat Sesi Baru', 'Mulai sesi opname baru? Jika sudah login, sesi baru akan tersimpan terpisah di Supabase.', async () => {
      if (sb && currentUser) {
        const newId = cryptoId();
        const title = `Stock Opname ${new Date().toLocaleDateString('id-ID', { month: 'short', year: 'numeric' })}`;
        const { data: created, error } = await sb
          .from('opname_sessions')
          .insert({ id: newId, user_id: currentUser.id, title })
          .select()
          .single();
        if (error) return showToast('Gagal membuat sesi baru.', 'error');
        const cloned = state.items.map(i => mapLocalItemToDb({ ...i, id: cryptoId(), physicalQty: null, note: '' }, created.id, currentUser.id));
        if (cloned.length > 0) await sb.from('opname_items').insert(cloned);
        sessionsList.unshift(created);
        await selectCloudSession(created.id);
        showToast('Sesi opname baru dibuat di cloud.', 'success');
      } else {
        state.items = state.items.map(i => ({ ...i, physicalQty: null, note: '' }));
        state.createdAt = new Date().toISOString();
        persistState();
        renderAll();
        showToast('Sesi opname baru dimulai.', 'success');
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
    openConfirm('Muat Data Contoh', 'Ganti daftar barang sesi ini dengan data contoh bawaan?', async () => {
      const demoItems = createSampleItems();
      if (sb && currentUser && state.sessionId) {
        await sb.from('opname_items').delete().eq('session_id', state.sessionId);
        await sb.from('opname_items').insert(demoItems.map(i => mapLocalItemToDb(i, state.sessionId, currentUser.id)));
      }
      state.items = demoItems;
      persistState();
      renderAll();
      showToast('Data contoh dimuat.', 'info');
    });
  };

  document.getElementById('menuClearAll').onclick = () => {
    openConfirm('Hapus Semua Data', 'Yakin ingin mengosongkan seluruh daftar barang pada sesi ini?', async () => {
      if (sb && currentUser && state.sessionId) {
        await sb.from('opname_items').delete().eq('session_id', state.sessionId);
      }
      state.items = [];
      persistState();
      renderAll();
      showToast('Semua data dihapus.', 'warn');
    });
  };

  document.getElementById('confirmCancel').onclick = closeConfirm;
  document.getElementById('confirmOk').onclick = () => {
    if (typeof confirmCallback === 'function') confirmCallback();
    closeConfirm();
  };

  // Quick Scan Modal
  const qsModal = document.getElementById('quickScanModal');
  const qsInput = document.getElementById('quickScanInput');
  function openQuickScan() {
    qsModal.classList.remove('hidden');
    const nextPending = state.items.find(i => getItemStatus(i) === 'PENDING') || state.items[0];
    quickSelectedId = nextPending ? nextPending.id : null;
    qsInput.value = '';
    renderQuickScanCard();
    setTimeout(() => qsInput.focus(), 50);
  }
  document.getElementById('btnQuickScan').onclick = openQuickScan;
  document.getElementById('menuQuickScanMobile').onclick = openQuickScan;
  document.getElementById('closeQuickScan').onclick = () => qsModal.classList.add('hidden');

  qsInput.addEventListener('input', () => {
    const q = qsInput.value.trim().toLowerCase();
    if (!q) return;
    const found = state.items.find(i =>
      i.sku.toLowerCase() === q ||
      i.sku.toLowerCase().includes(q) ||
      i.name.toLowerCase().includes(q)
    );
    if (found) {
      quickSelectedId = found.id;
      renderQuickScanCard();
    }
  });

  qsInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const item = state.items.find(i => i.id === quickSelectedId);
      if (item && item.physicalQty === null) {
        updatePhysicalQty(item.id, Number(item.systemQty));
        renderQuickScanCard();
        showToast(`SKU ${item.sku} ditandai sesuai.`, 'success');
      }
    }
  });

  document.getElementById('quickNextPendingBtn').onclick = () => {
    const pending = state.items.filter(i => getItemStatus(i) === 'PENDING');
    if (pending.length === 0) return showToast('Semua barang sudah dihitung!', 'success');
    const idx = pending.findIndex(i => i.id === quickSelectedId);
    quickSelectedId = pending[(idx + 1) % pending.length].id;
    renderQuickScanCard();
  };

  document.getElementById('quickPrevBtn').onclick = () => {
    if (state.items.length === 0) return;
    const idx = state.items.findIndex(i => i.id === quickSelectedId);
    quickSelectedId = state.items[(idx - 1 + state.items.length) % state.items.length].id;
    renderQuickScanCard();
  };

  // ============================================================
  // AUTH MODAL & SUPABASE AUTH LISTENERS
  // ============================================================
  const authModal = document.getElementById('authModal');
  const tabSignIn = document.getElementById('tabSignIn');
  const tabSignUp = document.getElementById('tabSignUp');
  const authSubmitBtn = document.getElementById('authSubmitBtn');
  const authPendingNotice = document.getElementById('authPendingNotice');
  const authPendingText = document.getElementById('authPendingText');
  let pendingConfirmEmail = '';

  function getAuthRedirectUrl() {
    if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
      return window.location.origin + window.location.pathname;
    }
    return undefined;
  }

  function setAuthMode(mode) {
    authMode = mode;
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
  document.getElementById('closeAuthModal').onclick = () => authModal.classList.add('hidden');
  tabSignIn.onclick = () => setAuthMode('SIGNIN');
  tabSignUp.onclick = () => setAuthMode('SIGNUP');

  document.getElementById('authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!sb) return showToast('Isi SUPABASE_URL & SUPABASE_ANON_KEY di env.js dulu.', 'warn');
    const email = document.getElementById('authEmail').value.trim();
    const password = document.getElementById('authPassword').value;
    const redirectTo = getAuthRedirectUrl();

    authSubmitBtn.disabled = true;
    authSubmitBtn.textContent = 'Memproses...';
    authPendingNotice.classList.add('hidden');

    try {
      if (authMode === 'SIGNUP') {
        const signUpPayload = redirectTo
          ? { email, password, options: { emailRedirectTo: redirectTo } }
          : { email, password };
        const { data, error } = await sb.auth.signUp(signUpPayload);
        if (error) throw error;
        if (data.session) {
          showToast('Akun dibuat & berhasil masuk!', 'success');
          authModal.classList.add('hidden');
        } else {
          pendingConfirmEmail = email;
          authPendingText.textContent = `Email konfirmasi dikirim ke ${email}. Cek inbox/spam lalu klik link verifikasi sebelum masuk.`;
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
      showToast(err.message || 'Autentikasi gagal.', 'error');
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
    if (!sb) return showToast('Isi SUPABASE_URL & SUPABASE_ANON_KEY di env.js dulu.', 'warn');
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
    sessionsList = [];
    state = loadLocalState();
    renderSessionSelect();
    updateCloudUI();
    renderAll();
    authModal.classList.add('hidden');
    showToast('Berhasil keluar dari akun.', 'info');
  };

  async function initAuth() {
    updateCloudUI();
    renderAll();
    if (!sb) return;

    const { data: { session } } = await sb.auth.getSession();
    if (session?.user) {
      currentUser = session.user;
      updateCloudUI();
      await loadCloudSessions();
    }

    sb.auth.onAuthStateChange(async (_event, session) => {
      const nextUser = session?.user || null;
      const changed = nextUser?.id !== currentUser?.id;
      currentUser = nextUser;
      updateCloudUI();
      if (changed && currentUser) {
        await loadCloudSessions();
      }
    });
  }

  initAuth();
})();
